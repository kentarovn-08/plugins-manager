import fs from 'node:fs/promises';
import path from 'node:path';
import { isPathInsideOrEqual } from './environment.mjs';

const bundleCache = new Map();

function toPosixRel(fromDir, targetAbs) {
  let rel = path.relative(fromDir, targetAbs).split(path.sep).join('/');
  if (!rel.startsWith('.')) rel = `./${rel}`;
  return rel;
}

function resolveImportId(fromRelId, specifier, webRoot) {
  if (!specifier.startsWith('./') && !specifier.startsWith('../')) {
    throw new Error(`Unsupported bare module specifier "${specifier}" in ${fromRelId}`);
  }
  const fromAbs = path.resolve(webRoot, fromRelId);
  const targetAbs = path.resolve(path.dirname(fromAbs), specifier);
  const resolvedRoot = path.resolve(webRoot);
  if (!isPathInsideOrEqual(targetAbs, resolvedRoot)) {
    throw new Error(`Import "${specifier}" in ${fromRelId} escapes web root.`);
  }
  return toPosixRel(resolvedRoot, targetAbs);
}

function normalizeNamedSpecifiers(rawSpecifiers) {
  return rawSpecifiers
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const asMatch = part.match(/^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/);
      if (asMatch) {
        return `${asMatch[1]}: ${asMatch[2]}`;
      }
      return part;
    })
    .join(', ');
}

function transformModuleSource(source, relId, webRoot) {
  const deps = [];
  const exportsList = [];

  let transformed = String(source || '');

  transformed = transformed.replace(
    /^import\s*\{([\s\S]*?)\}\s*from\s*['"]([^'"]+)['"]\s*;?[ \t]*$/gm,
    (_, specifiers, spec) => {
      const depId = resolveImportId(relId, spec, webRoot);
      deps.push(depId);
      const destructured = normalizeNamedSpecifiers(specifiers);
      return `const { ${destructured} } = __require(${JSON.stringify(depId)});`;
    }
  );

  transformed = transformed.replace(
    /^import\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s*['"]([^'"]+)['"]\s*;?[ \t]*$/gm,
    (_, localName, spec) => {
      const depId = resolveImportId(relId, spec, webRoot);
      deps.push(depId);
      return `const ${localName} = __require(${JSON.stringify(depId)});`;
    }
  );

  transformed = transformed.replace(
    /^import\s+([A-Za-z_$][\w$]*)\s+from\s*['"]([^'"]+)['"]\s*;?[ \t]*$/gm,
    (_, localName, spec) => {
      const depId = resolveImportId(relId, spec, webRoot);
      deps.push(depId);
      return `const ${localName} = __require(${JSON.stringify(depId)}).default;`;
    }
  );

  transformed = transformed.replace(
    /^import\s*['"]([^'"]+)['"]\s*;?[ \t]*$/gm,
    (_, spec) => {
      const depId = resolveImportId(relId, spec, webRoot);
      deps.push(depId);
      return `__require(${JSON.stringify(depId)});`;
    }
  );

  transformed = transformed.replace(
    /^export\s+(async\s+function|function)\s+([A-Za-z_$][\w$]*)\s*\(/gm,
    (_, decl, name) => {
      exportsList.push(name);
      return `${decl} ${name}(`;
    }
  );

  transformed = transformed.replace(
    /^export\s+(class)\s+([A-Za-z_$][\w$]*)\b/gm,
    (_, decl, name) => {
      exportsList.push(name);
      return `${decl} ${name}`;
    }
  );

  transformed = transformed.replace(
    /^export\s+(const|let|var)\s+([A-Za-z_$][\w$]*)\b/gm,
    (_, decl, name) => {
      exportsList.push(name);
      return `${decl} ${name}`;
    }
  );

  const exportBlock =
    exportsList.length > 0
      ? `\n__exportAll(__exports, { ${exportsList.map((name) => `${name}: () => ${name}`).join(', ')} });\n`
      : '';

  return {
    deps,
    code: `${transformed}${exportBlock}`,
  };
}

function buildRuntimePrelude() {
  return `(function () {
  'use strict';
  if (typeof window !== 'undefined' && !window.__AGY_FETCH_SHIMMED__) {
    window.__AGY_FETCH_SHIMMED__ = true;
    var rawSearch =
      (typeof window.__ANTIGRAVITY_SIDECAR_SEARCH__ === 'string' && window.__ANTIGRAVITY_SIDECAR_SEARCH__) ||
      window.location.search ||
      '';
    var searchStr = rawSearch && !rawSearch.startsWith('?') ? '?' + rawSearch : rawSearch;
    var searchParams = new URLSearchParams(searchStr);
    var injectedCfg =
      typeof window.__ANTIGRAVITY_SIDECAR_CONFIG__ === 'object' && window.__ANTIGRAVITY_SIDECAR_CONFIG__ !== null
        ? window.__ANTIGRAVITY_SIDECAR_CONFIG__
        : null;
    var sidecarToken =
      (injectedCfg && typeof injectedCfg.token === 'string' ? injectedCfg.token : null) ??
      searchParams.get('token') ??
      '';
    var isRemoteSidecar =
      window.location.protocol === 'blob:' ||
      Boolean(injectedCfg && injectedCfg.remoteHost === true);

    var resolveAppUrl = function (rawUrl) {
      var input = String(rawUrl ?? '');
      if (!input) return input;
      if (/^(?:https?:|data:|blob:|mailto:|sidecar:|customization:)/i.test(input)) {
        return input;
      }
      var hashIdx = input.indexOf('#');
      var withoutHash = hashIdx >= 0 ? input.slice(0, hashIdx) : input;
      var hashPart = hashIdx >= 0 ? input.slice(hashIdx) : '';
      var qIdx = withoutHash.indexOf('?');
      var rawPath = qIdx >= 0 ? withoutHash.slice(0, qIdx) : withoutHash;
      var qPart = qIdx >= 0 ? withoutHash.slice(qIdx) : '';

      var isAppPath =
        rawPath === '/api' ||
        rawPath.startsWith('/api/') ||
        rawPath.startsWith('./api/') ||
        rawPath.startsWith('/locales/') ||
        rawPath.startsWith('./locales/') ||
        rawPath.startsWith('/styles/') ||
        rawPath.startsWith('./styles/') ||
        rawPath.startsWith('/preload.js') ||
        rawPath.startsWith('./preload.js') ||
        rawPath.startsWith('/app.bundle.js') ||
        rawPath.startsWith('./app.bundle.js');

      if (!isAppPath) return input;
      var relPath = rawPath.replace(/^\\.?\\//, '');
      if (isRemoteSidecar) {
        return '/' + relPath + qPart + hashPart;
      }
      try {
        var baseUrl = new URL('./', window.location.href);
        var resolved = new URL(relPath + qPart + hashPart, baseUrl);
        return resolved.pathname + resolved.search + resolved.hash;
      } catch {
        return '/' + relPath + qPart + hashPart;
      }
    };

    window.__AGY_SIDECAR_TOKEN__ = sidecarToken;
    window.__AGY_IS_REMOTE_SIDECAR__ = isRemoteSidecar;
    window.__AGY_RESOLVE_URL__ = resolveAppUrl;

    if (typeof window.fetch === 'function') {
      var rawFetch = window.fetch.bind(window);
      window.fetch = function agyFetch(input, init) {
        var isReqObj = typeof Request !== 'undefined' && input instanceof Request;
        var rawUrl = isReqObj ? input.url : String(input ?? '');
        var resolvedUrl = resolveAppUrl(rawUrl);
        var isLocalApi =
          rawUrl !== resolvedUrl ||
          /^\\/(?:api|locales)\\//i.test(resolvedUrl) ||
          /^\\/.*\\/(?:api|locales)\\//i.test(resolvedUrl);
        var nextInit = init ? Object.assign({}, init) : {};
        if (isLocalApi) {
          var headers = new Headers(nextInit.headers || (isReqObj ? input.headers : undefined) || {});
          if (sidecarToken && !headers.has('X-Sidecar-Token')) {
            headers.set('X-Sidecar-Token', sidecarToken);
          }
          if (window.__AGY_LANG__ && !headers.has('X-App-Lang')) {
            headers.set('X-App-Lang', String(window.__AGY_LANG__));
          }
          nextInit.headers = headers;
        }
        var hasCallerSignal = Boolean(nextInit.signal || (isReqObj && input.signal));
        if (!isLocalApi || hasCallerSignal) {
          return rawFetch(isReqObj && resolvedUrl === rawUrl ? input : resolvedUrl, nextInit);
        }
        var isSlowRoute =
          /\\/api\\/(?:install|quick-install\\/run|leaderboard\\/install|updates\\/|utilities\\/|github-backup\\/|github\\/refresh)/i.test(
            resolvedUrl
          );
        var timeoutMs = isSlowRoute ? 60000 : 12000;
        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        if (controller) {
          nextInit.signal = controller.signal;
        }
        var target = isReqObj && resolvedUrl === rawUrl ? input : resolvedUrl;
        var fetchPromise;
        try {
          fetchPromise = Promise.resolve(rawFetch(target, nextInit));
        } catch (syncErr) {
          if (controller && nextInit.signal) {
            delete nextInit.signal;
            fetchPromise = Promise.resolve(rawFetch(target, nextInit));
          } else {
            return Promise.reject(syncErr);
          }
        }
        var timerId = null;
        var timeoutPromise = new Promise(function (_, reject) {
          timerId = setTimeout(function () {
            try {
              if (controller) controller.abort();
            } catch {}
            reject(new Error('Request timed out after ' + Math.round(timeoutMs / 1000) + 's (' + resolvedUrl + ').'));
          }, timeoutMs);
        });
        return Promise.race([fetchPromise, timeoutPromise]).finally(function () {
          if (timerId !== null) clearTimeout(timerId);
        });
      };
    }
  }
`;
}

function buildModuleRuntimeFooter(entryId) {
  return `  try {
    __require(${JSON.stringify(entryId)});
  } catch (bootErr) {
    if (typeof document !== 'undefined') {
      var envBadge = document.getElementById('envBadge');
      if (envBadge && envBadge.textContent === 'Checking env...') {
        envBadge.textContent = 'Startup error';
        envBadge.className = 'badge badge-off';
      }
      var contentArea = document.getElementById('contentArea');
      if (contentArea) {
        var box = document.createElement('div');
        box.className = 'empty-state';
        var title = document.createElement('strong');
        title.textContent = 'Could not start Skills Manager';
        var detail = document.createElement('p');
        detail.textContent = (bootErr && bootErr.message) ? String(bootErr.message) : 'Unexpected startup error.';
        var retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'primary-btn';
        retry.textContent = 'Retry';
        retry.addEventListener('click', function () {
          if (typeof window !== 'undefined' && window.location && typeof window.location.reload === 'function') {
            window.location.reload();
          }
        });
        box.appendChild(title);
        box.appendChild(detail);
        box.appendChild(retry);
        contentArea.innerHTML = '';
        contentArea.appendChild(box);
      }
    }
    throw bootErr;
  }
})();\n`;
}

/**
 * Bundles the ES module frontend under `webDir` into a classic self-executing browser script.
 */
export async function buildWebBundle(webDir, { entry = 'app.js' } = {}) {
  const webRoot = path.resolve(webDir);
  const entryId = toPosixRel(webRoot, path.resolve(webRoot, entry));
  const visited = new Map();
  const queue = [entryId];

  while (queue.length > 0) {
    const relId = queue.shift();
    if (visited.has(relId)) continue;
    const absPath = path.resolve(webRoot, relId);
    if (!isPathInsideOrEqual(absPath, webRoot)) {
      throw new Error(`Module path escapes web root: ${relId}`);
    }
    const [stat, source] = await Promise.all([fs.stat(absPath), fs.readFile(absPath, 'utf8')]);
    const transformed = transformModuleSource(source, relId, webRoot);
    visited.set(relId, {
      relId,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      code: transformed.code,
    });
    for (const depId of transformed.deps) {
      if (!visited.has(depId)) queue.push(depId);
    }
  }

  const ordered = Array.from(visited.values()).sort((a, b) => a.relId.localeCompare(b.relId));
  const signature = ordered.map((m) => `${m.relId}:${m.mtimeMs}:${m.size}`).join('|');
  const cacheKey = `${webRoot}::${entryId}`;
  const cached = bundleCache.get(cacheKey);
  if (cached && cached.signature === signature) {
    return cached.code;
  }

  const moduleEntries = ordered
    .map(
      (mod) => `    ${JSON.stringify(mod.relId)}: function (__exports) {\n${mod.code}\n    }`
    )
    .join(',\n');

  const bundleCode = `${buildRuntimePrelude()}
  var __modules = {
${moduleEntries}
  };
  var __cache = Object.create(null);
  function __exportAll(target, getters) {
    var keys = Object.keys(getters);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (!Object.prototype.hasOwnProperty.call(target, k)) {
        Object.defineProperty(target, k, { enumerable: true, get: getters[k] });
      }
    }
  }
  function __require(id) {
    if (Object.prototype.hasOwnProperty.call(__cache, id)) {
      return __cache[id];
    }
    var factory = __modules[id];
    if (!factory) {
      throw new Error('Missing bundled module: ' + id);
    }
    var exportsObj = {};
    __cache[id] = exportsObj;
    factory(exportsObj);
    return exportsObj;
  }
${buildModuleRuntimeFooter(entryId)}`;

  bundleCache.set(cacheKey, { signature, code: bundleCode });
  return bundleCode;
}
