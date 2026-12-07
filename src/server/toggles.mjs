import fs from 'node:fs/promises';
import path from 'node:path';
import { createBackup } from './backups.mjs';
import { APP_ROOT } from './config.mjs';
import { isPathInsideOrEqual, normalizeComparePath, pathsEqual } from './environment.mjs';
import {
  inspectPluginIdeUiStatus,
  isProtectedSelfPlugin,
  PROTECTED_SELF_ERROR,
  resolvePluginProjectOnlyExemption,
  resolveProtectedSelfIds,
} from './self-protection.mjs';

async function resolveProtectedInfo({ protectedPluginIds, appRoot = APP_ROOT, pluginsDir = '' } = {}) {
  if (protectedPluginIds) return protectedPluginIds;
  return resolveProtectedSelfIds({ appRoot, pluginsDir });
}

function assertSafeFolderName(id) {
  if (!id || id.includes('/') || id.includes('\\') || id === '.' || id === '..' || id === '_disabled') {
    throw new Error('Invalid item name.');
  }
}

export async function moveDirSafe(src, dest) {
  await fs.mkdir(path.dirname(dest), { recursive: true });
  try {
    await fs.rename(src, dest);
  } catch (err) {
    if (err?.code === 'EXDEV') {
      await fs.cp(src, dest, { recursive: true });
      await fs.rm(src, { recursive: true, force: true });
      return;
    }
    throw err;
  }
}

async function pathExists(targetPath) {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function findPluginManifestPath(pluginRoot) {
  const candidates = [
    path.join(pluginRoot, 'plugin.json'),
    path.join(pluginRoot, '.antigravity-plugin', 'plugin.json'),
    path.join(pluginRoot, '.gemini-plugin', 'plugin.json'),
  ];
  for (const candidate of candidates) {
    if (await pathExists(candidate)) return candidate;
  }
  return null;
}

async function setPluginManifestDisabledFlag(pluginRoot, disabled, { backupDir = null } = {}) {
  const manifestPath = await findPluginManifestPath(pluginRoot);
  if (!manifestPath) return false;
  const manifest = await readJsonSafe(manifestPath, null);
  if (!manifest || typeof manifest !== 'object') return false;

  if (disabled) {
    if (manifest.disabled === true) return false;
    manifest.disabled = true;
  } else {
    if (!Object.prototype.hasOwnProperty.call(manifest, 'disabled') && manifest.disabled !== true) {
      return false;
    }
    delete manifest.disabled;
  }

  const res = await writeJsonIfChanged(manifestPath, manifest, { backupDir });
  return res.written;
}

/**
 * Enables or disables a standalone skill using a sibling `_disabled/` directory.
 */
export async function toggleStandaloneSkill({ skillsDir, skillId, enabled }) {
  assertSafeFolderName(skillId);
  const activePath = path.join(skillsDir, skillId);
  const disabledDir = path.join(skillsDir, '_disabled');
  const disabledPath = path.join(disabledDir, skillId);
  const wantEnabled = Boolean(enabled);

  const [activeExists, disabledExists] = await Promise.all([
    pathExists(activePath),
    pathExists(disabledPath),
  ]);

  if (wantEnabled) {
    if (disabledExists && !activeExists) {
      await moveDirSafe(disabledPath, activePath);
    } else if (!activeExists && !disabledExists) {
      throw new Error(`Could not find skill "${skillId}" on disk. Try refreshing folders.`);
    }
  } else {
    if (activeExists && !disabledExists) {
      await moveDirSafe(activePath, disabledPath);
    } else if (!activeExists && !disabledExists) {
      throw new Error(`Could not find skill "${skillId}" on disk. Try refreshing folders.`);
    }
  }
  return { skillId, enabled: wantEnabled };
}

/**
 * Enables or disables a project-scoped plugin cleanly across `_disabled/` and `plugin.json` `disabled` flags.
 */
export async function toggleProjectPluginEnabled({ projectDir, pluginId, enabled, backupDir = null }) {
  assertSafeFolderName(pluginId);
  const wantEnabled = Boolean(enabled);
  const pluginsDir = path.join(projectDir, '.agents', 'plugins');
  const activePath = path.join(pluginsDir, pluginId);
  const disabledPath = path.join(pluginsDir, '_disabled', pluginId);

  const [activeExists, disabledExists] = await Promise.all([
    pathExists(activePath),
    pathExists(disabledPath),
  ]);

  if (wantEnabled) {
    if (disabledExists && !activeExists) {
      await moveDirSafe(disabledPath, activePath);
      await setPluginManifestDisabledFlag(activePath, false, { backupDir });
    } else if (activeExists) {
      await setPluginManifestDisabledFlag(activePath, false, { backupDir });
    } else {
      throw new Error(`Could not find project plugin "${pluginId}" in .agents/plugins/. Try refreshing folders.`);
    }
  } else {
    if (activeExists && !disabledExists) {
      await moveDirSafe(activePath, disabledPath);
    } else if (!activeExists && disabledExists) {
      // Already in _disabled/; keep idempotent
    } else if (activeExists && disabledExists) {
      await setPluginManifestDisabledFlag(activePath, true, { backupDir });
    } else {
      throw new Error(`Could not find project plugin "${pluginId}" in .agents/plugins/. Try refreshing folders.`);
    }
  }

  return { pluginId, scope: 'project', enabled: wantEnabled };
}

/**
 * Enables or disables a plugin in `~/.gemini/config/config.json` after creating a `.bak` backup.
 */
export async function togglePluginEnabled({
  configJsonPath,
  backupDir,
  pluginId,
  enabled,
  protectedPluginIds = null,
  appRoot = APP_ROOT,
  pluginsDir = '',
}) {
  assertSafeFolderName(pluginId);
  if (!enabled) {
    const protectedInfo = await resolveProtectedInfo({ protectedPluginIds, appRoot, pluginsDir });
    if (isProtectedSelfPlugin(pluginId, protectedInfo)) {
      throw new Error(PROTECTED_SELF_ERROR);
    }
  }
  let config = {};
  try {
    config = JSON.parse(await fs.readFile(configJsonPath, 'utf8'));
  } catch {
    config = {};
  }

  if (!config.plugins || typeof config.plugins !== 'object') {
    config.plugins = {};
  }
  config.plugins[pluginId] = { ...(config.plugins[pluginId] || {}), enabled: Boolean(enabled) };

  await writeJsonIfChanged(configJsonPath, config, { backupDir });
  return { pluginId, enabled: Boolean(enabled) };
}

/**
 * Customizes whether a bundled skill inside a plugin is active for a specific project
 * by updating `<project>/.agents/skills.json` `exclude` rules.
 */
export async function toggleProjectPluginSkill({ projectDir, backupDir, pluginId, skillId, enabled }) {
  assertSafeFolderName(pluginId);
  assertSafeFolderName(skillId);

  const skillsJsonPath = path.join(projectDir, '.agents', 'skills.json');

  let cfg = {};
  try {
    cfg = JSON.parse(await fs.readFile(skillsJsonPath, 'utf8'));
  } catch {
    cfg = {};
  }

  const key = `${pluginId}:${skillId}`;
  const current = new Set(Array.isArray(cfg.exclude) ? cfg.exclude : []);

  if (enabled) {
    current.delete(key);
    current.delete(skillId);
  } else {
    current.add(key);
  }

  cfg.exclude = Array.from(current).sort();
  await writeJsonIfChanged(skillsJsonPath, cfg, { backupDir });
  return { pluginId, skillId, enabled: Boolean(enabled) };
}

/**
 * Bulk enables or disables standalone project skills and project-scoped plugin sub-skills idempotently.
 */
export async function bulkToggleProjectSkills({
  projectDir,
  backupDir,
  skills = [],
  pluginSkills = [],
  enabled,
}) {
  const targetEnabled = Boolean(enabled);
  const resolvedProject = path.resolve(projectDir);
  const skillsDir = path.join(resolvedProject, '.agents', 'skills');

  let toggledSkillsCount = 0;
  for (const skillId of Array.isArray(skills) ? skills : []) {
    assertSafeFolderName(skillId);
    const activePath = path.join(skillsDir, skillId);
    const disabledPath = path.join(skillsDir, '_disabled', skillId);
    const srcPath = targetEnabled ? disabledPath : activePath;
    const destPath = targetEnabled ? activePath : disabledPath;
    const srcExists = await fs.access(srcPath).then(() => true).catch(() => false);
    const destExists = await fs.access(destPath).then(() => true).catch(() => false);
    if (srcExists && !destExists) {
      await toggleStandaloneSkill({ skillsDir, skillId, enabled: targetEnabled });
      toggledSkillsCount += 1;
    }
  }

  let updatedPluginSkillsCount = 0;
  const pluginEntries = Array.isArray(pluginSkills) ? pluginSkills : [];
  if (pluginEntries.length > 0) {
    for (const entry of pluginEntries) {
      assertSafeFolderName(entry?.pluginId);
      assertSafeFolderName(entry?.skillId);
    }
    const skillsJsonPath = path.join(resolvedProject, '.agents', 'skills.json');
    const cfg = await readJsonSafe(skillsJsonPath, {});
    const current = new Set(Array.isArray(cfg.exclude) ? cfg.exclude : []);

    for (const entry of pluginEntries) {
      const key = `${entry.pluginId}:${entry.skillId}`;
      if (targetEnabled) {
        const hadKey = current.delete(key);
        const hadBare = current.delete(entry.skillId);
        if (hadKey || hadBare) updatedPluginSkillsCount += 1;
      } else if (!current.has(key)) {
        current.add(key);
        updatedPluginSkillsCount += 1;
      }
    }

    if (updatedPluginSkillsCount > 0) {
      await createBackup(skillsJsonPath, backupDir);
      cfg.exclude = Array.from(current).sort();
      await writeJsonSafe(skillsJsonPath, cfg);
    }
  }

  return {
    ok: true,
    enabled: targetEnabled,
    toggledSkillsCount,
    updatedPluginSkillsCount,
  };
}

/**
 * Moves a standalone skill between Global and a Project folder.
 */
export async function moveStandaloneSkill({ fromDir, toDir, skillId, enabled = true }) {
  assertSafeFolderName(skillId);
  const src = enabled ? path.join(fromDir, skillId) : path.join(fromDir, '_disabled', skillId);
  const dest = enabled ? path.join(toDir, skillId) : path.join(toDir, '_disabled', skillId);

  try {
    await fs.access(dest);
    throw new Error('A skill with that name already exists in the destination.');
  } catch (err) {
    if (err.message.includes('already exists')) throw err;
  }

  await moveDirSafe(src, dest);
  return { skillId };
}

/**
 * Moves a plugin folder cleanly between Global (`~/.gemini/config/plugins`) and a Project (`<project>/.agents/plugins`).
 */
export async function movePluginScope({
  fromScope,
  toScope,
  pluginId,
  pluginsDir,
  projectDir,
  configJsonPath,
  backupDir,
  enabled = true,
  protectedPluginIds = null,
  appRoot = APP_ROOT,
}) {
  assertSafeFolderName(pluginId);
  const srcScope = fromScope === 'project' ? 'project' : 'global';
  const dstScope = toScope === 'project' ? 'project' : 'global';
  if (srcScope === dstScope) {
    throw new Error('Source and destination scopes must be different.');
  }
  if (srcScope === 'global') {
    const protectedInfo = await resolveProtectedInfo({ protectedPluginIds, appRoot, pluginsDir });
    if (isProtectedSelfPlugin(pluginId, protectedInfo)) {
      throw new Error(PROTECTED_SELF_ERROR);
    }
  }

  const resolvedProject = path.resolve(projectDir);
  const projectPluginsDir = path.join(resolvedProject, '.agents', 'plugins');
  let srcPath;
  if (srcScope === 'global') {
    srcPath = path.join(pluginsDir, pluginId);
  } else {
    const activeProjPath = path.join(projectPluginsDir, pluginId);
    const disabledProjPath = path.join(projectPluginsDir, '_disabled', pluginId);
    srcPath = (await pathExists(activeProjPath)) ? activeProjPath : disabledProjPath;
  }
  const destPath =
    dstScope === 'global'
      ? path.join(pluginsDir, pluginId)
      : enabled
        ? path.join(projectPluginsDir, pluginId)
        : path.join(projectPluginsDir, '_disabled', pluginId);

  const srcExists = await fs.access(srcPath).then(() => true).catch(() => false);
  if (!srcExists) {
    throw new Error(`Could not find plugin "${pluginId}" in the ${srcScope} folder.`);
  }
  const destExists = await fs.access(destPath).then(() => true).catch(() => false);
  if (destExists) {
    throw new Error(`A plugin named "${pluginId}" already exists in the ${dstScope} folder.`);
  }

  await moveDirSafe(srcPath, destPath);

  if (configJsonPath) {
    const config = await readJsonSafe(configJsonPath, {});
    if (!config.plugins || typeof config.plugins !== 'object') {
      config.plugins = {};
    }
    if (dstScope === 'global') {
      config.plugins[pluginId] = { ...(config.plugins[pluginId] || {}), enabled: Boolean(enabled) };
    } else if (Object.prototype.hasOwnProperty.call(config.plugins, pluginId)) {
      delete config.plugins[pluginId];
    }
    await writeJsonIfChanged(configJsonPath, config, { backupDir });
  }

  return { pluginId, fromScope: srcScope, toScope: dstScope, destDir: destPath };
}

const isolationLocks = new Map();

function withIsolationLock(isolationFile, fn) {
  const key = normalizeComparePath(isolationFile);
  const prev = isolationLocks.get(key) || Promise.resolve();
  const next = prev.then(fn, fn);
  const settled = next
    .catch(() => {})
    .finally(() => {
      if (isolationLocks.get(key) === settled) isolationLocks.delete(key);
    });
  isolationLocks.set(key, settled);
  return next;
}

async function readJsonSafe(filePath, fallback) {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

async function writeJsonSafe(filePath, data) {
  const resolved = path.resolve(filePath);
  await fs.mkdir(path.dirname(resolved), { recursive: true });
  const tmpPath = `${resolved}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  try {
    await fs.writeFile(tmpPath, JSON.stringify(data, null, 2), 'utf8');
    await fs.rename(tmpPath, resolved);
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}

function isDeepEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!isDeepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (typeof a === 'object') {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    for (const k of keysA) {
      if (!Object.prototype.hasOwnProperty.call(b, k) || !isDeepEqual(a[k], b[k])) return false;
    }
    return true;
  }
  return false;
}

const MISSING_FILE = Symbol('missing-file');

async function writeJsonIfChanged(filePath, data, { backupDir = null } = {}) {
  const existing = await readJsonSafe(filePath, MISSING_FILE);
  if (existing !== MISSING_FILE && isDeepEqual(existing, data)) {
    return { written: false };
  }
  if (backupDir && existing !== MISSING_FILE) {
    await createBackup(filePath, backupDir);
  }
  await writeJsonSafe(filePath, data);
  return { written: true };
}

async function listActiveGlobalPluginIds(
  pluginsDir,
  configPlugins,
  protectedInfo = null,
  projectOnlyExemptions = {}
) {
  const active = new Set();
  try {
    const entries = await fs.readdir(pluginsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === '_disabled' || entry.name.startsWith('.')) continue;
      const isProtectedSelf = isProtectedSelfPlugin(entry.name, protectedInfo);
      if (isProtectedSelf) continue;
      const pluginRoot = path.join(pluginsDir, entry.name);
      if (entry.isSymbolicLink()) {
        const stat = await fs.stat(pluginRoot).catch(() => null);
        if (!stat?.isDirectory()) continue;
      } else if (!entry.isDirectory()) {
        continue;
      }
      const manifest =
        (await readJsonSafe(path.join(pluginRoot, 'plugin.json'), null)) ||
        (await readJsonSafe(path.join(pluginRoot, '.antigravity-plugin', 'plugin.json'), null)) ||
        (await readJsonSafe(path.join(pluginRoot, '.gemini-plugin', 'plugin.json'), null));
      if (!manifest) continue;
      const ideUiStatus = await inspectPluginIdeUiStatus(pluginRoot, entry.name);
      const exemption = resolvePluginProjectOnlyExemption({
        pluginId: entry.name,
        isProtectedSelf,
        isIdeUiPlugin: ideUiStatus.isIdeUiPlugin,
        overrides: projectOnlyExemptions,
      });
      if (exemption.exempt) continue;
      const cfg = configPlugins?.[entry.name];
      const enabled = typeof cfg?.enabled === 'boolean' ? cfg.enabled : manifest.disabled !== true;
      if (enabled) active.add(entry.name);
    }
  } catch {
    // Fallback to configPlugins entries if pluginsDir unreadable
    for (const [id, cfg] of Object.entries(configPlugins || {})) {
      const isProtectedSelf = isProtectedSelfPlugin(id, protectedInfo);
      if (isProtectedSelf) continue;
      const exemption = resolvePluginProjectOnlyExemption({
        pluginId: id,
        isProtectedSelf,
        isIdeUiPlugin: false,
        overrides: projectOnlyExemptions,
      });
      if (exemption.exempt) continue;
      if (cfg?.enabled === true) active.add(id);
    }
  }
  return Array.from(active).sort();
}

async function listActiveGlobalSkillIds(globalSkillsDir) {
  const active = [];
  try {
    const entries = await fs.readdir(globalSkillsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === '_disabled' || entry.name.startsWith('.')) continue;
      const full = path.join(globalSkillsDir, entry.name);
      if (entry.isDirectory() || (entry.isSymbolicLink() && (await fs.stat(full).catch(() => null))?.isDirectory())) {
        active.push(entry.name);
      }
    }
  } catch {
    // Missing global skills dir
  }
  return active.sort();
}

async function restoreGlobalSnapshot({ isoState, configJsonPath, globalSkillsDir, backupDir }) {
  let restoredPluginsCount = 0;
  let restoredSkillsCount = 0;
  let configWritten = false;

  if (Array.isArray(isoState.pausedPlugins) && isoState.pausedPlugins.length > 0) {
    const config = await readJsonSafe(configJsonPath, {});
    if (!config.plugins || typeof config.plugins !== 'object') config.plugins = {};
    for (const pluginId of isoState.pausedPlugins) {
      if (config.plugins[pluginId]?.enabled !== true) {
        config.plugins[pluginId] = { ...(config.plugins[pluginId] || {}), enabled: true };
        restoredPluginsCount += 1;
      }
    }
    const writeRes = await writeJsonIfChanged(configJsonPath, config, { backupDir });
    configWritten = writeRes.written;
  }

  for (const skillId of isoState.pausedGlobalSkills || []) {
    try {
      await toggleStandaloneSkill({ skillsDir: globalSkillsDir, skillId, enabled: true });
      restoredSkillsCount += 1;
    } catch {
      // Skill may have been moved or trashed while isolated; skip gracefully
    }
  }

  return { restoredPluginsCount, restoredSkillsCount, configWritten };
}

async function applyGlobalPause({
  projectDir,
  configJsonPath,
  globalSkillsDir,
  pluginsDir,
  backupDir,
  protectedPluginIds = null,
  appRoot = APP_ROOT,
  projectOnlyExemptions = {},
}) {
  const config = await readJsonSafe(configJsonPath, {});
  if (!config.plugins || typeof config.plugins !== 'object') config.plugins = {};

  const protectedInfo = await resolveProtectedInfo({ protectedPluginIds, appRoot, pluginsDir });
  const pausedPlugins = await listActiveGlobalPluginIds(
    pluginsDir,
    config.plugins,
    protectedInfo,
    projectOnlyExemptions
  );
  let configWritten = false;
  if (pausedPlugins.length > 0) {
    for (const pluginId of pausedPlugins) {
      config.plugins[pluginId] = { ...(config.plugins[pluginId] || {}), enabled: false };
    }
    const writeRes = await writeJsonIfChanged(configJsonPath, config, { backupDir });
    configWritten = writeRes.written;
  }

  const activeSkills = await listActiveGlobalSkillIds(globalSkillsDir);
  const pausedGlobalSkills = [];
  for (const skillId of activeSkills) {
    try {
      await toggleStandaloneSkill({ skillsDir: globalSkillsDir, skillId, enabled: false });
      pausedGlobalSkills.push(skillId);
    } catch {
      // Skip if move fails
    }
  }

  return {
    activeProjectDir: path.resolve(projectDir),
    pausedPlugins,
    pausedGlobalSkills,
    lockedAt: new Date().toISOString(),
    configWritten,
  };
}

/**
 * Toggles Project-Only Isolation Mode for a project:
 * persists `projectOnly` in `<project>/.agents/skills.json` and snapshots/pauses active globals reversibly.
 */
export async function setProjectOnlyIsolation({
  projectDir,
  enabled,
  configJsonPath,
  globalSkillsDir,
  pluginsDir,
  backupDir,
  isolationFile,
  protectedPluginIds = null,
  appRoot = APP_ROOT,
  projectOnlyExemptions = {},
}) {
  return withIsolationLock(isolationFile, async () => {
    const resolvedProject = path.resolve(projectDir);
    const skillsJsonPath = path.join(resolvedProject, '.agents', 'skills.json');
    const skillsCfg = await readJsonSafe(skillsJsonPath, {});
    skillsCfg.projectOnly = Boolean(enabled);
    await writeJsonIfChanged(skillsJsonPath, skillsCfg, { backupDir });

    const iso = await readJsonSafe(isolationFile, {
      activeProjectDir: null,
      pausedPlugins: [],
      pausedGlobalSkills: [],
      isolatedProjects: [],
    });
    const isolatedMap = new Map();
    for (const p of Array.isArray(iso.isolatedProjects) ? iso.isolatedProjects : []) {
      const resolved = path.resolve(p);
      const key = normalizeComparePath(resolved);
      if (key && !isolatedMap.has(key)) isolatedMap.set(key, resolved);
    }
    const resolvedProjectKey = normalizeComparePath(resolvedProject);

    if (enabled) {
      isolatedMap.set(resolvedProjectKey, resolvedProject);
      if (iso.activeProjectDir) {
        const currentLocked = path.resolve(iso.activeProjectDir);
        const config = await readJsonSafe(configJsonPath, {});
        if (!config.plugins || typeof config.plugins !== 'object') config.plugins = {};
        const protectedInfo = await resolveProtectedInfo({ protectedPluginIds, appRoot, pluginsDir });
        const deltaPlugins = await listActiveGlobalPluginIds(
          pluginsDir,
          config.plugins,
          protectedInfo,
          projectOnlyExemptions
        );
        if (deltaPlugins.length > 0) {
          for (const pluginId of deltaPlugins) {
            config.plugins[pluginId] = { ...(config.plugins[pluginId] || {}), enabled: false };
          }
          await writeJsonIfChanged(configJsonPath, config, { backupDir });
        }
        const deltaSkills = [];
        for (const skillId of await listActiveGlobalSkillIds(globalSkillsDir)) {
          try {
            await toggleStandaloneSkill({ skillsDir: globalSkillsDir, skillId, enabled: false });
            deltaSkills.push(skillId);
          } catch {
            // Skip if move fails
          }
        }
        const mergedPlugins = Array.from(new Set([...(iso.pausedPlugins || []), ...deltaPlugins])).sort();
        const mergedSkills = Array.from(new Set([...(iso.pausedGlobalSkills || []), ...deltaSkills])).sort();
        const nextIso = {
          activeProjectDir: resolvedProject,
          pausedPlugins: mergedPlugins,
          pausedGlobalSkills: mergedSkills,
          lockedAt: pathsEqual(currentLocked, resolvedProject) && iso.lockedAt ? iso.lockedAt : new Date().toISOString(),
          isolatedProjects: Array.from(isolatedMap.values()),
        };
        await writeJsonIfChanged(isolationFile, nextIso);
        return {
          projectOnly: true,
          pausedPluginsCount: mergedPlugins.length,
          pausedSkillsCount: mergedSkills.length,
        };
      }
      const snap = await applyGlobalPause({
        projectDir: resolvedProject,
        configJsonPath,
        globalSkillsDir,
        pluginsDir,
        backupDir,
        protectedPluginIds,
        appRoot,
        projectOnlyExemptions,
      });
      const { configWritten: _ignored, ...persistedSnap } = snap;
      await writeJsonIfChanged(isolationFile, { ...persistedSnap, isolatedProjects: Array.from(isolatedMap.values()) });
      return {
        projectOnly: true,
        pausedPluginsCount: snap.pausedPlugins.length,
        pausedSkillsCount: snap.pausedGlobalSkills.length,
      };
    }

    isolatedMap.delete(resolvedProjectKey);
    let restored = { restoredPluginsCount: 0, restoredSkillsCount: 0, configWritten: false };
    if (iso.activeProjectDir && pathsEqual(iso.activeProjectDir, resolvedProject)) {
      restored = await restoreGlobalSnapshot({ isoState: iso, configJsonPath, globalSkillsDir, backupDir });
      await writeJsonIfChanged(isolationFile, {
        activeProjectDir: null,
        pausedPlugins: [],
        pausedGlobalSkills: [],
        isolatedProjects: Array.from(isolatedMap.values()),
      });
    } else {
      await writeJsonIfChanged(isolationFile, { ...iso, isolatedProjects: Array.from(isolatedMap.values()) });
    }
    return {
      projectOnly: false,
      restoredPluginsCount: restored.restoredPluginsCount,
      restoredSkillsCount: restored.restoredSkillsCount,
    };
  });
}

/**
 * Restores or re-applies Project-Only global pause cleanly in a single atomic step when switching active projects.
 */
export async function syncProjectIsolationOnSwitch({
  nextProjectDir,
  configJsonPath,
  globalSkillsDir,
  pluginsDir,
  backupDir,
  isolationFile,
  protectedPluginIds = null,
  appRoot = APP_ROOT,
  projectOnlyExemptions = {},
}) {
  return withIsolationLock(isolationFile, async () => {
    const resolvedNext = path.resolve(nextProjectDir);
    const [iso, nextCfg] = await Promise.all([
      readJsonSafe(isolationFile, null),
      readJsonSafe(path.join(resolvedNext, '.agents', 'skills.json'), {}),
    ]);
    const nextIsIsolated = nextCfg?.projectOnly === true;
    if (!iso && !nextIsIsolated) {
      return {
        projectDir: resolvedNext,
        projectOnly: false,
        changed: false,
        configWritten: false,
        restoredPluginsCount: 0,
        restoredSkillsCount: 0,
        pausedPluginsCount: 0,
        pausedSkillsCount: 0,
      };
    }

    const baseIso = iso || {
      activeProjectDir: null,
      pausedPlugins: [],
      pausedGlobalSkills: [],
      isolatedProjects: [],
    };
    const isolatedMap = new Map();
    for (const p of Array.isArray(baseIso.isolatedProjects) ? baseIso.isolatedProjects : []) {
      const resolved = path.resolve(p);
      const key = normalizeComparePath(resolved);
      if (key && !isolatedMap.has(key)) isolatedMap.set(key, resolved);
    }
    const resolvedNextKey = normalizeComparePath(resolvedNext);
    const currentLocked = baseIso.activeProjectDir ? path.resolve(baseIso.activeProjectDir) : null;
    let nextState = {
      activeProjectDir: currentLocked,
      pausedPlugins: Array.isArray(baseIso.pausedPlugins) ? [...baseIso.pausedPlugins] : [],
      pausedGlobalSkills: Array.isArray(baseIso.pausedGlobalSkills) ? [...baseIso.pausedGlobalSkills] : [],
      ...(baseIso.lockedAt ? { lockedAt: baseIso.lockedAt } : {}),
    };
    let dirty = false;
    let configWritten = false;
    let restoredPluginsCount = 0;
    let restoredSkillsCount = 0;
    let pausedPluginsCount = nextState.pausedPlugins.length;
    let pausedSkillsCount = nextState.pausedGlobalSkills.length;

    // Case 1: Already locked and target project is also isolated -> atomic transfer with zero restore-then-pause churn
    if (currentLocked && nextIsIsolated) {
      if (!isolatedMap.has(resolvedNextKey)) {
        isolatedMap.set(resolvedNextKey, resolvedNext);
        dirty = true;
      }
      if (!pathsEqual(currentLocked, resolvedNext)) {
        nextState.activeProjectDir = resolvedNext;
        dirty = true;
      }
      const config = await readJsonSafe(configJsonPath, {});
      if (!config.plugins || typeof config.plugins !== 'object') config.plugins = {};
      const protectedInfo = await resolveProtectedInfo({ protectedPluginIds, appRoot, pluginsDir });
      const deltaPlugins = await listActiveGlobalPluginIds(
        pluginsDir,
        config.plugins,
        protectedInfo,
        projectOnlyExemptions
      );
      if (deltaPlugins.length > 0) {
        for (const pluginId of deltaPlugins) {
          config.plugins[pluginId] = { ...(config.plugins[pluginId] || {}), enabled: false };
        }
        const writeRes = await writeJsonIfChanged(configJsonPath, config, { backupDir });
        configWritten = writeRes.written;
        nextState.pausedPlugins = Array.from(new Set([...nextState.pausedPlugins, ...deltaPlugins])).sort();
        dirty = true;
      }
      const deltaSkills = [];
      for (const skillId of await listActiveGlobalSkillIds(globalSkillsDir)) {
        try {
          await toggleStandaloneSkill({ skillsDir: globalSkillsDir, skillId, enabled: false });
          deltaSkills.push(skillId);
        } catch {
          // Skip if move fails
        }
      }
      if (deltaSkills.length > 0) {
        nextState.pausedGlobalSkills = Array.from(new Set([...nextState.pausedGlobalSkills, ...deltaSkills])).sort();
        dirty = true;
      }
      pausedPluginsCount = nextState.pausedPlugins.length;
      pausedSkillsCount = nextState.pausedGlobalSkills.length;
    } else if (currentLocked && !nextIsIsolated) {
      // Case 2: Leaving an isolated project for a non-isolated project -> single restore
      const restored = await restoreGlobalSnapshot({ isoState: baseIso, configJsonPath, globalSkillsDir, backupDir });
      configWritten = restored.configWritten;
      restoredPluginsCount = restored.restoredPluginsCount;
      restoredSkillsCount = restored.restoredSkillsCount;
      nextState = { activeProjectDir: null, pausedPlugins: [], pausedGlobalSkills: [] };
      pausedPluginsCount = 0;
      pausedSkillsCount = 0;
      dirty = true;
      if (isolatedMap.delete(resolvedNextKey)) {
        dirty = true;
      }
    } else if (!currentLocked && nextIsIsolated) {
      // Case 3: Entering an isolated project from an unlocked state -> single pause
      isolatedMap.set(resolvedNextKey, resolvedNext);
      const snap = await applyGlobalPause({
        projectDir: resolvedNext,
        configJsonPath,
        globalSkillsDir,
        pluginsDir,
        backupDir,
        protectedPluginIds,
        appRoot,
        projectOnlyExemptions,
      });
      configWritten = snap.configWritten;
      nextState = {
        activeProjectDir: snap.activeProjectDir,
        pausedPlugins: snap.pausedPlugins,
        pausedGlobalSkills: snap.pausedGlobalSkills,
        lockedAt: snap.lockedAt,
      };
      pausedPluginsCount = snap.pausedPlugins.length;
      pausedSkillsCount = snap.pausedGlobalSkills.length;
      dirty = true;
    } else if (isolatedMap.delete(resolvedNextKey)) {
      // Case 4: Unlocked -> non-isolated project; prune stale isolatedProjects entry if any
      dirty = true;
    }

    let isoWritten = false;
    if (dirty) {
      const isoWriteRes = await writeJsonIfChanged(isolationFile, {
        ...nextState,
        isolatedProjects: Array.from(isolatedMap.values()),
      });
      isoWritten = isoWriteRes.written;
    }

    return {
      projectDir: resolvedNext,
      projectOnly: nextIsIsolated,
      changed: isoWritten || configWritten,
      configWritten,
      restoredPluginsCount,
      restoredSkillsCount,
      pausedPluginsCount,
      pausedSkillsCount,
    };
  });
}

/**
 * Reconciles a single plugin's exemption change immediately if Project-Only Mode is currently active.
 */
export async function reconcilePluginExemptionInActiveIsolation({
  pluginId,
  keepActive,
  projectDir = null,
  configJsonPath,
  pluginsDir,
  backupDir,
  isolationFile,
  protectedPluginIds = null,
  appRoot = APP_ROOT,
}) {
  assertSafeFolderName(pluginId);
  return withIsolationLock(isolationFile, async () => {
    let iso = await readJsonSafe(isolationFile, null);
    if (!iso?.activeProjectDir && projectDir) {
      const resolvedProjectDir = path.resolve(projectDir);
      const skillsCfg = await readJsonSafe(path.join(resolvedProjectDir, '.agents', 'skills.json'), {});
      if (skillsCfg?.projectOnly === true) {
        const isolatedMap = new Map();
        for (const p of Array.isArray(iso?.isolatedProjects) ? iso.isolatedProjects : []) {
          const resolved = path.resolve(p);
          const key = normalizeComparePath(resolved);
          if (key && !isolatedMap.has(key)) isolatedMap.set(key, resolved);
        }
        const resolvedKey = normalizeComparePath(resolvedProjectDir);
        if (resolvedKey && !isolatedMap.has(resolvedKey)) {
          isolatedMap.set(resolvedKey, resolvedProjectDir);
        }
        iso = {
          activeProjectDir: resolvedProjectDir,
          pausedPlugins: Array.isArray(iso?.pausedPlugins) ? iso.pausedPlugins : [],
          pausedGlobalSkills: Array.isArray(iso?.pausedGlobalSkills) ? iso.pausedGlobalSkills : [],
          isolatedProjects: Array.from(isolatedMap.values()),
        };
      }
    }
    if (!iso?.activeProjectDir) {
      return { activeIsolation: false, changed: false, configWritten: false, enabledNow: null };
    }
    const paused = new Set(Array.isArray(iso.pausedPlugins) ? iso.pausedPlugins : []);
    const config = await readJsonSafe(configJsonPath, {});
    if (!config.plugins || typeof config.plugins !== 'object') config.plugins = {};
    let configWritten = false;
    const pluginRoot = path.join(pluginsDir, pluginId);
    const manifest =
      (await readJsonSafe(path.join(pluginRoot, 'plugin.json'), null)) ||
      (await readJsonSafe(path.join(pluginRoot, '.antigravity-plugin', 'plugin.json'), null)) ||
      (await readJsonSafe(path.join(pluginRoot, '.gemini-plugin', 'plugin.json'), null));

    if (keepActive) {
      const wasPaused = paused.delete(pluginId);
      const cfgDisabled = config.plugins[pluginId]?.enabled === false;
      const manifestDisabled = manifest?.disabled === true && config.plugins[pluginId]?.enabled !== true;
      if (wasPaused || cfgDisabled || manifestDisabled) {
        config.plugins[pluginId] = { ...(config.plugins[pluginId] || {}), enabled: true };
        configWritten = (await writeJsonIfChanged(configJsonPath, config, { backupDir })).written;
      }
    } else {
      const protectedInfo = await resolveProtectedInfo({ protectedPluginIds, appRoot, pluginsDir });
      if (isProtectedSelfPlugin(pluginId, protectedInfo)) {
        throw new Error(PROTECTED_SELF_ERROR);
      }
      const cfg = config.plugins[pluginId];
      const currentlyEnabled =
        typeof cfg?.enabled === 'boolean' ? cfg.enabled : manifest ? manifest.disabled !== true : false;
      if (currentlyEnabled) {
        config.plugins[pluginId] = { ...(cfg || {}), enabled: false };
        configWritten = (await writeJsonIfChanged(configJsonPath, config, { backupDir })).written;
        paused.add(pluginId);
      }
    }

    const nextIso = {
      ...iso,
      pausedPlugins: Array.from(paused).sort(),
    };
    const isoWritten = (await writeJsonIfChanged(isolationFile, nextIso)).written;
    return {
      activeIsolation: true,
      changed: configWritten || isoWritten,
      configWritten,
      enabledNow: Boolean(keepActive),
    };
  });
}

async function copyDirDereferencedSafe(srcDir, destDir, visitedRealDirs = new Set()) {
  const realDir = await fs.realpath(srcDir).catch(() => path.resolve(srcDir));
  const visitKey = normalizeComparePath(realDir);
  if (visitedRealDirs.has(visitKey)) return;
  visitedRealDirs.add(visitKey);
  await fs.mkdir(destDir, { recursive: true });

  const entries = await fs.readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const srcEntry = path.join(srcDir, entry.name);
    const destEntry = path.join(destDir, entry.name);

    if (entry.isSymbolicLink()) {
      const stat = await fs.stat(srcEntry).catch(() => null);
      if (!stat) continue;
      const targetReal = await fs.realpath(srcEntry).catch(() => null);
      if (!targetReal) continue;
      if (stat.isDirectory()) {
        await copyDirDereferencedSafe(targetReal, destEntry, visitedRealDirs);
      } else if (stat.isFile()) {
        await fs.copyFile(targetReal, destEntry);
      }
    } else if (entry.isDirectory()) {
      await copyDirDereferencedSafe(srcEntry, destEntry, visitedRealDirs);
    } else if (entry.isFile()) {
      await fs.copyFile(srcEntry, destEntry);
    }
  }
  visitedRealDirs.delete(visitKey);
}

/**
 * Safely copies a skill or plugin from Global, a plugin bundle, or another project into the active project's `.agents/`.
 */
export async function copyItemToProject({ sourcePath, kind = 'skill', itemId, activeProjectDir }) {
  assertSafeFolderName(itemId);
  const safeKind = kind === 'plugin' ? 'plugin' : 'skill';
  const resolvedSource = path.resolve(sourcePath);
  const srcStat = await fs.stat(resolvedSource).catch(() => null);
  if (!srcStat?.isDirectory()) {
    throw new Error('The source folder could not be found.');
  }

  const realSource = await fs.realpath(resolvedSource);
  const targetBase =
    safeKind === 'plugin'
      ? path.join(path.resolve(activeProjectDir), '.agents', 'plugins')
      : path.join(path.resolve(activeProjectDir), '.agents', 'skills');
  const destDir = path.join(targetBase, itemId);

  if (isPathInsideOrEqual(destDir, realSource)) {
    throw new Error('Cannot copy a folder into itself.');
  }

  try {
    await fs.access(destDir);
    throw new Error(`"${itemId}" already exists in this project.`);
  } catch (err) {
    if (err.message.includes('already exists')) throw err;
  }

  await fs.mkdir(targetBase, { recursive: true });
  try {
    await copyDirDereferencedSafe(realSource, destDir);
    if (safeKind === 'plugin') {
      await setPluginManifestDisabledFlag(destDir, false);
    }
  } catch (err) {
    await fs.rm(destDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }

  return { itemId, kind: safeKind, destDir };
}
