import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isPathInsideOrEqual, normalizeComparePath } from './environment.mjs';
import { ts } from './i18n-server.mjs';
import { discoverProjects } from './scanner.mjs';
import {
  collectRealSubdirRoots,
  resolvePathAllowingMissing,
  resolveTrustedProjectDir,
  resolveUserPath,
} from './routes/shared.mjs';

/**
 * Collects all real directory roots that are safe to open in the OS file manager.
 */
export async function collectAllowedOpenFolderRoots(paths, rawProjectDir, envInfo) {
  const trustedProjectDir = await resolveTrustedProjectDir(paths, rawProjectDir, envInfo);
  const discoveredProjects = await discoverProjects({
    projectsRegistryDir: paths.projectsRegistryDir,
    customProjectsFile: paths.customProjectsFile,
    fallbackProjectDir: paths.defaultProjectDir,
  });

  const projectDirMap = new Map();
  const addProjectDir = (dir) => {
    if (!dir) return;
    const resolved = path.resolve(dir);
    const key = normalizeComparePath(resolved);
    if (key && !projectDirMap.has(key)) projectDirMap.set(key, resolved);
  };
  addProjectDir(paths.defaultProjectDir);
  addProjectDir(trustedProjectDir);
  for (const p of discoveredProjects) addProjectDir(p?.path);
  const projectDirs = Array.from(projectDirMap.values());

  const candidateBases = [
    paths.geminiDir ? path.resolve(paths.geminiDir) : '',
    paths.configDir ? path.resolve(paths.configDir) : '',
    paths.pluginsDir ? path.resolve(paths.pluginsDir) : '',
    paths.globalSkillsDir ? path.resolve(paths.globalSkillsDir) : '',
    paths.agentsReposDir ? path.resolve(paths.agentsReposDir) : '',
    ...(paths.pluginsDir ? await collectRealSubdirRoots(paths.pluginsDir) : []),
    ...(paths.globalSkillsDir ? await collectRealSubdirRoots(paths.globalSkillsDir) : []),
    ...projectDirs,
  ].filter(Boolean);

  for (const dir of projectDirs) {
    candidateBases.push(
      ...(await collectRealSubdirRoots(path.join(dir, '.agents', 'plugins'))),
      ...(await collectRealSubdirRoots(path.join(dir, '.agents', 'skills')))
    );
  }

  const realRootMap = new Map();
  for (const base of candidateBases) {
    const real = await fs.realpath(base).catch(() => path.resolve(base));
    const key = normalizeComparePath(real);
    if (key && !realRootMap.has(key)) realRootMap.set(key, real);
  }
  return Array.from(realRootMap.values());
}

export function isInsideAnyRoot(targetPath, roots) {
  return roots.some((root) => isPathInsideOrEqual(targetPath, root));
}

async function resolveFallbackTarget({ scope, type, projectDir, paths, envInfo }) {
  if (scope === 'global') {
    if (type === 'plugins' && paths.pluginsDir) return paths.pluginsDir;
    if (type === 'skills' && paths.globalSkillsDir) return paths.globalSkillsDir;
    return paths.geminiDir;
  }
  if (scope === 'project') {
    const trustedProjectDir = await resolveTrustedProjectDir(paths, projectDir, envInfo);
    if (!trustedProjectDir) return null;
    if (type === 'agents' || type === 'skills' || type === 'plugins' || type === 'rules') {
      const agentsDir = path.join(trustedProjectDir, '.agents');
      const agentsStat = await fs.stat(agentsDir).catch(() => null);
      if (agentsStat?.isDirectory()) return agentsDir;
    }
    return trustedProjectDir;
  }
  return '';
}

/**
 * Validates that a requested path (or scope fallback) is inside registered Global/Project roots
 * and resolves files (such as .md rules) to their parent directory.
 */
export async function resolveOpenFolderTarget({
  targetPath = '',
  scope = '',
  type = '',
  projectDir = '',
  paths,
  envInfo,
  lang = 'en',
}) {
  let rawTarget = typeof targetPath === 'string' ? targetPath.trim() : '';
  if (!rawTarget && scope) {
    const fallback = await resolveFallbackTarget({ scope, type, projectDir, paths, envInfo });
    if (fallback === null) {
      return { ok: false, status: 403, error: ts(lang, 'server.errors.openFolderForbidden') };
    }
    rawTarget = fallback;
  }
  if (!rawTarget) {
    return { ok: false, status: 400, error: ts(lang, 'server.errors.openFolderMissingPath') };
  }

  const resolved = resolveUserPath(rawTarget, envInfo) || path.resolve(rawTarget);
  const realRoots = await collectAllowedOpenFolderRoots(paths, projectDir, envInfo);
  const realTarget = await fs.realpath(resolved).catch(() => null);

  if (!realTarget) {
    const candidateReal = await resolvePathAllowingMissing(resolved);
    if (!candidateReal || !isInsideAnyRoot(candidateReal, realRoots)) {
      return { ok: false, status: 403, error: ts(lang, 'server.errors.openFolderForbidden') };
    }
    return { ok: false, status: 404, error: ts(lang, 'server.errors.folderNotFound', { path: resolved }) };
  }

  if (!isInsideAnyRoot(realTarget, realRoots)) {
    return { ok: false, status: 403, error: ts(lang, 'server.errors.openFolderForbidden') };
  }

  const stat = await fs.stat(realTarget).catch(() => null);
  if (!stat) {
    return { ok: false, status: 404, error: ts(lang, 'server.errors.folderNotFound', { path: realTarget }) };
  }

  const dirPath = stat.isFile() ? path.dirname(realTarget) : stat.isDirectory() ? realTarget : '';
  if (!dirPath || !isInsideAnyRoot(dirPath, realRoots)) {
    return { ok: false, status: 403, error: ts(lang, 'server.errors.openFolderForbidden') };
  }

  return { ok: true, dirPath };
}

function spawnDetached(command, args, spawnImpl = execFile) {
  const child = spawnImpl(command, args, { detached: true, stdio: 'ignore' });
  child?.on?.('error', () => {
    // Prevent unhandled 'error' events if the OS launcher exits or is unavailable
  });
  child?.unref?.();
}

/**
 * Opens an already-validated local directory in the OS file manager without shell interpolation.
 */
export async function launchFileManager(
  dirPath,
  {
    platform = process.platform,
    env = process.env,
    lang = 'en',
    openFolderImpl,
    spawnImpl = execFile,
    execFileSyncImpl = execFileSync,
  } = {}
) {
  if (typeof openFolderImpl === 'function') {
    await openFolderImpl(dirPath);
    return { ok: true, openedPath: dirPath };
  }

  if (platform === 'linux' && (env?.WSL_DISTRO_NAME || env?.WSL_INTEROP)) {
    let winPath = '';
    try {
      winPath = execFileSyncImpl('wslpath', ['-w', dirPath], { encoding: 'utf8', timeout: 3000 }).trim();
    } catch {
      return { ok: false, status: 500, error: ts(lang, 'server.errors.openFolderFailed') };
    }
    if (!winPath) {
      return { ok: false, status: 500, error: ts(lang, 'server.errors.openFolderFailed') };
    }
    spawnDetached('explorer.exe', [winPath], spawnImpl);
    return { ok: true, openedPath: dirPath };
  }

  if (platform === 'win32') {
    spawnDetached('explorer.exe', [dirPath], spawnImpl);
    return { ok: true, openedPath: dirPath };
  }

  if (platform === 'darwin') {
    spawnDetached('open', [dirPath], spawnImpl);
    return { ok: true, openedPath: dirPath };
  }

  if (platform === 'linux') {
    if (!env?.DISPLAY && !env?.WAYLAND_DISPLAY) {
      return { ok: false, status: 400, error: ts(lang, 'server.errors.openFolderHeadless') };
    }
    spawnDetached('xdg-open', [dirPath], spawnImpl);
    return { ok: true, openedPath: dirPath };
  }

  return { ok: false, status: 400, error: ts(lang, 'server.errors.openFolderUnsupported') };
}
