import fs from 'node:fs/promises';
import path from 'node:path';
import { createBackup } from './backups.mjs';
import { normalizeComparePath } from './environment.mjs';

const VALID_SERVER_ID_RE = /^[a-zA-Z0-9_-]+$/;
const RESERVED_SERVER_IDS = new Set(['__proto__', 'constructor', 'prototype']);
const configLocks = new Map();

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasNonEmptyField(value) {
  return value !== undefined && value !== null && String(value).trim() !== '';
}

function withConfigLock(configPath, fn) {
  const key = normalizeComparePath(configPath);
  const prev = configLocks.get(key) || Promise.resolve();
  const next = prev.then(fn, fn);
  const settled = next
    .catch(() => {})
    .finally(() => {
      if (configLocks.get(key) === settled) configLocks.delete(key);
    });
  configLocks.set(key, settled);
  return next;
}

export async function readJsonSafe(filePath, fallback = null) {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    if (!raw.trim()) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

async function writeJsonAtomic(filePath, data) {
  const resolved = path.resolve(filePath);
  await fs.mkdir(path.dirname(resolved), { recursive: true });
  const tmpPath = `${resolved}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  try {
    await fs.writeFile(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    await fs.rename(tmpPath, resolved);
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}

export async function listEntriesByKind(dirPath, kind) {
  try {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    const out = [];
    for (const entry of entries) {
      if (kind === 'dir' ? entry.isDirectory() : entry.isFile()) {
        out.push(entry.name);
      } else if (entry.isSymbolicLink()) {
        try {
          const stat = await fs.stat(path.join(dirPath, entry.name));
          if (kind === 'dir' ? stat.isDirectory() : stat.isFile()) out.push(entry.name);
        } catch {
          // Ignore broken symlinks cleanly
        }
      }
    }
    return out;
  } catch {
    return [];
  }
}

export async function listSubdirs(dirPath) {
  return listEntriesByKind(dirPath, 'dir');
}

export async function listFilesSafe(dirPath) {
  return listEntriesByKind(dirPath, 'file');
}

function extractDeclaredToolNames(toolsField) {
  if (Array.isArray(toolsField)) {
    return toolsField
      .map((item) => (typeof item === 'string' ? item : isPlainObject(item) ? item.name : ''))
      .map((name) => String(name || '').trim())
      .filter(Boolean);
  }
  if (isPlainObject(toolsField)) {
    return Object.keys(toolsField).map((k) => k.trim()).filter(Boolean);
  }
  return [];
}

/**
 * Scans a single mcp_config.json (Global, Project, or Plugin) and merges cached
 * Antigravity tool schemas, declared tools, and disabledTools cleanly.
 */
export async function scanMcpConfig(
  mcpConfigPath,
  { scope = 'global', pluginId = null, pluginName = null, antigravityMcpDir = '' } = {}
) {
  const cfg = await readJsonSafe(mcpConfigPath, null);
  const servers = cfg?.mcpServers;
  if (!isPlainObject(servers)) return [];

  const cacheFolders = antigravityMcpDir ? await listEntriesByKind(antigravityMcpDir, 'dir') : [];
  const serverEntries = Object.entries(servers);
  const singleServer = serverEntries.length === 1;
  const resolvedConfigPath = path.resolve(mcpConfigPath);
  const results = [];

  for (const [serverId, rawDef] of serverEntries) {
    const def = isPlainObject(rawDef) ? rawDef : {};
    const disabled = def.disabled === true;

    let matchingDir = cacheFolders.find(
      (dir) =>
        (pluginId && (dir === `${pluginId}_${serverId}` || dir === `${pluginId}-${serverId}`)) ||
        dir === serverId
    );
    if (!matchingDir && singleServer && pluginId) {
      matchingDir = cacheFolders.find((dir) => dir.startsWith(`${pluginId}_`));
    }

    const cachedTools = new Map();
    let cachedTotalBytes = 0;
    let nonJsonCacheBytes = 0;

    if (matchingDir) {
      const serverCacheDir = path.join(antigravityMcpDir, matchingDir);
      const files = await listEntriesByKind(serverCacheDir, 'file');
      for (const fileName of files.sort()) {
        const fullPath = path.join(serverCacheDir, fileName);
        try {
          const stat = await fs.stat(fullPath);
          cachedTotalBytes += stat.size;
          if (fileName.endsWith('.json')) {
            const parsedTool = await readJsonSafe(fullPath, null);
            const toolName = String(parsedTool?.name || fileName.slice(0, -5)).trim();
            if (toolName) cachedTools.set(toolName, stat.size);
          } else {
            nonJsonCacheBytes += stat.size;
          }
        } catch {
          // Ignore unreadable cache file
        }
      }
    }

    const disabledTools = Array.from(
      new Set(
        (Array.isArray(def.disabledTools) ? def.disabledTools : [])
          .filter((t) => typeof t === 'string' && t.trim())
          .map((t) => t.trim())
      )
    );
    const disabledSet = new Set(disabledTools);
    const declaredNames = extractDeclaredToolNames(def.tools);

    const mergedNames = Array.from(
      new Set([...cachedTools.keys(), ...declaredNames, ...disabledTools])
    );
    const totalToolCount = mergedNames.length;
    const hasCachedTools = cachedTools.size > 0;

    let schemaBytes;
    if (hasCachedTools) {
      schemaBytes = cachedTotalBytes;
    } else {
      const basisCount = totalToolCount || 1;
      schemaBytes = Buffer.byteLength(JSON.stringify(def), 'utf8') + basisCount * 1600;
    }

    const fallbackPerToolBytes = totalToolCount > 0 ? Math.round(schemaBytes / totalToolCount) : 0;
    const tools = mergedNames.map((name) => ({
      name,
      sizeBytes: hasCachedTools ? (cachedTools.get(name) ?? 0) : fallbackPerToolBytes,
      disabled: disabledSet.has(name),
    }));

    const enabledTools = tools.filter((t) => !t.disabled);
    const toolCount = disabled ? 0 : totalToolCount > 0 ? enabledTools.length : 1;

    let activeSchemaBytes;
    if (disabled || (totalToolCount > 0 && toolCount === 0)) {
      activeSchemaBytes = 0;
    } else if (hasCachedTools) {
      const activeCachedBytes = enabledTools.reduce((sum, t) => sum + (cachedTools.get(t.name) ?? 0), 0);
      activeSchemaBytes = activeCachedBytes + nonJsonCacheBytes;
    } else if (totalToolCount > 0) {
      activeSchemaBytes = Math.round(schemaBytes * (toolCount / totalToolCount));
    } else {
      activeSchemaBytes = schemaBytes;
    }

    const rawServerUrl = typeof def.serverUrl === 'string' ? def.serverUrl.trim() : '';
    const rawUrl = typeof def.url === 'string' ? def.url.trim() : '';
    const rawHttpUrl = typeof def.httpUrl === 'string' ? def.httpUrl.trim() : '';
    const remoteUrl = rawServerUrl || rawUrl || rawHttpUrl;
    const command = typeof def.command === 'string' ? def.command.trim() : '';
    const transport = remoteUrl ? 'http' : command ? 'stdio' : 'unknown';
    const targetLabel =
      transport === 'http'
        ? remoteUrl
        : transport === 'stdio'
          ? [command, ...(Array.isArray(def.args) ? def.args.map(String) : [])].filter(Boolean).join(' ')
          : '';

    const legacyReasons = [];
    if (Object.hasOwn(def, 'httpUrl')) {
      legacyReasons.push('Uses legacy "httpUrl" — rename it to "serverUrl" for Streamable HTTP.');
    }
    const defType = String(def.type || '').trim().toLowerCase();
    const defTransport = String(def.transport || '').trim().toLowerCase();
    if (defType === 'sse' || defTransport === 'sse') {
      legacyReasons.push('Uses deprecated SSE transport ("sse") — switch to Streamable HTTP with "serverUrl".');
    } else if (remoteUrl) {
      try {
        if (new URL(remoteUrl).pathname.toLowerCase().endsWith('/sse')) {
          legacyReasons.push('URL ends with "/sse" — make sure the server supports Streamable HTTP.');
        }
      } catch {
        // Ignore malformed URL on passive scan
      }
    }
    const legacyWarning = legacyReasons.length > 0 ? legacyReasons.join(' ') : null;

    results.push({
      id: serverId,
      scope,
      readOnly: scope === 'plugin',
      pluginId: pluginId || null,
      pluginName: pluginName || null,
      configPath: resolvedConfigPath,
      disabled,
      transport,
      targetLabel,
      legacyWarning,
      tools,
      disabledTools,
      totalToolCount,
      toolCount,
      schemaBytes,
      activeSchemaBytes,
    });
  }

  return results;
}

async function readEditableMcpConfig(configPath, { createIfMissing = false } = {}) {
  let raw;
  try {
    raw = await fs.readFile(configPath, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT' && createIfMissing) {
      return { mcpServers: {} };
    }
    if (err?.code === 'ENOENT') {
      throw new Error('No mcp_config.json file was found at that location yet.');
    }
    throw new Error('Could not read the mcp_config.json file.');
  }

  if (!raw.trim()) {
    if (createIfMissing) return { mcpServers: {} };
    throw new Error('That mcp_config.json file is empty, so there is nothing to update yet.');
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(
      'Your existing mcp_config.json file has a formatting error, so we paused before changing it to keep your setup safe.'
    );
  }

  if (!isPlainObject(parsed)) {
    throw new Error('Your mcp_config.json file must contain a top-level JSON object.');
  }
  if (parsed.mcpServers === undefined) {
    if (createIfMissing) return { ...parsed, mcpServers: {} };
    throw new Error('No MCP servers were found in that mcp_config.json file.');
  }
  if (!isPlainObject(parsed.mcpServers)) {
    throw new Error('The "mcpServers" section in mcp_config.json must be a JSON object.');
  }
  return parsed;
}

function getExistingServerEntry(cfg, serverId) {
  const cleanId = String(serverId || '').trim();
  if (!cleanId) {
    throw new Error('Please choose which MCP server to update.');
  }
  if (!Object.hasOwn(cfg.mcpServers, cleanId) || !isPlainObject(cfg.mcpServers[cleanId])) {
    throw new Error(`Could not find the MCP server "${cleanId}" in that configuration file.`);
  }
  return { cleanId, entry: cfg.mcpServers[cleanId] };
}

/**
 * Toggles `disabled: true/false` for an MCP server in Global or Project `mcp_config.json`.
 */
export async function toggleMcpServer({ configPath, backupDir, serverId, disabled }) {
  return withConfigLock(configPath, async () => {
    const cfg = await readEditableMcpConfig(configPath);
    const { cleanId, entry } = getExistingServerEntry(cfg, serverId);
    const nextDisabled = Boolean(disabled);
    const backupPath = await createBackup(configPath, backupDir);

    cfg.mcpServers[cleanId] = { ...entry, disabled: nextDisabled };
    await writeJsonAtomic(configPath, cfg);
    return { serverId: cleanId, disabled: nextDisabled, backupPath };
  });
}

/**
 * Adds or removes an individual tool name in `mcpServers[serverId].disabledTools`.
 */
export async function toggleMcpTool({ configPath, backupDir, serverId, toolName, disabled }) {
  const cleanTool = String(toolName || '').trim();
  if (!cleanTool) {
    throw new Error('Please choose which tool to turn on or off.');
  }

  return withConfigLock(configPath, async () => {
    const cfg = await readEditableMcpConfig(configPath);
    const { cleanId, entry } = getExistingServerEntry(cfg, serverId);
    const nextDisabled = Boolean(disabled);
    const backupPath = await createBackup(configPath, backupDir);

    const current = Array.isArray(entry.disabledTools)
      ? entry.disabledTools.filter((t) => typeof t === 'string' && t.trim()).map((t) => t.trim())
      : [];
    const set = new Set(current);
    if (nextDisabled) set.add(cleanTool);
    else set.delete(cleanTool);

    const disabledTools = Array.from(set);
    const nextEntry = { ...entry };
    if (disabledTools.length === 0) delete nextEntry.disabledTools;
    else nextEntry.disabledTools = disabledTools;

    cfg.mcpServers[cleanId] = nextEntry;
    await writeJsonAtomic(configPath, cfg);
    return { serverId: cleanId, toolName: cleanTool, disabled: nextDisabled, disabledTools, backupPath };
  });
}

function splitArgsString(rawArgs) {
  const out = [];
  let current = '';
  let quote = null;
  let hasToken = false;

  for (const ch of String(rawArgs || '')) {
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      hasToken = true;
    } else if (/\s/.test(ch)) {
      if (hasToken) {
        out.push(current);
        current = '';
        hasToken = false;
      }
    } else {
      current += ch;
      hasToken = true;
    }
  }
  if (hasToken) out.push(current);
  return out;
}

function parseRawMcpSnippet(rawJson, fallbackServerId) {
  if (typeof rawJson !== 'string') {
    throw new Error('Please paste your MCP server JSON snippet as text.');
  }
  const trimmed = rawJson.trim();
  if (!trimmed) {
    throw new Error('Please paste a JSON server snippet before saving.');
  }
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error('That JSON snippet has a syntax error (like a missing quote or comma). Please check it and try again.');
  }
  if (!isPlainObject(parsed)) {
    throw new Error('Your JSON snippet must be a JSON object describing one MCP server.');
  }

  const looksLikeBareDef =
    Object.hasOwn(parsed, 'command') ||
    Object.hasOwn(parsed, 'serverUrl') ||
    Object.hasOwn(parsed, 'url') ||
    Object.hasOwn(parsed, 'httpUrl') ||
    Object.hasOwn(parsed, 'type') ||
    Object.hasOwn(parsed, 'transport');

  if (Object.hasOwn(parsed, 'mcpServers')) {
    if (!isPlainObject(parsed.mcpServers)) {
      throw new Error('The "mcpServers" value in your JSON snippet must be an object.');
    }
    const entries = Object.entries(parsed.mcpServers);
    if (entries.length !== 1) {
      throw new Error(
        entries.length === 0
          ? 'Please include a server name and settings inside "mcpServers".'
          : 'Please add one MCP server at a time in the JSON snippet.'
      );
    }
    return { serverId: entries[0][0], def: entries[0][1] };
  }

  if (looksLikeBareDef) {
    if (!String(fallbackServerId || '').trim()) {
      throw new Error(
        'Please enter a server ID or wrap your JSON snippet with the server name (for example: { "my-server": { ... } }).'
      );
    }
    return { serverId: fallbackServerId, def: parsed };
  }

  const entries = Object.entries(parsed);
  if (entries.length !== 1) {
    throw new Error(
      entries.length === 0
        ? 'Please include a server name and settings inside your JSON snippet.'
        : 'Please add one MCP server at a time in the JSON snippet.'
    );
  }
  return { serverId: entries[0][0], def: entries[0][1] };
}

function buildStructuredDefinition(input) {
  const base = {};

  if (hasNonEmptyField(input.httpUrl)) {
    base.httpUrl = input.httpUrl;
  }
  if (hasNonEmptyField(input.type)) {
    base.type = typeof input.type === 'string' ? input.type.trim() : input.type;
  }

  const transport =
    typeof input.transport === 'string' ? input.transport.trim().toLowerCase() : input.transport;
  if (hasNonEmptyField(transport) && !['http', 'stdio'].includes(transport)) {
    base.transport = input.transport;
  }

  if (hasNonEmptyField(input.serverUrl)) base.serverUrl = input.serverUrl;
  else if (hasNonEmptyField(input.url)) base.url = input.url;
  else if (transport === 'http' && !Object.hasOwn(base, 'httpUrl')) base.serverUrl = '';

  if (hasNonEmptyField(input.command)) base.command = input.command;
  else if (transport === 'stdio') base.command = '';

  const isPureHttpInput =
    (transport === 'http' || hasNonEmptyField(input.serverUrl) || hasNonEmptyField(input.url)) &&
    !hasNonEmptyField(input.command);

  if (!isPureHttpInput && input.args !== undefined && input.args !== null) {
    if (Array.isArray(input.args)) {
      if (input.args.some((a) => typeof a !== 'string')) {
        base.args = input.args;
      } else {
        const cleaned = input.args.filter((a) => a.trim().length > 0);
        if (cleaned.length > 0) base.args = cleaned;
      }
    } else if (typeof input.args === 'string') {
      const split = splitArgsString(input.args);
      if (split.length > 0) base.args = split;
    } else {
      base.args = input.args;
    }
  }
  if (!isPureHttpInput && input.env !== undefined && input.env !== null && input.env !== '') {
    if (!isPlainObject(input.env) || Object.keys(input.env).some((k) => String(k).trim() !== '')) {
      base.env = input.env;
    }
  }
  return base;
}

function validateAndNormalizeServer({ serverId, def, explicitTransport = '' }) {
  const cleanId = String(serverId || '').trim();
  if (!cleanId) {
    throw new Error('Please enter a short server ID (for example: "context7" or "filesystem").');
  }
  if (!VALID_SERVER_ID_RE.test(cleanId) || RESERVED_SERVER_IDS.has(cleanId)) {
    throw new Error(`The server ID "${cleanId}" can only contain letters, numbers, hyphens (-), and underscores (_).`);
  }
  if (!isPlainObject(def)) {
    throw new Error(`The settings for "${cleanId}" must be a JSON object.`);
  }

  if (Object.hasOwn(def, 'httpUrl')) {
    throw new Error(
      'Antigravity uses "serverUrl" instead of "httpUrl" for remote MCP servers. Please rename "httpUrl" to "serverUrl".'
    );
  }

  const declaredType = String(def.type || '').trim().toLowerCase();
  const declaredTransport = String(def.transport || '').trim().toLowerCase();
  if (declaredType === 'sse' || declaredTransport === 'sse') {
    throw new Error(
      'Legacy SSE transport ("sse") is deprecated in Antigravity. Please switch to Streamable HTTP using "serverUrl" (without type: "sse").'
    );
  }

  const hasRemoteKey = Object.hasOwn(def, 'serverUrl') || Object.hasOwn(def, 'url');
  const hasRemoteValue = hasNonEmptyField(def.serverUrl) || hasNonEmptyField(def.url);
  const hasCommandKey = Object.hasOwn(def, 'command');
  const hasCommandValue = hasNonEmptyField(def.command);

  if (hasRemoteValue && hasCommandValue) {
    throw new Error('Please choose either a Remote HTTP URL (serverUrl) or a Local Command (command), not both.');
  }

  const targetTransport = explicitTransport || declaredTransport;
  if (targetTransport === 'http' && hasCommandValue && !hasRemoteValue) {
    throw new Error('You picked Remote Streamable HTTP, so please enter a Server URL instead of a local command.');
  }
  if (targetTransport === 'stdio' && hasRemoteValue && !hasCommandValue) {
    throw new Error('You picked Local Command (Stdio), so please enter a local command instead of a Server URL.');
  }

  const isRemote = hasRemoteValue || (hasRemoteKey && !hasCommandKey);
  const isStdio = !isRemote && (hasCommandValue || hasCommandKey);
  if (!isRemote && !isStdio) {
    throw new Error('Please provide either a Remote HTTP URL (serverUrl) or a Local Command (command).');
  }

  const warnings = [];
  const normalized = {};
  for (const [key, val] of Object.entries(def)) {
    if (val !== null && val !== undefined) normalized[key] = val;
  }
  if (typeof normalized.type === 'string' && !normalized.type.trim()) {
    delete normalized.type;
  }

  if (isRemote) {
    const rawUrl = [def.serverUrl, def.url].find((v) => typeof v === 'string' && v.trim())?.trim() || '';
    let parsedUrl;
    try {
      parsedUrl = new URL(rawUrl);
    } catch {
      throw new Error('Please enter a valid web address starting with http:// or https:// for serverUrl.');
    }
    if (!['http:', 'https:'].includes(parsedUrl.protocol) || !parsedUrl.hostname) {
      throw new Error('Please enter a valid web address starting with http:// or https:// for serverUrl.');
    }
    normalized.serverUrl = rawUrl;
    delete normalized.url;
    delete normalized.command;
    delete normalized.args;
    delete normalized.env;

    if (parsedUrl.pathname.toLowerCase().endsWith('/sse')) {
      warnings.push(
        'This URL ends with "/sse". Make sure the server supports Antigravity\'s Streamable HTTP transport, because legacy SSE-only endpoints will not connect.'
      );
    }
    return { serverId: cleanId, def: normalized, warnings };
  }

  const command = typeof def.command === 'string' ? def.command.trim() : '';
  if (!command) {
    throw new Error('Please enter a command to run this local MCP server (for example: "npx" or "node").');
  }
  normalized.command = command;
  delete normalized.serverUrl;
  delete normalized.url;

  if (normalized.args !== undefined) {
    if (!Array.isArray(normalized.args) || normalized.args.some((a) => typeof a !== 'string')) {
      throw new Error('Server arguments ("args") must be a list of text items (for example: ["-y", "server-name"]).');
    }
  }
  if (normalized.env !== undefined) {
    if (!isPlainObject(normalized.env)) {
      throw new Error('Environment variables ("env") must be a JSON object of key-value pairs.');
    }
    const cleanEnv = {};
    for (const [k, v] of Object.entries(normalized.env)) {
      const cleanKey = String(k).trim();
      if (cleanKey) cleanEnv[cleanKey] = String(v ?? '');
    }
    if (Object.keys(cleanEnv).length > 0) normalized.env = cleanEnv;
    else delete normalized.env;
  }

  return { serverId: cleanId, def: normalized, warnings };
}

/**
 * Validates and adds a new Remote Streamable HTTP, Local Stdio, or rawJson MCP server
 * into Global or Project `mcp_config.json`, creating a `.bak` backup if the file already exists.
 */
export async function addMcpServer({ configPath, backupDir, ...input }) {
  const hasAnyStructuredField =
    hasNonEmptyField(input.serverUrl) ||
    hasNonEmptyField(input.url) ||
    hasNonEmptyField(input.httpUrl) ||
    hasNonEmptyField(input.command) ||
    hasNonEmptyField(input.transport) ||
    hasNonEmptyField(input.type);
  const useRawJson =
    input.rawJson !== undefined &&
    input.rawJson !== null &&
    (typeof input.rawJson !== 'string' || input.rawJson.trim() !== '' || !hasAnyStructuredField);

  const { serverId: rawId, def: rawDef } = useRawJson
    ? parseRawMcpSnippet(input.rawJson, input.serverId)
    : { serverId: input.serverId, def: buildStructuredDefinition(input) };

  const explicitTransport =
    !useRawJson && typeof input.transport === 'string' ? input.transport.trim().toLowerCase() : '';
  const { serverId, def, warnings } = validateAndNormalizeServer({
    serverId: rawId,
    def: rawDef,
    explicitTransport,
  });

  return withConfigLock(configPath, async () => {
    const cfg = await readEditableMcpConfig(configPath, { createIfMissing: true });
    if (Object.hasOwn(cfg.mcpServers, serverId)) {
      throw new Error(`An MCP server named "${serverId}" already exists in this config. Please choose a different ID.`);
    }

    const backupPath = await createBackup(configPath, backupDir);
    cfg.mcpServers[serverId] = def;
    await writeJsonAtomic(configPath, cfg);
    return { serverId, server: def, backupPath, warnings };
  });
}
