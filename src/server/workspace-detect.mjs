import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { APP_ROOT } from './config.mjs';
import { detectEnvironment, isPathInsideOrEqual, normalizeUserPath, pathsEqual } from './environment.mjs';

let DatabaseSync;
try {
  ({ DatabaseSync } =
    process.getBuiltinModule?.('node:sqlite') ||
    (typeof import.meta?.url === 'string' && import.meta.url.startsWith('file:')
      ? createRequire(import.meta.url)('node:sqlite')
      : {}));
} catch {
  DatabaseSync = null;
}

/**
 * Converts a `file://`, `vscode-remote://`, or plain filesystem path into a normalized local directory path.
 */
export function parseWorkspaceUriToPath(uri, envInfo = detectEnvironment()) {
  const raw = typeof uri === 'string' ? uri.trim() : '';
  if (!raw) return '';
  let candidate = raw;
  if (/^file:\/\//i.test(candidate)) {
    candidate = candidate.replace(/^file:\/\//i, '');
    if (/^localhost\//i.test(candidate)) {
      candidate = candidate.slice('localhost'.length);
    }
    try {
      candidate = decodeURIComponent(candidate);
    } catch {
      // Keep raw string if percent-encoding is malformed
    }
    if (/^\/[a-zA-Z]:(?:\/|$)/.test(candidate)) {
      candidate = candidate.slice(1);
    }
  } else if (/^vscode-remote:\/\//i.test(candidate)) {
    candidate = candidate.replace(/^vscode-remote:\/\/[^/]*/i, '');
    try {
      candidate = decodeURIComponent(candidate);
    } catch {
      // Keep raw string if percent-encoding is malformed
    }
    if (/^\/[a-zA-Z]:(?:\/|$)/.test(candidate)) {
      candidate = candidate.slice(1);
    }
  }
  const normalized = normalizeUserPath(candidate, envInfo);
  if (!normalized) return '';
  if (/^[A-Za-z]:\\$/.test(normalized)) return normalized;
  return normalized.length > 1 ? normalized.replace(/[\\/]+$/, '') : normalized;
}

function parseWorkspaceUrisField(rawField, envInfo) {
  const raw = typeof rawField === 'string' ? rawField.trim() : '';
  if (!raw) return [];
  let entries = [];
  if (raw.startsWith('[')) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) entries = parsed;
    } catch {
      entries = [raw];
    }
  } else {
    entries = [raw];
  }
  return entries.map((u) => parseWorkspaceUriToPath(String(u || ''), envInfo)).filter(Boolean);
}

async function validateDir(rawCandidate, envInfo) {
  const parsed = parseWorkspaceUriToPath(rawCandidate, envInfo);
  if (!parsed) return null;
  const resolved = path.resolve(parsed);
  try {
    const stat = await fs.stat(resolved);
    if (stat.isDirectory()) return resolved;
  } catch {
    // Missing or inaccessible directory
  }
  return null;
}

async function isSelfOrSystemRoot(dirPath, appRoot) {
  const resolved = path.resolve(dirPath);
  const rootPath = path.parse(resolved).root;
  const homeDir = path.resolve(os.homedir());
  if (pathsEqual(resolved, rootPath) || pathsEqual(resolved, homeDir)) return true;

  const realDir = await fs.realpath(resolved).catch(() => resolved);
  const resolvedApp = path.resolve(appRoot || APP_ROOT);
  const realApp = await fs.realpath(resolvedApp).catch(() => resolvedApp);
  const sidecarsDir = path.join(realApp, 'sidecars');
  if (pathsEqual(realDir, realApp) || isPathInsideOrEqual(realDir, sidecarsDir)) {
    return true;
  }
  return false;
}

async function resolveProjectFromRegistry(projectsRegistryDir, projectId, envInfo) {
  if (!projectsRegistryDir || !projectId) return null;
  const safeId = String(projectId).trim();
  if (!safeId || safeId.includes('/') || safeId.includes('\\') || safeId.includes('..')) return null;
  const filePath = path.join(projectsRegistryDir, `${safeId}.json`);
  try {
    const data = JSON.parse(await fs.readFile(filePath, 'utf8'));
    if (!data || data.sidecar) return null;
    const resources = data?.projectResources?.resources;
    if (!Array.isArray(resources)) return null;
    for (const res of resources) {
      const uri = res?.folderUri || res?.gitFolder?.folderUri;
      const valid = await validateDir(uri, envInfo);
      if (valid) return valid;
    }
  } catch {
    // Missing or invalid project registry file
  }
  return null;
}

function queryConversationWorkspaces({ geminiDir, conversationId }) {
  if (!DatabaseSync || !geminiDir) return [];
  const dbPath = path.join(geminiDir, 'antigravity', 'conversation_summaries.db');
  if (!existsSync(dbPath)) return [];

  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1000;');
    const candidates = [];

    const cleanConvId = typeof conversationId === 'string' ? conversationId.trim() : '';
    if (cleanConvId) {
      try {
        const row = db
          .prepare('SELECT workspace_uris FROM conversation_summaries WHERE conversation_id = ? LIMIT 1')
          .get(cleanConvId);
        if (row?.workspace_uris) candidates.push(row.workspace_uris);
      } catch {
        // Ignore query error
      }
    }

    try {
      const rows = db
        .prepare(
          `SELECT workspace_uris
           FROM conversation_summaries
           WHERE nesting_depth = 0
             AND (parent_conversation_id IS NULL OR parent_conversation_id = '')
             AND (agent_name IS NULL OR agent_name = '')
             AND workspace_uris IS NOT NULL
             AND workspace_uris != ''
           ORDER BY (CASE WHEN status = 'CASCADE_RUN_STATUS_RUNNING' THEN 0 ELSE 1 END), last_modified_time DESC
           LIMIT 10`
        )
        .all();
      for (const row of rows) {
        if (row?.workspace_uris) candidates.push(row.workspace_uris);
      }
    } catch {
      // Ignore schema variation
    }

    return candidates;
  } catch {
    return [];
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close error
    }
  }
}

/**
 * Detects the currently opened Antigravity workspace folder using priority order:
 * 1) Host/Webview pushed workspace URIs
 * 2) Sidecar runtime env vars / Antigravity project ID
 * 3) Active Antigravity main conversation state in `conversation_summaries.db`
 * 4) Non-self working directory (`cwd`)
 * 5) Configured fallback project directory
 */
export async function detectCurrentWorkspace({
  hostWorkspaceUris = [],
  conversationId = '',
  env = process.env,
  cwd = process.cwd(),
  geminiDir = '',
  projectsRegistryDir = '',
  appRoot = APP_ROOT,
  defaultProjectDir = '',
  envInfo = null,
} = {}) {
  const effectiveEnvInfo = envInfo || detectEnvironment({ env });
  const buildResult = (resolvedPath, source, detected = true) => ({
    path: resolvedPath,
    name: path.basename(resolvedPath) || resolvedPath,
    source,
    detected,
  });

  // Priority 1: Host/Webview workspace URIs
  const hostList = Array.isArray(hostWorkspaceUris) ? hostWorkspaceUris : [hostWorkspaceUris];
  for (const uri of hostList) {
    const valid = await validateDir(uri, effectiveEnvInfo);
    if (valid) return buildResult(valid, 'host-webview', true);
  }

  // Priority 2: Sidecar runtime env vars
  const envKeys = [
    'ANTIGRAVITY_WORKSPACE_URI',
    'ANTIGRAVITY_WORKSPACE_DIR',
    'ANTIGRAVITY_WORKSPACE_PATH',
    'ANTIGRAVITY_PROJECT_DIR',
    'VSCODE_WORKSPACE_FOLDER',
  ];
  for (const key of envKeys) {
    const raw = env?.[key];
    if (!raw) continue;
    const valid = await validateDir(raw, effectiveEnvInfo);
    if (valid) return buildResult(valid, 'env', true);
  }
  if (env?.ANTIGRAVITY_PROJECT_ID) {
    const fromRegistry = await resolveProjectFromRegistry(
      projectsRegistryDir,
      env.ANTIGRAVITY_PROJECT_ID,
      effectiveEnvInfo
    );
    if (fromRegistry) return buildResult(fromRegistry, 'env', true);
  }

  // Priority 3: Antigravity active conversation state
  const effectiveConvId = conversationId || env?.ANTIGRAVITY_CONVERSATION_ID || '';
  const wsCandidates = queryConversationWorkspaces({ geminiDir, conversationId: effectiveConvId });
  for (const rawField of wsCandidates) {
    const paths = parseWorkspaceUrisField(rawField, effectiveEnvInfo);
    for (const candidate of paths) {
      const valid = await validateDir(candidate, effectiveEnvInfo);
      if (valid) return buildResult(valid, 'active-conversation', true);
    }
  }

  // Priority 4: Non-self working directory
  if (cwd) {
    const validCwd = await validateDir(cwd, effectiveEnvInfo);
    if (validCwd && !(await isSelfOrSystemRoot(validCwd, appRoot))) {
      return buildResult(validCwd, 'cwd', true);
    }
  }

  // Priority 5: Fallback
  const fallbackRaw = defaultProjectDir || appRoot || APP_ROOT;
  const fallbackResolved = path.resolve(fallbackRaw);
  return buildResult(fallbackResolved, 'fallback', false);
}
