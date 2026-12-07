import fs, { realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ts } from './i18n-server.mjs';

let cachedProcVersion = null;

function readHostProcVersion() {
  if (cachedProcVersion !== null) return cachedProcVersion;
  try {
    cachedProcVersion = fs.readFileSync('/proc/version', 'utf8');
  } catch {
    cachedProcVersion = '';
  }
  return cachedProcVersion;
}

function unwrapQuotedPath(rawPath) {
  let s = String(rawPath ?? '').trim();
  if (
    s.length >= 2 &&
    ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))
  ) {
    s = s.slice(1, -1).trim();
  }
  return s;
}

/**
 * Detects whether the local server is running under Windows Local, Ubuntu WSL, Linux, or macOS.
 */
export function detectEnvironment({ platform = process.platform, env = process.env, procVersion, lang = 'en' } = {}) {
  if (platform === 'win32') {
    return {
      kind: 'windows-local',
      label: 'Windows Local',
      badgeTone: 'accent',
      distro: null,
      pathHint: ts(lang, 'server.env.winHint', {}, 'Use Windows paths like C:\\Users\\... (or /mnt/c/... which converts automatically).'),
    };
  }

  if (platform === 'darwin') {
    return {
      kind: 'macos',
      label: 'macOS',
      badgeTone: 'off',
      distro: null,
      pathHint: ts(lang, 'server.env.macHint', {}, 'Use macOS paths starting with /Users/... or ~/.'),
    };
  }

  if (platform === 'linux') {
    const distro = env?.WSL_DISTRO_NAME ? String(env.WSL_DISTRO_NAME).trim() : null;
    const versionText =
      procVersion !== undefined
        ? String(procVersion)
        : process.platform === 'linux'
          ? readHostProcVersion()
          : '';
    const isWsl = Boolean(distro || env?.WSL_INTEROP || /microsoft|wsl/i.test(versionText));

    if (isWsl) {
      return {
        kind: 'ubuntu-wsl',
        label: 'Ubuntu WSL',
        badgeTone: 'ok',
        distro: distro || 'WSL',
        pathHint: ts(lang, 'server.env.wslHint', {}, 'Supports Linux paths (/home/...), ~/, and Windows paths (C:\\... -> /mnt/c/...).'),
      };
    }

    return {
      kind: 'linux',
      label: 'Linux',
      badgeTone: 'off',
      distro: null,
      pathHint: ts(lang, 'server.env.linuxHint', {}, 'Use Linux paths starting with / or ~/.'),
    };
  }

  return {
    kind: 'linux',
    label: 'Linux',
    badgeTone: 'off',
    distro: null,
    pathHint: ts(lang, 'server.env.fallbackHint', {}, 'Use local folder paths starting with / or ~/.'),
  };
}

/**
 * Normalizes user-entered paths cleanly across Windows Local, Ubuntu WSL, Linux, and macOS.
 */
export function normalizeUserPath(rawPath, envInfo = detectEnvironment(), { homedir } = {}) {
  const s = unwrapQuotedPath(rawPath);
  if (!s) return '';

  const kind = envInfo?.kind || 'linux';
  const baseHome = homedir || os.homedir();

  if (s === '~') return baseHome;
  if (s.startsWith('~/') || s.startsWith('~\\')) {
    const rest = s.slice(2);
    if (kind === 'windows-local') {
      return path.win32.join(baseHome, rest.replace(/\//g, '\\'));
    }
    return path.posix.join(baseHome, rest.replace(/\\/g, '/'));
  }

  if (kind === 'ubuntu-wsl') {
    const uncMatch = s.match(/^(?:\\\\|\/\/)(?:wsl\$|wsl\.localhost)[\\/]([^\\/]+)(?:[\\/](.*))?$/i);
    if (uncMatch) {
      const rest = (uncMatch[2] || '').replace(/\\/g, '/').replace(/\/+$/, '');
      return rest ? `/${rest}` : '/';
    }

    const winDriveMatch = s.match(/^([A-Za-z]):[\\/](.*)$/);
    if (winDriveMatch) {
      const drive = winDriveMatch[1].toLowerCase();
      const rest = winDriveMatch[2].replace(/\\/g, '/').replace(/\/+$/, '');
      return rest ? `/mnt/${drive}/${rest}` : `/mnt/${drive}`;
    }

    return s.length > 1 ? s.replace(/\/+$/, '') : s;
  }

  if (kind === 'windows-local') {
    const mntMatch = s.match(/^\/mnt\/([A-Za-z])(?:\/(.*))?$/i);
    if (mntMatch) {
      const drive = mntMatch[1].toUpperCase();
      const rest = (mntMatch[2] || '').replace(/\//g, '\\').replace(/\\+$/, '');
      return rest ? `${drive}:\\${rest}` : `${drive}:\\`;
    }

    const bareDriveMatch = s.match(/^([A-Za-z]):$/);
    if (bareDriveMatch) {
      return `${bareDriveMatch[1].toUpperCase()}:\\`;
    }

    const driveMatch = s.match(/^([A-Za-z]):[\\/](.*)$/);
    if (driveMatch) {
      const drive = driveMatch[1].toUpperCase();
      const rest = driveMatch[2].replace(/\//g, '\\').replace(/\\+$/, '');
      return rest ? `${drive}:\\${rest}` : `${drive}:\\`;
    }
  }

  return s;
}

/**
 * Returns a plain-English explanation when a path format belongs to a different OS environment.
 */
export function describePathMismatch(rawPath, envInfo = detectEnvironment(), { lang = 'en' } = {}) {
  const s = unwrapQuotedPath(rawPath);
  if (!s) return null;

  const kind = envInfo?.kind || 'linux';
  const isWinDrive = /^[A-Za-z]:[\\/]/.test(s);
  const isWslUnc = /^(?:\\\\|\/\/)(?:wsl\$|wsl\.localhost)[\\/]/i.test(s);

  if ((kind === 'linux' || kind === 'macos') && (isWinDrive || isWslUnc)) {
    return ts(
      lang,
      'server.env.winMismatch',
      { label: envInfo.label },
      `That looks like a Windows folder path, which cannot be opened directly on ${envInfo.label}. Please paste a local path starting with / or ~/.`
    );
  }

  if (kind === 'windows-local' && s.startsWith('/') && !/^\/mnt\/[A-Za-z](?:\/|$)/i.test(s)) {
    return ts(
      lang,
      'server.env.linuxMismatch',
      {},
      'That looks like a Linux folder path, which cannot be opened directly in Windows Local mode. Please paste a Windows path like C:\\... or a /mnt/c/... path.'
    );
  }

  return null;
}

/**
 * Returns true when a path string uses Windows drive-letter or UNC syntax.
 */
export function isWindowsStylePath(rawPath) {
  const s = String(rawPath ?? '').trim();
  return /^[A-Za-z]:(?:[\\/]|$)/.test(s) || /^\\\\[^\\]/.test(s);
}

/**
 * Resolves a path for cross-OS comparison, stripping trailing slashes and normalizing
 * Windows paths case-insensitively without altering saved display strings.
 */
export function normalizeComparePath(p, { platform = process.platform } = {}) {
  const raw = String(p ?? '').trim();
  if (!raw) return '';

  const isWin = platform === 'win32' || isWindowsStylePath(raw);
  if (isWin) {
    const resolved = path.win32.resolve(raw);
    const root = path.win32.parse(resolved).root;
    const trimmed = resolved.length > root.length ? resolved.replace(/[\\/]+$/, '') : resolved;
    return trimmed.toLowerCase();
  }

  const resolved = path.resolve(raw);
  const root = path.parse(resolved).root;
  return resolved.length > root.length ? resolved.replace(/\/+$/, '') : resolved;
}

/**
 * Compares two filesystem paths using OS-appropriate case sensitivity.
 */
export function pathsEqual(a, b, opts = {}) {
  const na = normalizeComparePath(a, opts);
  const nb = normalizeComparePath(b, opts);
  return Boolean(na && nb && na === nb);
}

function resolveCompareSep(parentRaw, parentNorm, opts = {}) {
  if (opts?.platform === 'win32' || process.platform === 'win32' || isWindowsStylePath(parentRaw) || isWindowsStylePath(parentNorm)) {
    return '\\';
  }
  return '/';
}

/**
 * Returns true when childPath is strictly inside parentPath (not equal to parentPath).
 */
export function isPathInside(childPath, parentPath, opts = {}) {
  const childNorm = normalizeComparePath(childPath, opts);
  const parentNorm = normalizeComparePath(parentPath, opts);
  if (!childNorm || !parentNorm || childNorm === parentNorm) return false;
  const sep = resolveCompareSep(parentPath, parentNorm, opts);
  const prefix = parentNorm.endsWith(sep) ? parentNorm : `${parentNorm}${sep}`;
  return childNorm.startsWith(prefix);
}

/**
 * Returns true when childPath equals parentPath or lies inside it.
 */
export function isPathInsideOrEqual(childPath, parentPath, opts = {}) {
  const childNorm = normalizeComparePath(childPath, opts);
  const parentNorm = normalizeComparePath(parentPath, opts);
  if (!childNorm || !parentNorm) return false;
  if (childNorm === parentNorm) return true;
  const sep = resolveCompareSep(parentPath, parentNorm, opts);
  const prefix = parentNorm.endsWith(sep) ? parentNorm : `${parentNorm}${sep}`;
  return childNorm.startsWith(prefix);
}

function defaultResolveRealPath(targetPath) {
  try {
    return typeof realpathSync.native === 'function' ? realpathSync.native(targetPath) : realpathSync(targetPath);
  } catch {
    try {
      return realpathSync(targetPath);
    } catch {
      return isWindowsStylePath(targetPath) ? path.win32.resolve(targetPath) : path.resolve(targetPath);
    }
  }
}

/**
 * Windows-safe entrypoint check comparing process.argv[1] and import.meta.url.
 */
export function isDirectEntrypoint(argv1, metaUrl, { realpathImpl, platform = process.platform } = {}) {
  if (!argv1 || !metaUrl) return false;
  let metaPath = '';
  try {
    metaPath = String(metaUrl).startsWith('file:') ? fileURLToPath(metaUrl) : String(metaUrl);
    if (platform === 'win32' && /^\/[A-Za-z]:[\\/]/.test(metaPath)) {
      metaPath = metaPath.slice(1);
    }
  } catch {
    return false;
  }
  const resolveReal = typeof realpathImpl === 'function' ? realpathImpl : defaultResolveRealPath;
  const resolvedArg = resolveReal(argv1);
  const resolvedMeta = resolveReal(metaPath);
  return pathsEqual(resolvedArg, resolvedMeta, { platform });
}

/**
 * Resolves standard OS base directories for Linux (XDG), macOS, and Windows.
 */
export function resolveOsBaseDirs({ platform = process.platform, env = process.env, homeDir } = {}) {
  const rawHome = homeDir || (platform === 'win32' ? env?.USERPROFILE || env?.HOME : env?.HOME) || os.homedir();
  const isWin = platform === 'win32' || isWindowsStylePath(rawHome);
  const pMod = isWin ? path.win32 : path.posix;
  const home = pMod.resolve(rawHome);
  const isAbs = (val) => (isWin ? pMod.isAbsolute(val) || isWindowsStylePath(val) : pMod.isAbsolute(val));

  if (isWin) {
    const appDataDir = env?.APPDATA && isAbs(env.APPDATA) ? pMod.resolve(env.APPDATA) : pMod.join(home, 'AppData', 'Roaming');
    const localAppDataDir =
      env?.LOCALAPPDATA && isAbs(env.LOCALAPPDATA) ? pMod.resolve(env.LOCALAPPDATA) : pMod.join(home, 'AppData', 'Local');
    return {
      platform: 'win32',
      homeDir: home,
      geminiDir: pMod.join(home, '.gemini'),
      agentsDir: pMod.join(home, '.agents'),
      appDataDir,
      localAppDataDir,
      appSupportDir: null,
      xdgConfigHome: appDataDir,
      xdgDataHome: localAppDataDir,
      trashDir: pMod.join(home, '.local', 'share', 'Trash'),
    };
  }

  const xdgConfigHome =
    env?.XDG_CONFIG_HOME && isAbs(env.XDG_CONFIG_HOME) ? pMod.resolve(env.XDG_CONFIG_HOME) : pMod.join(home, '.config');
  const xdgDataHome =
    env?.XDG_DATA_HOME && isAbs(env.XDG_DATA_HOME) ? pMod.resolve(env.XDG_DATA_HOME) : pMod.join(home, '.local', 'share');

  if (platform === 'darwin') {
    return {
      platform: 'darwin',
      homeDir: home,
      geminiDir: pMod.join(home, '.gemini'),
      agentsDir: pMod.join(home, '.agents'),
      appDataDir: null,
      localAppDataDir: null,
      appSupportDir: pMod.join(home, 'Library', 'Application Support'),
      xdgConfigHome,
      xdgDataHome,
      trashDir: pMod.join(home, '.local', 'share', 'Trash'),
    };
  }

  return {
    platform,
    homeDir: home,
    geminiDir: pMod.join(home, '.gemini'),
    agentsDir: pMod.join(home, '.agents'),
    appDataDir: null,
    localAppDataDir: null,
    appSupportDir: null,
    xdgConfigHome,
    xdgDataHome,
    trashDir: pMod.join(xdgDataHome, 'Trash'),
  };
}
