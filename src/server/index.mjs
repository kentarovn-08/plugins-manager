import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { resolveManagerPaths, resolveRecommendedDefaults } from './config.mjs';
import {
  detectEnvironment,
  isDirectEntrypoint,
  isPathInside,
  isPathInsideOrEqual,
  resolveOsBaseDirs,
} from './environment.mjs';
import { GithubMetaService, LinkedReposStore } from './github-meta.mjs';
import { normalizeLang, ts } from './i18n-server.mjs';
import { LeaderboardService } from './leaderboard.mjs';
import {
  DEFAULT_SERVER_PORT,
  JsonCollectionStore,
  PreferencesStore,
  parseFixedPortPreference,
} from './preferences.mjs';
import { handleHealthSessionRoutes } from './routes/health-sessions.mjs';
import { handleInstallUpdateRoutes } from './routes/install-updates.mjs';
import { handleRulesSetupRoutes } from './routes/rules-setup.mjs';
import { buildEnrichedScan, handleScanRoutes } from './routes/scan.mjs';
import { collectWatchKeys, getRequestLang, sendJson } from './routes/shared.mjs';
import { handleToggleRoutes } from './routes/toggles.mjs';
import { handleUtilitiesBackupRoutes } from './routes/utilities-backup.mjs';
import { discoverProjects, scanEnvironment } from './scanner.mjs';
import { assertLoopbackHost, QuickInstallPreviewStore, validateMutatingRequestOrigin } from './security.mjs';
import { PresetsStore, TagsStore } from './tags-presets.mjs';
import { startFolderWatcher, WatcherTracker } from './watcher.mjs';
import { buildWebBundle } from './web-bundler.mjs';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

const STATIC_SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

function sendAsset(res, contentType, content) {
  res.writeHead(200, { 'Content-Type': contentType, ...STATIC_SECURITY_HEADERS });
  res.end(content);
}

export { DEFAULT_SERVER_PORT };

/**
 * Parses a TCP port string/number (1..65535, or 0 when allowZero is true).
 */
export function parsePortNumber(raw, { allowZero = false } = {}) {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim();
  if (!/^\d+$/.test(text)) return null;
  const num = Number(text);
  if (!Number.isInteger(num)) return null;
  if (allowZero && num === 0) return 0;
  return num >= 1 && num <= 65535 ? num : null;
}

/**
 * Reads `--port <num>` or `--port=<num>` from CLI arguments.
 */
export function parseCliPort(argv = []) {
  const list = Array.isArray(argv) ? argv : [];
  for (let i = 0; i < list.length; i += 1) {
    const token = String(list[i] ?? '');
    if (token === '--') break;
    if (token.startsWith('--port=')) {
      const parsed = parsePortNumber(token.slice('--port='.length), { allowZero: true });
      if (parsed !== null) return parsed;
    } else if (token === '--port' && i + 1 < list.length) {
      const parsed = parsePortNumber(list[i + 1], { allowZero: true });
      if (parsed !== null) return parsed;
      i += 1;
    }
  }
  return null;
}

/**
 * Resolves the server listening port using priority:
 * options.port > CLI --port > ANTIGRAVITY_SIDECAR_WEB_PORT > PORT > saved fixedPort > default 4318.
 */
export function resolveServerPort({
  optionsPort,
  argv = [],
  env = process.env,
  savedFixedPort = null,
  defaultPort = DEFAULT_SERVER_PORT,
} = {}) {
  const isSidecar = Boolean(env?.ANTIGRAVITY_SIDECAR_WEB_PORT);
  if (optionsPort !== undefined && optionsPort !== null) {
    const parsed = parsePortNumber(optionsPort, { allowZero: true });
    if (parsed !== null) {
      return { port: parsed, source: 'option', isSidecar };
    }
  }
  const cliPort = parseCliPort(argv);
  if (cliPort !== null) {
    return { port: cliPort, source: 'cli', isSidecar };
  }
  const sidecarEnvPort = parsePortNumber(env?.ANTIGRAVITY_SIDECAR_WEB_PORT);
  if (sidecarEnvPort !== null) {
    return { port: sidecarEnvPort, source: 'sidecar-env', isSidecar: true };
  }
  const envPort = parsePortNumber(env?.PORT);
  if (envPort !== null) {
    return { port: envPort, source: 'env', isSidecar };
  }
  const cfgPort = parseFixedPortPreference(savedFixedPort);
  if (typeof cfgPort === 'number') {
    return { port: cfgPort, source: 'config', isSidecar };
  }
  return { port: defaultPort, source: 'default', isSidecar };
}

async function readPreloadScript(env = process.env, homeDir = os.homedir()) {
  const osDirs = resolveOsBaseDirs({ env, homeDir });
  const candidates = [
    env?.ANTIGRAVITY_APP_DATA_DIR
      ? path.join(env.ANTIGRAVITY_APP_DATA_DIR, 'lib', 'node_modules', 'sidecar_sdk', 'preload.js')
      : '',
    path.join(osDirs.geminiDir, 'antigravity', 'lib', 'node_modules', 'sidecar_sdk', 'preload.js'),
    osDirs.xdgDataHome
      ? path.join(osDirs.xdgDataHome, 'antigravity', 'lib', 'node_modules', 'sidecar_sdk', 'preload.js')
      : '',
    osDirs.xdgConfigHome
      ? path.join(osDirs.xdgConfigHome, 'antigravity', 'lib', 'node_modules', 'sidecar_sdk', 'preload.js')
      : '',
    osDirs.appSupportDir
      ? path.join(osDirs.appSupportDir, 'Antigravity', 'lib', 'node_modules', 'sidecar_sdk', 'preload.js')
      : '',
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      const content = await fs.readFile(candidate, 'utf8');
      if (content) return content;
    } catch {
      // Try next candidate
    }
  }
  return '/* standalone mode */\n';
}

/**
 * Creates the local Side Panel HTTP server.
 */
export function createAppServer(options = {}) {
  const runtimeEnv = options.env || process.env;
  const runtimeArgv = Array.isArray(options.argv)
    ? options.argv
    : options.port !== undefined
      ? []
      : process.argv.slice(2);
  const envInfo = options.environment || detectEnvironment({ env: runtimeEnv });
  const runtimeHomeDir = options.homeDir || os.homedir();
  const basePaths = resolveManagerPaths({ ...options, env: runtimeEnv, homeDir: runtimeHomeDir });
  const recommendedDefaults = resolveRecommendedDefaults({ env: runtimeEnv, homeDir: runtimeHomeDir });
  const host = assertLoopbackHost(options.host || '127.0.0.1');
  const quickInstallPreviewStore = new QuickInstallPreviewStore();
  const initialPortSpec = resolveServerPort({
    optionsPort: options.port,
    argv: runtimeArgv,
    env: runtimeEnv,
    savedFixedPort: null,
  });
  const sidecarUiToken = String(options.sidecarUiToken ?? runtimeEnv.ANTIGRAVITY_SIDECAR_UI_TOKEN ?? '').trim();
  const watcherTracker = new WatcherTracker(basePaths.seenStateFile);
  const pinsStore = new JsonCollectionStore(basePaths.pinsFile);
  const learnedStore = new JsonCollectionStore(basePaths.learnedFile);
  const prefsStore = new PreferencesStore(basePaths.preferencesFile);
  const githubService = new GithubMetaService(basePaths.githubCacheFile, { fetchImpl: options.fetchImpl });
  const leaderboardService = new LeaderboardService(basePaths.leaderboardCacheFile, { fetchImpl: options.fetchImpl });
  const linkedReposStore = new LinkedReposStore(basePaths.linkedReposFile);
  const tagsStore = new TagsStore(basePaths.tagsFile);
  const presetsStore = new PresetsStore(basePaths.presetsFile);
  const sseClients = new Set();
  const maxSseClients = Math.max(1, Number(options.maxSseClients) || 2);
  let changeSeq = 0;
  let sseHeartbeatTimer = null;
  let stopWatcher = () => {};
  let server = null;
  let boundPort = initialPortSpec.port;
  let portState = {
    port: boundPort,
    requestedPort: initialPortSpec.port,
    portSource: initialPortSpec.source,
    fellBack: false,
    fellBackFromPort: null,
    defaultPort: DEFAULT_SERVER_PORT,
    isSidecar: initialPortSpec.isSidecar,
  };

  const removeSseClient = (client) => {
    sseClients.delete(client);
    if (sseClients.size === 0 && sseHeartbeatTimer) {
      clearInterval(sseHeartbeatTimer);
      sseHeartbeatTimer = null;
    }
  };

  const writeToSseClients = (chunk) => {
    for (const client of Array.from(sseClients)) {
      if (client.writableEnded || client.destroyed) {
        removeSseClient(client);
        continue;
      }
      try {
        client.write(chunk);
      } catch {
        removeSseClient(client);
        try {
          client.destroy();
        } catch {
          // Ignore destroy error
        }
      }
    }
  };

  const ensureSseHeartbeat = () => {
    if (sseHeartbeatTimer || sseClients.size === 0) return;
    sseHeartbeatTimer = setInterval(() => writeToSseClients(': ping\n\n'), 25000);
    sseHeartbeatTimer.unref?.();
  };

  const getRuntimePaths = async () => {
    const prefs = await prefsStore.get();
    const overrides = prefs.pathOverrides || {};
    return resolveManagerPaths({
      ...options,
      geminiDir: overrides.geminiDir || basePaths.geminiDir,
      dataDir: basePaths.dataDir,
      defaultProjectDir: overrides.projectDir || basePaths.defaultProjectDir,
      trashDir: basePaths.trashDir,
      agentsReposDir: basePaths.agentsReposDir,
    });
  };

  const broadcastChange = () => {
    changeSeq += 1;
    writeToSseClients('event: changed\ndata: {}\n\n');
  };

  const restartFolderWatcher = async () => {
    stopWatcher();
    const active = await getRuntimePaths();
    const projects = await discoverProjects({
      projectsRegistryDir: active.projectsRegistryDir,
      customProjectsFile: active.customProjectsFile,
      fallbackProjectDir: active.defaultProjectDir,
    }).catch(() => []);
    const projectAgentDirs = projects
      .filter((p) => p?.exists !== false && p?.path)
      .map((p) => path.join(p.path, '.agents'));
    stopWatcher = startFolderWatcher(
      Array.from(
        new Set([
          active.pluginsDir,
          active.globalSkillsDir,
          active.configDir,
          path.join(active.defaultProjectDir, '.agents', 'skills'),
          path.join(active.defaultProjectDir, '.agents', 'plugins'),
          path.join(active.defaultProjectDir, '.agents'),
          ...projectAgentDirs,
        ])
      ),
      broadcastChange
    );
  };

  const routeCtx = {
    options, envInfo, runtimeHomeDir, recommendedDefaults,
    get isSidecar() {
      return portState.isSidecar;
    },
    getPortInfo: () => ({ ...portState }),
    quickInstallPreviewStore, watcherTracker, pinsStore, learnedStore, prefsStore,
    githubService, leaderboardService, linkedReposStore, tagsStore, presetsStore,
    getChangeSeq: () => changeSeq,
    getRuntimePaths,
    broadcastChange,
    restartFolderWatcher,
    buildEnrichedScan: (runtimePaths, requestedProjectDir, lang = 'en') =>
      buildEnrichedScan(routeCtx, runtimePaths, requestedProjectDir, lang),
  };

  const routeHandlers = [
    handleScanRoutes,
    handleInstallUpdateRoutes,
    handleRulesSetupRoutes,
    handleUtilitiesBackupRoutes,
    handleHealthSessionRoutes,
    handleToggleRoutes,
  ];

  const requestHandler = async (req, res) => {
    const url = new URL(req.url || '/', `http://127.0.0.1:${boundPort || 80}`);
    let reqLang = normalizeLang(url?.searchParams?.get?.('lang') || req?.headers?.['x-app-lang'] || 'en');

    try {
      reqLang = await getRequestLang(routeCtx, req, url);
      const reqCtx = {
        ...routeCtx,
        lang: reqLang,
        buildEnrichedScan: (runtimePaths, requestedProjectDir, lang = reqLang) =>
          buildEnrichedScan(routeCtx, runtimePaths, requestedProjectDir, lang),
      };
      if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method || '')) {
        const originCheck = validateMutatingRequestOrigin(req, boundPort, { sidecarToken: sidecarUiToken });
        if (!originCheck.ok) {
          if (portState.isSidecar) {
            console.error(`[sidecar-http] 403 ${req.method} ${url.pathname}: ${originCheck.error}`);
          }
          return sendJson(res, originCheck.status || 403, { error: originCheck.error });
        }
      }

      const paths = await getRuntimePaths();

      if (req.method === 'GET' && url.pathname === '/api/events') {
        while (sseClients.size >= maxSseClients) {
          const oldest = sseClients.values().next().value;
          if (!oldest) break;
          removeSseClient(oldest);
          try {
            oldest.end();
          } catch {
            // Ignore close errors
          }
        }
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-store',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        res.write('retry: 3000\n\n');
        sseClients.add(res);
        ensureSseHeartbeat();
        const cleanup = () => removeSseClient(res);
        req.on('close', cleanup);
        res.on('close', cleanup);
        res.on('error', cleanup);
        return;
      }

      for (const handleRoutes of routeHandlers) {
        if ((await handleRoutes(req, res, url, paths, reqCtx)) || res.headersSent || res.writableEnded) {
          return;
        }
      }

      if (req.method === 'GET' && url.pathname === '/preload.js') {
        const preloadContent = await readPreloadScript(runtimeEnv, runtimeHomeDir);
        return sendAsset(res, 'application/javascript; charset=utf-8', preloadContent);
      }

      if (req.method === 'GET' && url.pathname === '/app.bundle.js') {
        const bundleCode = await buildWebBundle(paths.webDir);
        return sendAsset(res, 'application/javascript; charset=utf-8', bundleCode);
      }

      if (req.method === 'GET' && url.pathname.startsWith('/locales/')) {
        const match = url.pathname.match(/^\/locales\/([a-z0-9-]+)\.json$/i);
        if (!match) return sendJson(res, 403, { error: 'Forbidden' });
        const localesRoot = path.resolve(paths.localesDir);
        const localePath = path.resolve(localesRoot, `${match[1].toLowerCase()}.json`);
        if (!isPathInside(localePath, localesRoot)) return sendJson(res, 403, { error: 'Forbidden' });
        try {
          return sendAsset(res, 'application/json; charset=utf-8', await fs.readFile(localePath));
        } catch {
          return sendJson(res, 404, { error: 'Locale not found.' });
        }
      }

      if (req.method === 'GET') {
        let decodedPath;
        try {
          decodedPath = decodeURIComponent(url.pathname);
        } catch {
          res.writeHead(400);
          return res.end('Bad Request');
        }
        if (decodedPath.includes('\0')) {
          res.writeHead(400);
          return res.end('Bad Request');
        }
        const rel = decodedPath === '/' ? 'index.html' : decodedPath.replace(/^\/+/, '');
        const webRoot = path.resolve(paths.webDir);
        const filePath = path.resolve(webRoot, rel);
        if (!isPathInsideOrEqual(filePath, webRoot)) {
          res.writeHead(403);
          return res.end('Forbidden');
        }
        try {
          const content = await fs.readFile(filePath);
          return sendAsset(res, MIME_TYPES[path.extname(filePath)] || 'application/octet-stream', content);
        } catch {
          res.writeHead(404);
          return res.end('Not found');
        }
      }

      return sendJson(res, 405, { error: ts(reqLang, 'server.errors.methodNotAllowed') });
    } catch (err) {
      return sendJson(res, 400, {
        error: err?.message || ts(reqLang, 'server.errors.unexpected'),
      });
    }
  };

  const listenOnPort = (targetPort) =>
    new Promise((resolve, reject) => {
      const candidate = http.createServer(requestHandler);
      const onError = (err) => {
        candidate.removeListener('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        candidate.removeListener('error', onError);
        const addr = candidate.address();
        const actualPort = typeof addr === 'object' && addr ? addr.port : targetPort;
        resolve({ httpServer: candidate, port: actualPort });
      };
      candidate.once('error', onError);
      candidate.once('listening', onListening);
      candidate.listen(targetPort, host);
    });

  const initWatchers = async () => {
    try {
      const startupPaths = await getRuntimePaths();
      const baseline = await scanEnvironment({
        ...options,
        geminiDir: startupPaths.geminiDir,
        dataDir: startupPaths.dataDir,
        defaultProjectDir: startupPaths.defaultProjectDir,
        projectDir: startupPaths.defaultProjectDir,
      });
      await watcherTracker.init(collectWatchKeys(baseline));
    } catch {
      // Baseline watcher init best-effort
    }
    await restartFolderWatcher().catch(() => {});
  };

  return {
    get port() {
      return boundPort;
    },
    get portInfo() {
      return { ...portState };
    },
    async start() {
      const prefs = await prefsStore.get().catch(() => ({}));
      const resolved = resolveServerPort({
        optionsPort: options.port,
        argv: runtimeArgv,
        env: runtimeEnv,
        savedFixedPort: prefs?.fixedPort ?? null,
      });
      let fellBack = false;
      let fellBackFromPort = null;
      let started;
      try {
        started = await listenOnPort(resolved.port);
      } catch (err) {
        const canFallback =
          err?.code === 'EADDRINUSE' &&
          resolved.port !== 0 &&
          !resolved.isSidecar &&
          options.allowPortFallback !== false;
        if (!canFallback) {
          throw err;
        }
        fellBack = true;
        fellBackFromPort = resolved.port;
        started = await listenOnPort(0);
      }
      server = started.httpServer;
      boundPort = started.port;
      portState = {
        port: boundPort,
        requestedPort: resolved.port,
        portSource: resolved.source,
        fellBack,
        fellBackFromPort,
        defaultPort: DEFAULT_SERVER_PORT,
        isSidecar: resolved.isSidecar,
      };

      if (resolved.isSidecar) {
        // Announce sidecar HTTP readiness immediately; warm up watchers asynchronously.
        void initWatchers();
      } else {
        await initWatchers();
      }
      return boundPort;
    },
    stop() {
      stopWatcher();
      if (sseHeartbeatTimer) {
        clearInterval(sseHeartbeatTimer);
        sseHeartbeatTimer = null;
      }
      for (const client of sseClients) client.end();
      sseClients.clear();
      return new Promise((resolve) => (server ? server.close(() => resolve()) : resolve()));
    },
  };
}

const isMain = isDirectEntrypoint(process.argv[1], import.meta.url);
if (isMain) {
  const srv = createAppServer({ argv: process.argv.slice(2) });
  const port = await srv.start();
  if (srv.portInfo.fellBack) {
    console.warn(
      `[plugins-manager] Port ${srv.portInfo.fellBackFromPort} was already in use; fell back to free port ${port}.`
    );
  }
  console.log(`Antigravity Visual Manager running at http://127.0.0.1:${port}`);
}
