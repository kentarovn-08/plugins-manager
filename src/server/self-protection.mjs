import fs from 'node:fs/promises';
import path from 'node:path';
import { APP_ROOT } from './config.mjs';
import { pathsEqual } from './environment.mjs';

export const PROTECTED_SELF_ERROR =
  'This manager plugin stays on automatically so the Side Panel does not unload itself. To remove it safely, open Settings → Uninstall.';

export const KNOWN_IDE_UI_PLUGIN_IDS = new Set([
  'agy-powertools',
  'agy-bookmarks',
  'usage-monitor',
  'antigravity-usage-monitor',
]);

async function readJsonSafe(filePath) {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch {
    return null;
  }
}

async function hasWebUiSidecarManifest(pluginRoot) {
  const rootManifest = await readJsonSafe(path.join(pluginRoot, 'sidecar.json'));
  if (
    rootManifest &&
    (rootManifest.has_web_ui === true || (Array.isArray(rootManifest?.ui_config?.views) && rootManifest.ui_config.views.length > 0))
  ) {
    return true;
  }
  try {
    const entries = await fs.readdir(path.join(pluginRoot, 'sidecars'), { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const entryPath = path.join(pluginRoot, 'sidecars', entry.name);
      const isDir =
        entry.isDirectory() || (entry.isSymbolicLink() && (await fs.stat(entryPath).catch(() => null))?.isDirectory());
      if (!isDir) continue;
      const manifest = await readJsonSafe(path.join(entryPath, 'sidecar.json'));
      if (
        manifest &&
        (manifest.has_web_ui === true || (Array.isArray(manifest?.ui_config?.views) && manifest.ui_config.views.length > 0))
      ) {
        return true;
      }
    }
  } catch {
    // Missing or unreadable sidecars dir
  }
  return false;
}

async function countSubdirsSafe(dirPath) {
  try {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    let count = 0;
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dirPath, entry.name);
      if (entry.isDirectory() || (entry.isSymbolicLink() && (await fs.stat(full).catch(() => null))?.isDirectory())) {
        count += 1;
      }
    }
    return count;
  } catch {
    return 0;
  }
}

async function hasMarkdownFilesSafe(dirPath) {
  try {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    return entries.some((entry) => !entry.name.startsWith('.') && entry.name.endsWith('.md'));
  } catch {
    return false;
  }
}

async function hasNonEmptyMcpConfig(pluginRoot) {
  const cfg = await readJsonSafe(path.join(pluginRoot, 'mcp_config.json'));
  return Boolean(cfg?.mcpServers && typeof cfg.mcpServers === 'object' && Object.keys(cfg.mcpServers).length > 0);
}

/**
 * Inspects a plugin folder to determine whether it provides an IDE UI / sidecar extension
 * that should stay active by default when Project-Only Mode is enabled.
 */
export async function inspectPluginIdeUiStatus(pluginRoot, dirName = '') {
  if (!pluginRoot) {
    return {
      hasWebUiSidecar: false,
      skillsCount: 0,
      hasRules: false,
      hasAgents: false,
      hasMcp: false,
      hasUiDir: false,
      isIdeUiPlugin: false,
    };
  }
  const [hasWebUiSidecar, skillsCount, hasRules, hasAgents, hasMcp, uiStat] = await Promise.all([
    hasWebUiSidecarManifest(pluginRoot),
    countSubdirsSafe(path.join(pluginRoot, 'skills')),
    hasMarkdownFilesSafe(path.join(pluginRoot, 'rules')),
    hasMarkdownFilesSafe(path.join(pluginRoot, 'agents')),
    hasNonEmptyMcpConfig(pluginRoot),
    fs.stat(path.join(pluginRoot, 'ui')).catch(() => null),
  ]);
  const hasUiDir = Boolean(uiStat?.isDirectory());
  const cleanId = typeof dirName === 'string' && dirName.trim() ? dirName.trim() : path.basename(pluginRoot);
  const isIdeUiPlugin = Boolean(
    hasWebUiSidecar &&
      ((skillsCount === 0 && !hasRules && !hasAgents) ||
        ((hasUiDir || KNOWN_IDE_UI_PLUGIN_IDS.has(cleanId)) && !hasRules && !hasAgents && !hasMcp))
  );
  return { hasWebUiSidecar, skillsCount, hasRules, hasAgents, hasMcp, hasUiDir, isIdeUiPlugin };
}

/**
 * Resolves whether a global plugin is exempted from being paused by Project-Only Mode.
 */
export function resolvePluginProjectOnlyExemption({
  pluginId,
  isProtectedSelf = false,
  isIdeUiPlugin = false,
  overrides = {},
} = {}) {
  if (isProtectedSelf) {
    return { exempt: true, reason: 'self', isDefaultExempt: true, userOverride: null };
  }
  if (overrides && Object.prototype.hasOwnProperty.call(overrides, pluginId) && typeof overrides[pluginId] === 'boolean') {
    return {
      exempt: overrides[pluginId],
      reason: overrides[pluginId] ? 'user-pinned' : 'user-unpinned',
      isDefaultExempt: Boolean(isIdeUiPlugin),
      userOverride: overrides[pluginId],
    };
  }
  if (isIdeUiPlugin) {
    return { exempt: true, reason: 'ide-ui', isDefaultExempt: true, userOverride: null };
  }
  return { exempt: false, reason: 'none', isDefaultExempt: false, userOverride: null };
}

/**
 * Dynamically resolves the plugin and sidecar IDs belonging to this manager installation
 * from `plugin.json`, `sidecars/<name>/sidecar.json`, runtime env vars, and symlink realpaths.
 */
export async function resolveProtectedSelfIds({
  appRoot = APP_ROOT,
  pluginsDir = '',
  sidecarDir = '',
  env = process.env,
} = {}) {
  const pluginIds = new Set();
  const sidecarIds = new Set();
  const resolvedRoot = path.resolve(appRoot || APP_ROOT);
  const realAppRoot = await fs.realpath(resolvedRoot).catch(() => resolvedRoot);

  const pluginManifest =
    (await readJsonSafe(path.join(resolvedRoot, 'plugin.json'))) ||
    (await readJsonSafe(path.join(resolvedRoot, '.antigravity-plugin', 'plugin.json'))) ||
    (await readJsonSafe(path.join(resolvedRoot, '.gemini-plugin', 'plugin.json')));

  const manifestPluginId = typeof pluginManifest?.name === 'string' ? pluginManifest.name.trim() : '';
  if (manifestPluginId) {
    pluginIds.add(manifestPluginId);
  }

  try {
    const sidecarEntries = await fs.readdir(path.join(resolvedRoot, 'sidecars'), { withFileTypes: true });
    for (const entry of sidecarEntries) {
      if (!entry.isDirectory()) continue;
      const sidecarManifest = await readJsonSafe(path.join(resolvedRoot, 'sidecars', entry.name, 'sidecar.json'));
      if (!sidecarManifest) continue;
      if (manifestPluginId) {
        sidecarIds.add(`${manifestPluginId}/${entry.name}`);
      } else {
        sidecarIds.add(entry.name);
      }
    }
  } catch {
    // No sidecars subfolder
  }

  if (sidecarDir) {
    const base = path.basename(path.resolve(sidecarDir));
    if (base) sidecarIds.add(base);
  }

  const envPluginId = typeof env?.ANTIGRAVITY_PLUGIN_ID === 'string' ? env.ANTIGRAVITY_PLUGIN_ID.trim() : '';
  if (envPluginId) {
    pluginIds.add(envPluginId);
  }

  const envSidecarId = typeof env?.ANTIGRAVITY_SIDECAR_ID === 'string' ? env.ANTIGRAVITY_SIDECAR_ID.trim() : '';
  if (envSidecarId) {
    sidecarIds.add(envSidecarId);
    const slashIdx = envSidecarId.indexOf('/');
    if (slashIdx > 0) {
      pluginIds.add(envSidecarId.slice(0, slashIdx));
    }
  }

  if (pluginsDir) {
    try {
      const entries = await fs.readdir(pluginsDir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name === '_disabled' || entry.name.startsWith('.')) continue;
        const candidate = path.join(pluginsDir, entry.name);
        if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
        const targetReal = await fs.realpath(candidate).catch(() => null);
        if (targetReal && pathsEqual(targetReal, realAppRoot)) {
          pluginIds.add(entry.name);
        }
      }
    } catch {
      // Missing or unreadable pluginsDir
    }
  }

  return { pluginIds, sidecarIds, realAppRoot };
}

/**
 * Checks whether a plugin or sidecar ID corresponds to this protected manager installation.
 */
export function isProtectedSelfPlugin(pluginId, protectedInfo) {
  const clean = typeof pluginId === 'string' ? pluginId.trim() : '';
  if (!clean || !protectedInfo) return false;
  if (protectedInfo instanceof Set) {
    return protectedInfo.has(clean);
  }
  if (Array.isArray(protectedInfo)) {
    return protectedInfo.includes(clean);
  }
  return Boolean(protectedInfo.pluginIds?.has?.(clean) || protectedInfo.sidecarIds?.has?.(clean));
}
