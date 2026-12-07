import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  describePathMismatch,
  detectEnvironment,
  isPathInside,
  isPathInsideOrEqual,
  isWindowsStylePath,
  normalizeComparePath,
  normalizeUserPath,
  resolveOsBaseDirs,
} from './environment.mjs';

function slugify(value) {
  return String(value || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'custom-agent';
}

function assertNoNullBytes(value, label = 'Path') {
  if (String(value || '').includes('\0')) {
    throw new Error(`${label} contains an invalid character.`);
  }
}

function isAbsoluteOrHomePath(rawPath) {
  const s = String(rawPath || '').trim();
  if (!s) return false;
  return (
    s === '~' ||
    s.startsWith('~/') ||
    s.startsWith('~\\') ||
    path.isAbsolute(s) ||
    /^[A-Za-z]:[\\/]/.test(s) ||
    /^(?:\\\\|\/\/)/.test(s)
  );
}

function hasParentTraversalSegment(rawPath) {
  return String(rawPath || '')
    .split(/[\\/]/)
    .some((seg) => seg === '..');
}

function assertSafeSkillFolderName(id) {
  const clean = String(id || '').trim();
  if (
    !clean ||
    clean.includes('\0') ||
    clean.includes('/') ||
    clean.includes('\\') ||
    clean === '.' ||
    clean === '..' ||
    clean === '_disabled'
  ) {
    throw new Error('Invalid skill folder name.');
  }
  return clean;
}

async function readJsonSafe(filePath, fallback) {
  if (!filePath) return fallback;
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

async function writeJsonSafe(filePath, payload) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(payload, null, 2), 'utf8');
}

async function pathExists(targetPath) {
  if (!targetPath) return false;
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

function normalizeAgentRecord(raw, { builtIn = true, custom = false } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || '').trim();
  const name = String(raw.name || id).trim();
  if (!id || !name) return null;

  return {
    id,
    name,
    globalSkillsDir: String(raw.globalSkillsDir || '').trim(),
    projectSkillsDir: String(raw.projectSkillsDir || '').trim(),
    detectDirs: Array.isArray(raw.detectDirs)
      ? raw.detectDirs.map((d) => String(d || '').trim()).filter(Boolean)
      : [],
    formatNotes: String(raw.formatNotes || '').trim(),
    builtIn,
    custom,
  };
}

function existsSilent(targetPath) {
  if (!targetPath) return false;
  try {
    return existsSync(targetPath);
  } catch {
    return false;
  }
}

function resolveCandidatePath(rawCandidate, { homeDir, projectDir, envInfo, env }) {
  const raw = String(rawCandidate || '').trim();
  if (!raw) return null;

  if (isAbsoluteOrHomePath(raw)) {
    const osDirs = resolveOsBaseDirs({
      platform: envInfo?.kind === 'windows-local' ? 'win32' : envInfo?.kind === 'macos' ? 'darwin' : 'linux',
      env: env ?? {},
      homeDir,
    });
    if (osDirs.platform === 'linux') {
      if (raw.startsWith('~/.config/') && osDirs.xdgConfigHome) {
        return path.posix.join(osDirs.xdgConfigHome, raw.slice('~/.config/'.length));
      }
      if (raw.startsWith('~/.local/share/') && osDirs.xdgDataHome) {
        return path.posix.join(osDirs.xdgDataHome, raw.slice('~/.local/share/'.length));
      }
    }
    const normalized = normalizeUserPath(raw, envInfo, { homedir: homeDir });
    if (!normalized) return null;
    return envInfo?.kind === 'windows-local' || isWindowsStylePath(normalized)
      ? path.win32.resolve(normalized)
      : path.resolve(normalized);
  }

  if (!projectDir) return null;
  const resolvedProject = isWindowsStylePath(projectDir) ? path.win32.resolve(projectDir) : path.resolve(projectDir);
  if (hasParentTraversalSegment(raw)) return null;
  const resolved = isWindowsStylePath(resolvedProject)
    ? path.win32.resolve(resolvedProject, raw)
    : path.resolve(resolvedProject, raw);
  if (!isPathInsideOrEqual(resolved, resolvedProject)) {
    return null;
  }
  return resolved;
}

/**
 * Returns OS-aware candidate directories for zero-config auto-discovery (e.g. Codex Desktop & OpenClaw).
 */
export function getAutoDiscoveryCandidates(
  agentId,
  { homeDir = os.homedir(), env, envInfo = detectEnvironment() } = {}
) {
  const effectiveEnv = env ?? (homeDir === os.homedir() ? process.env : {});
  const platform =
    envInfo?.kind === 'windows-local' || isWindowsStylePath(homeDir)
      ? 'win32'
      : envInfo?.kind === 'macos'
        ? 'darwin'
        : 'linux';
  const osDirs = resolveOsBaseDirs({ platform, env: effectiveEnv, homeDir });
  const join = platform === 'win32' ? path.win32.join : path.posix.join;
  const out = [];
  const pushUnique = (p) => {
    if (!p) return;
    const trimmed = String(p).trim();
    if (!trimmed) return;
    if (!out.includes(trimmed)) out.push(trimmed);
  };

  if (agentId === 'codex') {
    if (effectiveEnv?.CODEX_HOME) {
      pushUnique(effectiveEnv.CODEX_HOME);
      pushUnique(join(effectiveEnv.CODEX_HOME, 'skills'));
    }
    pushUnique(join(osDirs.homeDir, '.codex'));
    pushUnique(join(osDirs.homeDir, '.codex', 'skills'));
    pushUnique(join(osDirs.agentsDir, 'skills'));
    pushUnique(osDirs.agentsDir);

    if (platform === 'darwin') {
      pushUnique(join(osDirs.appSupportDir, 'Codex'));
      pushUnique(join(osDirs.appSupportDir, 'OpenAI Codex'));
      pushUnique(join(osDirs.appSupportDir, 'com.openai.codex'));
      pushUnique(join(osDirs.xdgConfigHome, 'codex'));
    } else if (platform === 'win32') {
      pushUnique(join(osDirs.appDataDir, 'Codex'));
      pushUnique(join(osDirs.localAppDataDir, 'Codex'));
      pushUnique(join(osDirs.appDataDir, 'OpenAI Codex'));
      pushUnique(join(osDirs.localAppDataDir, 'OpenAI Codex'));
    } else {
      pushUnique(join(osDirs.xdgConfigHome, 'codex'));
      pushUnique(join(osDirs.xdgDataHome, 'codex'));
      pushUnique(join(osDirs.xdgConfigHome, 'Codex'));
      pushUnique(join(osDirs.xdgDataHome, 'Codex'));
    }
  } else if (agentId === 'openclaw') {
    for (const envKey of ['OPENCLAW_HOME', 'OPENCLAW_STATE_DIR', 'OPENCLAW_CONFIG_DIR']) {
      if (effectiveEnv?.[envKey]) {
        pushUnique(effectiveEnv[envKey]);
        pushUnique(join(effectiveEnv[envKey], 'skills'));
      }
    }
    pushUnique(join(osDirs.homeDir, '.openclaw'));
    pushUnique(join(osDirs.homeDir, '.openclaw', 'skills'));

    if (platform === 'darwin') {
      pushUnique(join(osDirs.appSupportDir, 'OpenClaw'));
      pushUnique(join(osDirs.appSupportDir, 'openclaw'));
      pushUnique(join(osDirs.xdgConfigHome, 'openclaw'));
      pushUnique(join(osDirs.xdgDataHome, 'openclaw'));
    } else if (platform === 'win32') {
      pushUnique(join(osDirs.appDataDir, 'OpenClaw'));
      pushUnique(join(osDirs.localAppDataDir, 'OpenClaw'));
      pushUnique(join(osDirs.appDataDir, 'openclaw'));
      pushUnique(join(osDirs.localAppDataDir, 'openclaw'));
    } else {
      pushUnique(join(osDirs.xdgConfigHome, 'openclaw'));
      pushUnique(join(osDirs.xdgDataHome, 'openclaw'));
      pushUnique(join(osDirs.xdgConfigHome, 'OpenClaw'));
      pushUnique(join(osDirs.xdgDataHome, 'OpenClaw'));
    }
  }

  return out;
}

function resolveAutoGlobalSkillsDir(agent, { homeDir, projectDir, envInfo, env }) {
  const defaultResolved = agent.globalSkillsDir
    ? resolveCandidatePath(agent.globalSkillsDir, { homeDir, projectDir, envInfo, env })
    : null;
  if (agent.id !== 'codex' && agent.id !== 'openclaw') {
    return defaultResolved;
  }

  if (defaultResolved) {
    const pMod = isWindowsStylePath(defaultResolved) ? path.win32 : path;
    if (existsSilent(defaultResolved) || existsSilent(pMod.dirname(defaultResolved))) {
      return defaultResolved;
    }
  }

  const candidates = getAutoDiscoveryCandidates(agent.id, { homeDir, env, envInfo });
  for (const candidate of candidates) {
    if (!existsSilent(candidate)) continue;
    const pMod = isWindowsStylePath(candidate) ? path.win32 : path.posix;
    const base = pMod.basename(candidate).toLowerCase();
    return base === 'skills' ? candidate : pMod.join(candidate, 'skills');
  }
  return defaultResolved;
}

function isSkippedEntryName(name) {
  return name === '.git' || name === 'node_modules' || name === '.env' || name.startsWith('.env.');
}

async function copySkillDereferencedSafe(
  srcDir,
  destDir,
  rootRealSource,
  visitedRealDirs = new Set(),
  stats = { copiedFiles: 0, skippedEntries: 0 },
  depth = 0
) {
  if (depth > 16) return stats;
  const realDir = await fs.realpath(srcDir).catch(() => path.resolve(srcDir));
  const visitKey = normalizeComparePath(realDir);
  if (visitedRealDirs.has(visitKey)) return stats;
  visitedRealDirs.add(visitKey);
  await fs.mkdir(destDir, { recursive: true });

  const entries = await fs.readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (isSkippedEntryName(entry.name)) {
      stats.skippedEntries += 1;
      continue;
    }

    const srcEntry = path.join(srcDir, entry.name);
    const destEntry = path.join(destDir, entry.name);

    if (entry.isSymbolicLink()) {
      const targetReal = await fs.realpath(srcEntry).catch(() => null);
      if (!targetReal) {
        stats.skippedEntries += 1;
        continue;
      }
      const insideSource = isPathInsideOrEqual(targetReal, rootRealSource);
      if (!insideSource || isSkippedEntryName(path.basename(targetReal))) {
        stats.skippedEntries += 1;
        continue;
      }
      const stat = await fs.stat(targetReal).catch(() => null);
      if (!stat) {
        stats.skippedEntries += 1;
        continue;
      }
      if (stat.isDirectory()) {
        await copySkillDereferencedSafe(targetReal, destEntry, rootRealSource, visitedRealDirs, stats, depth + 1);
      } else if (stat.isFile()) {
        await fs.copyFile(targetReal, destEntry);
        stats.copiedFiles += 1;
      }
    } else if (entry.isDirectory()) {
      await copySkillDereferencedSafe(srcEntry, destEntry, rootRealSource, visitedRealDirs, stats, depth + 1);
    } else if (entry.isFile()) {
      await fs.copyFile(srcEntry, destEntry);
      stats.copiedFiles += 1;
    }
  }

  visitedRealDirs.delete(visitKey);
  return stats;
}

async function backupExistingSkillDir(destDir, backupDir, skillId, agentId) {
  if (!backupDir) {
    throw new Error('Backup folder is not configured, so existing skills cannot be replaced safely.');
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = path.join(backupDir, `${skillId}.${agentId}.${stamp}.bak`);
  await fs.mkdir(backupDir, { recursive: true });
  await fs.cp(destDir, backupPath, { recursive: true, dereference: true });
  return backupPath;
}

/**
 * Loads the built-in 26-agent registry merged with user-defined custom agents.
 */
export async function loadAgentsRegistry({ registryFile, customAgentsFile } = {}) {
  const builtInRaw = await readJsonSafe(registryFile, { agents: [] });
  const builtInList = Array.isArray(builtInRaw) ? builtInRaw : builtInRaw?.agents || [];
  const customRaw = await readJsonSafe(customAgentsFile, { agents: [] });
  const customList = Array.isArray(customRaw) ? customRaw : customRaw?.agents || [];

  const agents = [];
  const seenIds = new Set();

  for (const item of builtInList) {
    const normalized = normalizeAgentRecord(item, { builtIn: true, custom: false });
    if (!normalized || seenIds.has(normalized.id)) continue;
    seenIds.add(normalized.id);
    agents.push(normalized);
  }

  let customCount = 0;
  for (const item of customList) {
    const normalized = normalizeAgentRecord(item, { builtIn: false, custom: true });
    if (!normalized || seenIds.has(normalized.id)) continue;
    seenIds.add(normalized.id);
    agents.push(normalized);
    customCount += 1;
  }

  return {
    agents,
    builtInCount: agents.length - customCount,
    customCount,
    totalSupported: agents.length,
  };
}

/**
 * Detects which supported AI coding agents exist on disk while keeping Simple Mode uncluttered.
 */
export async function detectInstalledAgents({
  registry,
  homeDir = os.homedir(),
  projectDir = '',
  envInfo = detectEnvironment(),
  env,
} = {}) {
  const effectiveEnv = env ?? (homeDir === os.homedir() ? process.env : {});
  const list = Array.isArray(registry) ? registry : registry?.agents || [];
  const builtInCount = list.filter((a) => !a.custom).length;
  const customCount = list.filter((a) => a.custom).length;
  const detected = [];

  for (const rawAgent of list) {
    const agent = normalizeAgentRecord(rawAgent, {
      builtIn: rawAgent?.builtIn !== false && !rawAgent?.custom,
      custom: Boolean(rawAgent?.custom),
    });
    if (!agent) continue;

    const candidates = new Set(agent.detectDirs);
    if (agent.custom) {
      if (agent.globalSkillsDir) candidates.add(agent.globalSkillsDir);
      if (agent.projectSkillsDir) candidates.add(agent.projectSkillsDir);
    }

    const matchedPaths = [];
    const seenMatched = new Set();
    const recordMatch = (resolved) => {
      if (!resolved) return;
      const key = normalizeComparePath(resolved);
      if (!key || seenMatched.has(key)) return;
      if (existsSilent(resolved)) {
        seenMatched.add(key);
        matchedPaths.push(resolved);
      }
    };

    for (const candidate of candidates) {
      const resolved = resolveCandidatePath(candidate, { homeDir, projectDir, envInfo, env: effectiveEnv });
      recordMatch(resolved);
    }
    if (!agent.custom && (agent.id === 'codex' || agent.id === 'openclaw')) {
      for (const extraCandidate of getAutoDiscoveryCandidates(agent.id, {
        homeDir,
        env: effectiveEnv,
        envInfo,
      })) {
        recordMatch(extraCandidate);
      }
    }

    const isDetectedOnDisk = matchedPaths.length > 0;
    if (!isDetectedOnDisk && !agent.custom) continue;

    const resolvedGlobalSkillsDir = resolveAutoGlobalSkillsDir(agent, {
      homeDir,
      projectDir,
      envInfo,
      env: effectiveEnv,
    });
    const resolvedProjectSkillsDir = agent.projectSkillsDir
      ? resolveCandidatePath(agent.projectSkillsDir, { homeDir, projectDir, envInfo, env: effectiveEnv })
      : null;

    const availableScopes = [];
    if (resolvedGlobalSkillsDir) availableScopes.push('global');
    if (resolvedProjectSkillsDir) availableScopes.push('project');

    detected.push({
      ...agent,
      existsOnDisk: isDetectedOnDisk,
      matchedPaths,
      resolvedGlobalSkillsDir,
      resolvedProjectSkillsDir,
      availableScopes,
    });
  }

  return {
    detected,
    detectedCount: detected.length,
    totalSupported: list.length,
    builtInCount,
    customCount,
    undetectedCount: Math.max(0, list.length - detected.length),
  };
}

/**
 * Validates and saves a custom AI agent skills path into `.local-data/custom-agents.json`.
 */
export async function saveCustomAgent({
  customAgentsFile,
  registryFile,
  name,
  globalSkillsDir = '',
  projectSkillsDir = '',
  formatNotes = '',
  envInfo = detectEnvironment(),
  homeDir = os.homedir(),
} = {}) {
  const cleanName = String(name || '').trim();
  if (!cleanName) {
    throw new Error('Please enter a name for this AI agent.');
  }
  assertNoNullBytes(cleanName, 'Agent name');

  const rawGlobal = String(globalSkillsDir || '').trim();
  const rawProject = String(projectSkillsDir || '').trim();
  assertNoNullBytes(rawGlobal, 'Global skills path');
  assertNoNullBytes(rawProject, 'Project skills path');

  if (!rawGlobal && !rawProject) {
    throw new Error('Please enter at least a Global skills folder or a Project skills folder.');
  }

  if (rawGlobal) {
    const mismatch = describePathMismatch(rawGlobal, envInfo);
    if (mismatch) throw new Error(mismatch);
  }
  if (rawProject) {
    const mismatch = describePathMismatch(rawProject, envInfo);
    if (mismatch) throw new Error(mismatch);
    if (!isAbsoluteOrHomePath(rawProject) && hasParentTraversalSegment(rawProject)) {
      throw new Error('Project skills path cannot use ".." to climb outside the project folder.');
    }
  }

  const normalizedGlobal = rawGlobal
    ? normalizeUserPath(rawGlobal, envInfo, { homedir: homeDir })
    : '';
  const normalizedProject = rawProject
    ? isAbsoluteOrHomePath(rawProject)
      ? normalizeUserPath(rawProject, envInfo, { homedir: homeDir })
      : rawProject.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    : '';

  const registry = await loadAgentsRegistry({ registryFile, customAgentsFile });
  const existingIds = new Set(registry.agents.map((a) => a.id));

  const baseId = `custom-${slugify(cleanName)}`;
  let id = baseId;
  let suffix = 2;
  while (existingIds.has(id)) {
    id = `${baseId}-${suffix}`;
    suffix += 1;
  }

  const customRaw = await readJsonSafe(customAgentsFile, { agents: [] });
  const customList = Array.isArray(customRaw) ? customRaw : customRaw?.agents || [];

  const agent = {
    id,
    name: cleanName,
    globalSkillsDir: normalizedGlobal,
    projectSkillsDir: normalizedProject,
    detectDirs: [normalizedGlobal, normalizedProject].filter(Boolean),
    formatNotes:
      String(formatNotes || '').trim() ||
      'Custom agent folder added by you for syncing SKILL.md skill folders.',
    builtIn: false,
    custom: true,
    createdAt: new Date().toISOString(),
  };

  customList.push(agent);
  await writeJsonSafe(customAgentsFile, { version: 1, agents: customList });

  return { ok: true, agent, customAgents: customList };
}

/**
 * Removes a user-added custom AI agent entry from `.local-data/custom-agents.json`.
 */
export async function removeCustomAgent({ customAgentsFile, id } = {}) {
  const cleanId = String(id || '').trim();
  if (!cleanId) {
    throw new Error('Please choose a custom agent to remove.');
  }

  const customRaw = await readJsonSafe(customAgentsFile, { agents: [] });
  const customList = Array.isArray(customRaw) ? customRaw : customRaw?.agents || [];
  const next = customList.filter((item) => item?.id !== cleanId);
  if (next.length === customList.length) {
    throw new Error('Could not find that custom agent.');
  }

  await writeJsonSafe(customAgentsFile, { version: 1, agents: next });
  return { ok: true, removedId: cleanId, customAgents: next };
}

/**
 * Safely copies a skill folder (dereferenced, skipping .git/.env and escaping symlinks) to another AI agent.
 */
export async function syncSkillToAgent({
  sourcePath,
  skillId,
  targetAgentId,
  targetScope = 'global',
  projectDir = '',
  registry,
  backupDir,
  paths,
  overwrite = false,
  homeDir = os.homedir(),
  envInfo = detectEnvironment(),
  env,
} = {}) {
  const effectiveEnv = env ?? (homeDir === os.homedir() ? process.env : {});
  if (targetScope !== 'global' && targetScope !== 'project') {
    throw new Error('Please choose either "global" or "project" scope.');
  }

  assertNoNullBytes(sourcePath, 'Source path');
  const rawSource = String(sourcePath || '').trim();
  if (!rawSource) {
    throw new Error('Please choose a skill folder to sync.');
  }

  const resolvedSource = path.resolve(rawSource);
  const srcStat = await fs.stat(resolvedSource).catch(() => null);
  if (!srcStat?.isDirectory()) {
    throw new Error('The source skill folder could not be found.');
  }
  const realSource = await fs.realpath(resolvedSource);

  const agents = Array.isArray(registry) ? registry : registry?.agents || [];
  const agent = agents.find((a) => a.id === String(targetAgentId || '').trim());
  if (!agent) {
    throw new Error('Target AI agent was not found in the registry.');
  }

  const safeSkillId = assertSafeSkillFolderName(skillId || path.basename(resolvedSource));

  let targetSkillsBase = '';
  if (targetScope === 'global') {
    if (!agent.globalSkillsDir) {
      throw new Error(`${agent.name} does not have a Global skills path configured.`);
    }
    targetSkillsBase = resolveAutoGlobalSkillsDir(agent, { homeDir, projectDir, envInfo, env: effectiveEnv }) || '';
  } else {
    if (!agent.projectSkillsDir) {
      throw new Error(`${agent.name} does not have a Project skills path configured.`);
    }
    const isCustomAbsolute = agent.custom && isAbsoluteOrHomePath(agent.projectSkillsDir);
    if (!isCustomAbsolute && !String(projectDir || '').trim()) {
      throw new Error('Please select a project folder before syncing to a Project scope.');
    }
    if (!isCustomAbsolute && hasParentTraversalSegment(agent.projectSkillsDir)) {
      throw new Error('Invalid target project skills path.');
    }
    targetSkillsBase = resolveCandidatePath(agent.projectSkillsDir, {
      homeDir,
      projectDir,
      envInfo,
      env: effectiveEnv,
    }) || '';
    if (!isCustomAbsolute && targetSkillsBase) {
      const resolvedProj = isWindowsStylePath(projectDir) ? path.win32.resolve(projectDir) : path.resolve(projectDir);
      if (!isPathInsideOrEqual(targetSkillsBase, resolvedProj)) {
        throw new Error('Target path escapes the active project folder.');
      }
    }
  }

  if (!targetSkillsBase) {
    throw new Error(`Could not resolve a target skills folder for ${agent.name}.`);
  }

  const pTarget = isWindowsStylePath(targetSkillsBase) ? path.win32 : path;
  const resolvedTargetBase = pTarget.resolve(targetSkillsBase);
  const destDir = pTarget.resolve(resolvedTargetBase, safeSkillId);
  if (!isPathInside(destDir, resolvedTargetBase)) {
    throw new Error('Invalid destination skill path.');
  }
  if (isPathInsideOrEqual(destDir, realSource)) {
    throw new Error('Cannot sync a skill folder into itself.');
  }

  const effectiveBackupDir = backupDir || paths?.backupDir;
  let backupPath = null;
  const targetExists = await pathExists(destDir);
  if (targetExists) {
    if (!overwrite) {
      return {
        ok: false,
        needsOverwriteConfirm: true,
        skillId: safeSkillId,
        targetAgentId: agent.id,
        targetAgentName: agent.name,
        targetScope,
        targetPath: destDir,
        message: `"${safeSkillId}" already exists in ${agent.name} (${destDir}). Confirm to back up the existing folder (.bak) and replace it.`,
      };
    }
    backupPath = await backupExistingSkillDir(destDir, effectiveBackupDir, safeSkillId, agent.id);
    await fs.rm(destDir, { recursive: true, force: true });
  }

  await fs.mkdir(resolvedTargetBase, { recursive: true });
  let stats;
  try {
    stats = await copySkillDereferencedSafe(realSource, destDir, realSource);
  } catch (err) {
    await fs.rm(destDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }

  return {
    ok: true,
    skillId: safeSkillId,
    targetAgentId: agent.id,
    targetAgentName: agent.name,
    targetScope,
    destDir,
    backupPath,
    copiedFiles: stats.copiedFiles,
    skippedEntries: stats.skippedEntries,
    message: backupPath
      ? `Backed up the previous copy (.bak) and synced "${safeSkillId}" to ${agent.name}.`
      : `Synced "${safeSkillId}" safely to ${agent.name} (${destDir}).`,
  };
}
