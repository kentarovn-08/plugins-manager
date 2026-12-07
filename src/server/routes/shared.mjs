import fs from 'node:fs/promises';
import path from 'node:path';
import {
  describePathMismatch,
  isPathInside,
  isPathInsideOrEqual,
  isWindowsStylePath,
  normalizeComparePath,
  normalizeUserPath,
  pathsEqual,
} from '../environment.mjs';
import { resolveRequestLang, ts } from '../i18n-server.mjs';
import { discoverProjects } from '../scanner.mjs';

function resolvePathForPlatform(targetPath) {
  const s = String(targetPath ?? '').trim();
  return isWindowsStylePath(s) ? path.win32.resolve(s) : path.resolve(s);
}

function joinPathForPlatform(basePath, ...segments) {
  return isWindowsStylePath(basePath) ? path.win32.join(basePath, ...segments) : path.join(basePath, ...segments);
}

export function getPathMapEntry(record, targetPath, fallback = undefined) {
  if (!record || typeof record !== 'object') return fallback;
  if (Object.prototype.hasOwnProperty.call(record, targetPath)) {
    return record[targetPath];
  }
  const needle = normalizeComparePath(targetPath);
  if (!needle) return fallback;
  for (const [k, v] of Object.entries(record)) {
    if (normalizeComparePath(k) === needle) return v;
  }
  return fallback;
}

export async function getRequestLang(ctx, req, url) {
  if (ctx?.lang) return ctx.lang;
  let prefs = null;
  try {
    prefs = ctx?.prefsStore ? await ctx.prefsStore.get() : null;
  } catch {
    prefs = null;
  }
  return resolveRequestLang(req, url, prefs);
}

export function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  res.end(body);
  return true;
}

export async function readJsonBody(req, maxBytes = 25 * 1024 * 1024, lang = 'en') {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw new Error(ts(lang, 'server.errors.bodyTooLarge'));
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(ts(lang, 'server.errors.invalidJson'));
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(ts(lang, 'server.errors.expectedObject'));
  }
  return parsed;
}

export function buildManagedContentBases(paths, projectDirs = []) {
  const byKey = new Map();
  const addBase = (dirPath) => {
    if (!dirPath) return;
    const resolved = resolvePathForPlatform(dirPath);
    const key = normalizeComparePath(resolved);
    if (key && !byKey.has(key)) byKey.set(key, resolved);
  };
  addBase(paths.pluginsDir);
  addBase(paths.globalSkillsDir);
  for (const dir of projectDirs) {
    if (!dir) continue;
    const resolved = resolvePathForPlatform(dir);
    addBase(joinPathForPlatform(resolved, '.agents', 'plugins'));
    addBase(joinPathForPlatform(resolved, '.agents', 'skills'));
  }
  return Array.from(byKey.values());
}

export function isAllowedManagedPath(targetPath, paths, activeProjectDir) {
  if (typeof targetPath !== 'string' || !targetPath.trim()) return false;
  const resolved = resolvePathForPlatform(targetPath);
  return buildManagedContentBases(paths, [activeProjectDir]).some((base) => isPathInside(resolved, base));
}

export function resolveUserPath(rawPath, envInfo) {
  const normalized = normalizeUserPath(rawPath, envInfo);
  if (!normalized) return '';
  if (envInfo?.kind === 'windows-local' || isWindowsStylePath(normalized)) {
    return path.win32.resolve(normalized);
  }
  return path.resolve(normalized);
}

export async function resolveTrustedProjectDir(paths, rawProjectDir, envInfo) {
  if (!rawProjectDir || !String(rawProjectDir).trim()) return resolvePathForPlatform(paths.defaultProjectDir);
  const resolved = resolveUserPath(rawProjectDir, envInfo);
  if (pathsEqual(resolved, paths.defaultProjectDir)) return resolvePathForPlatform(paths.defaultProjectDir);
  const projects = await discoverProjects({
    projectsRegistryDir: paths.projectsRegistryDir,
    customProjectsFile: paths.customProjectsFile,
    fallbackProjectDir: paths.defaultProjectDir,
  });
  const matched = projects.find((p) => pathsEqual(p.path, resolved));
  return matched ? matched.path : null;
}

export async function collectRealSubdirRoots(baseDir) {
  const out = [];
  for (const dir of [baseDir, path.join(baseDir, '_disabled')]) {
    try {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.name === '_disabled') continue;
        const full = path.join(dir, entry.name);
        const real = await fs.realpath(full).catch(() => null);
        if (real) out.push(real);
      }
    } catch {
      // Directory optional
    }
  }
  return out;
}

export async function resolvePathAllowingMissing(targetPath) {
  const resolved = path.resolve(targetPath);
  const directReal = await fs.realpath(resolved).catch(() => null);
  if (directReal) return directReal;

  // Reject dangling symlinks at the target itself
  const targetLstat = await fs.lstat(resolved).catch(() => null);
  if (targetLstat) return null;

  const missingParts = [path.basename(resolved)];
  let cursor = path.dirname(resolved);
  while (cursor) {
    const lstat = await fs.lstat(cursor).catch(() => null);
    if (lstat) {
      if (lstat.isSymbolicLink()) {
        const realCursor = await fs.realpath(cursor).catch(() => null);
        if (!realCursor) return null;
        const stat = await fs.stat(realCursor).catch(() => null);
        if (!stat?.isDirectory()) return null;
        return path.join(realCursor, ...missingParts.reverse());
      }
      if (!lstat.isDirectory()) return null;
      const realCursor = await fs.realpath(cursor).catch(() => null);
      return realCursor ? path.join(realCursor, ...missingParts.reverse()) : null;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    missingParts.push(path.basename(cursor));
    cursor = parent;
  }
  return null;
}

export async function isInsideRealManagedRoots(
  targetPath,
  paths,
  rawProjectDir,
  { allowNonexistentFile = false, envInfo } = {}
) {
  if (typeof targetPath !== 'string' || !targetPath.trim()) return false;
  const trustedProjectDir = await resolveTrustedProjectDir(paths, rawProjectDir, envInfo);
  if (!trustedProjectDir) return false;

  const candidateBases = [
    resolvePathForPlatform(paths.geminiDir),
    resolvePathForPlatform(paths.agentsReposDir),
    trustedProjectDir,
    ...(await collectRealSubdirRoots(paths.pluginsDir)),
    ...(await collectRealSubdirRoots(paths.globalSkillsDir)),
    ...(await collectRealSubdirRoots(joinPathForPlatform(trustedProjectDir, '.agents', 'plugins'))),
    ...(await collectRealSubdirRoots(joinPathForPlatform(trustedProjectDir, '.agents', 'skills'))),
  ];

  const realRootMap = new Map();
  for (const base of candidateBases) {
    if (!base) continue;
    const real = await fs.realpath(base).catch(() => base);
    const key = normalizeComparePath(real);
    if (key && !realRootMap.has(key)) realRootMap.set(key, real);
  }
  const realRoots = Array.from(realRootMap.values());

  const resolvedTarget = resolveUserPath(targetPath, envInfo);
  const realTarget = allowNonexistentFile
    ? await resolvePathAllowingMissing(resolvedTarget)
    : await fs.realpath(resolvedTarget).catch(() => null);
  if (!realTarget) return false;

  return realRoots.some((root) => isPathInsideOrEqual(realTarget, root));
}

export function isCopyableManagedSource(targetPath, paths, activeProjectDir, extraProjects = []) {
  if (typeof targetPath !== 'string' || !targetPath.trim()) return false;
  const resolved = resolvePathForPlatform(targetPath);
  const bases = buildManagedContentBases(paths, [activeProjectDir, ...extraProjects.map((p) => p.path)]);
  if (!bases.some((base) => isPathInside(resolved, base))) return false;
  const segments = resolved.split(/[\\/]/);
  if (segments.some((seg) => seg === '.git' || seg === '.env' || seg.startsWith('.env.'))) return false;
  const baseName = isWindowsStylePath(resolved) ? path.win32.basename(resolved) : path.basename(resolved);
  return baseName !== '_disabled';
}

export async function saveCustomProject(customProjectsFile, folderPath, customName, envInfo, { lang = 'en' } = {}) {
  const mismatch = describePathMismatch(folderPath, envInfo, { lang });
  if (mismatch) {
    return { ok: false, status: 400, error: mismatch };
  }
  const resolved = resolveUserPath(folderPath, envInfo);
  if (!resolved) {
    return { ok: false, status: 400, error: ts(lang, 'server.errors.pasteFolderPath') };
  }
  let stat;
  try {
    stat = await fs.stat(resolved);
  } catch {
    return {
      ok: false,
      status: 400,
      error: ts(lang, 'server.errors.folderNotFound', { path: resolved }),
    };
  }
  if (!stat.isDirectory()) {
    return { ok: false, status: 400, error: ts(lang, 'server.errors.chooseFolderNotFile') };
  }

  let existing = [];
  try {
    const raw = await fs.readFile(customProjectsFile, 'utf8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) existing = parsed;
  } catch {
    // First custom project
  }

  if (!existing.some((item) => pathsEqual(item.path, resolved))) {
    const displayName = (isWindowsStylePath(resolved) ? path.win32.basename(resolved) : path.basename(resolved)) || resolved;
    existing.push({
      path: resolved,
      name: customName?.trim() || displayName,
      addedAt: new Date().toISOString(),
    });
    await fs.mkdir(path.dirname(customProjectsFile), { recursive: true });
    await fs.writeFile(customProjectsFile, JSON.stringify(existing, null, 2), 'utf8');
  }

  return { ok: true, path: resolved };
}

export function collectWatchKeys(scanResult) {
  const keys = [];
  for (const p of scanResult.plugins) {
    keys.push(
      p.scope === 'project'
        ? `plugin:project:${scanResult.activePaths.activeProjectDir}:${p.id}`
        : `plugin:${p.id}`
    );
  }
  for (const s of scanResult.globalSkills) keys.push(`skill:global:${s.id}`);
  for (const s of scanResult.projectSkills) keys.push(`skill:project:${scanResult.activePaths.activeProjectDir}:${s.id}`);
  return keys;
}

export function sortPinnedFirst(items) {
  return [...items].sort((a, b) => Number(Boolean(b.isPinned)) - Number(Boolean(a.isPinned)));
}
