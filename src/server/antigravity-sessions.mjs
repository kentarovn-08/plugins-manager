import { existsSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { parseWorkspaceUriToPath } from './workspace-detect.mjs';
import { normalizeComparePath } from './environment.mjs';
import { ts } from './i18n-server.mjs';

let DatabaseSync = null;
try {
  ({ DatabaseSync } =
    process.getBuiltinModule?.('node:sqlite') ||
    (typeof import.meta?.url === 'string' && import.meta.url.startsWith('file:')
      ? createRequire(import.meta.url)('node:sqlite')
      : {}));
} catch {
  DatabaseSync = null;
}

const KNOWN_MODEL_ENUMS = new Map([
  [342, 'GPT-OSS 120B (Medium)'],
  [1016, 'Gemini 3.1 Pro (High)'],
  [1026, 'Claude Opus 4.6 (Thinking)'],
  [1035, 'Claude Sonnet 4.6 (Thinking)'],
  [1071, 'Gemini 3.6 Flash (High)'],
  [1132, 'Gemini 3.5 Flash (High)'],
  [1298, 'Gemini 3.7 Flash'],
  [1318, 'Gemini 3.8 Flash'],
  [1319, 'Gemini 3.8 Flash (Medium)'],
  [1320, 'Gemini 3.8 Flash'],
  [1401, 'Claude Opus 5.5 (Medium)'],
  [1402, 'Claude Opus 5.5 (High)'],
  [1417, 'Gemini 4 Argon (High)'],
  [1418, 'Gemini 4 Argon (Medium)'],
  [1419, 'Gemini 4 Argon (Low)'],
  [1427, 'Gemini 4 Carbon (High)'],
  [1437, 'Gemini 4 Carbon (Medium)'],
  [1525, 'Gemini 4 Hydrogen (High)'],
  [1526, 'Gemini 4 Hydrogen (Medium)'],
  [1528, 'Gemini 4 Hydrogen (XHigh)'],
  [1530, 'Gemini 4 Hydrogen (High)'],
  [1532, 'Gemini 4 Neon (High)'],
  [1533, 'Gemini 4 Neon (Medium)'],
  [1535, 'Gemini 4 Neon (XHigh)'],
  [1537, 'Orchestrator (Neon)'],
  [1668, 'Orchestrator (Argon)'],
  [1669, 'Gemini 4 Hydrogen (Orchestrator)'],
]);

/**
 * Minimal protobuf wire decoder for Antigravity SQLite session blobs.
 */
export function decodeProtoFields(bytes) {
  const data = Buffer.from(bytes || []);
  const result = new Map();
  let offset = 0;

  const varint = () => {
    let value = 0n;
    for (let shift = 0n; shift < 70n && offset < data.length; shift += 7n) {
      const byte = data[offset++];
      value |= BigInt(byte & 127) << shift;
      if (!(byte & 128)) return value;
    }
    throw new Error('Invalid protobuf varint');
  };

  while (offset < data.length) {
    const key = Number(varint());
    const number = key >>> 3;
    const wire = key & 7;
    if (!number) throw new Error('Invalid protobuf field');
    let value;
    if (wire === 0) {
      value = Number(BigInt.asIntN(64, varint()));
    } else if (wire === 1 || wire === 2 || wire === 5) {
      const length = wire === 2 ? Number(varint()) : wire === 1 ? 8 : 4;
      if (length < 0 || offset + length > data.length) throw new Error('Truncated protobuf');
      value = data.subarray(offset, offset + length);
      offset += length;
    } else {
      throw new Error('Unsupported protobuf wire type');
    }
    if (!result.has(number)) result.set(number, []);
    result.get(number).push(value);
  }
  return result;
}

export const protoFirst = (map, number, fallback = null) => map?.get(number)?.[0] ?? fallback;
export const protoNested = (map, number) => decodeProtoFields(protoFirst(map, number));
export const protoString = (map, number) => {
  const val = protoFirst(map, number, null);
  return val && typeof val !== 'number' ? Buffer.from(val).toString('utf8') : '';
};

/**
 * Parses Go/SQLite nanosecond timestamps like `2026-12-06 07:02:14.113216024+00:00` cleanly.
 */
export function parseAntigravityTimestamp(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return { ms: raw, iso: new Date(raw).toISOString() };
  }
  const str = typeof raw === 'string' ? raw.trim() : '';
  if (!str) return { ms: 0, iso: null };
  let normalized = str.replace(/^(\d{4}-\d{2}-\d{2})\s+/, '$1T');
  normalized = normalized.replace(/(\.\d{3})\d+/, '$1');
  const ms = Date.parse(normalized);
  if (!Number.isFinite(ms)) return { ms: 0, iso: null };
  return { ms, iso: new Date(ms).toISOString() };
}

/**
 * Parses `workspace_uris` from `conversation_summaries` into normalized local folder paths.
 */
export function parseWorkspaceUrisColumn(raw) {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return [];
  let list = [];
  if (text.startsWith('[')) {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) list = parsed;
    } catch {
      list = [text];
    }
  } else {
    list = [text];
  }
  return list
    .map((u) => parseWorkspaceUriToPath(String(u || '')))
    .filter(Boolean)
    .map((p) => path.resolve(p));
}

function estimateTextTokens(text = '') {
  if (!text) return 0;
  let cjk = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjk += 1;
    }
  }
  const other = text.length - cjk;
  return Math.ceil(cjk * 1.15 + other / 3.8);
}

function decodeCheckpointTokens(stepPayload) {
  if (!stepPayload || !stepPayload.length) return 0;
  try {
    const payload = decodeProtoFields(stepPayload);
    const cp = protoNested(payload, 30);
    if (!cp || !cp.size) return 0;
    const summary = protoString(cp, 5);
    let tokens = estimateTextTokens(summary);
    for (const reqBuf of cp.get(30) || []) {
      if (typeof reqBuf === 'number') continue;
      const reqText = protoString(decodeProtoFields(reqBuf), 1);
      tokens += estimateTextTokens(reqText);
    }
    const artifactCount = (cp.get(14) || []).length;
    tokens += Math.min(artifactCount, 200) * 35;
    return tokens > 0 ? Math.max(500, tokens) : 0;
  } catch {
    return 0;
  }
}

function classifyCheckpoint(stepPayload, { status = null, hasStatus = false, hasPayload = true } = {}) {
  if (!hasPayload) {
    return { isCompaction: !hasStatus || status === 3 || status === 5, summaryTokens: 0 };
  }
  if (stepPayload && stepPayload.length) {
    try {
      const payload = decodeProtoFields(stepPayload);
      const cp = protoNested(payload, 30);
      if (cp && cp.size) {
        if (protoString(cp, 5)) {
          return { isCompaction: true, summaryTokens: decodeCheckpointTokens(stepPayload) };
        }
        return { isCompaction: false, summaryTokens: 0 };
      }
      if (hasStatus && status === 5) {
        return { isCompaction: true, summaryTokens: 0 };
      }
      return { isCompaction: false, summaryTokens: 0 };
    } catch {
      return { isCompaction: false, summaryTokens: 0 };
    }
  }
  if (hasStatus && status === 5) {
    return { isCompaction: true, summaryTokens: 0 };
  }
  return { isCompaction: false, summaryTokens: 0 };
}

function decodeGeneration(bytes) {
  const generation = decodeProtoFields(bytes);
  const chat = protoNested(generation, 1);
  const plannerConfig = protoNested(generation, 3);
  const planExecute = protoNested(plannerConfig, 60);
  const usage = protoNested(chat, 4);
  const start = protoNested(chat, 9);
  const context = protoNested(start, 10);
  const breakdown = protoNested(context, 3);
  const modelEnum = protoFirst(chat, 3, 0) || null;
  const executionModelEnum = protoFirst(planExecute, 1, 0) || null;

  const stepIndices = (generation.get(2) || []).flatMap((value) => {
    if (typeof value === 'number') return [value];
    const indices = [];
    let index = 0;
    let shift = 0;
    for (const byte of value) {
      index |= (byte & 127) << shift;
      if (byte & 128) {
        shift += 7;
      } else {
        indices.push(index);
        index = 0;
        shift = 0;
      }
    }
    return indices;
  });

  const inputTokens = protoFirst(usage, 2, 0);
  const cacheReadTokens = protoFirst(usage, 5, 0);
  const providerInputTokens = usage.has(2) || usage.has(5) ? inputTokens + cacheReadTokens : null;

  const maxTokens = protoFirst(context, 4, 0);
  const categories =
    maxTokens > 0
      ? (breakdown.get(1) || []).map((buf, index) => {
          const group = decodeProtoFields(buf);
          return {
            key: `group-${index}`,
            label: protoString(group, 1),
            tokens: protoFirst(group, 4, 0),
          };
        })
      : [];

  return {
    stepIndices,
    modelName: protoString(chat, 21) || protoString(chat, 19) || KNOWN_MODEL_ENUMS.get(modelEnum) || '',
    modelEnum,
    executionModelEnum,
    role: executionModelEnum ? (modelEnum === executionModelEnum ? 'execution' : 'planner') : '',
    providerInputTokens,
    inputTokens,
    cacheReadTokens,
    outputTokens: protoFirst(usage, 3, 0),
    context: maxTokens > 0 ? { usedTokens: protoFirst(context, 1, 0), maxTokens, categories } : null,
  };
}

function decodeWorkspaceMetadataBlob(bytes) {
  if (!bytes || !bytes.length) return null;
  try {
    const root = decodeProtoFields(bytes);
    for (const buf of root.get(1) || []) {
      if (!buf || typeof buf === 'number' || !buf.length) continue;
      try {
        const w = decodeProtoFields(buf);
        const uri = protoString(w, 1) || protoString(w, 2);
        const parsed = parseWorkspaceUriToPath(uri);
        if (parsed) return path.resolve(parsed);
      } catch {
        // Ignore malformed workspace blob
      }
    }
  } catch {
    // Ignore malformed metadata blob
  }
  return null;
}

function shortModelGroupName(name) {
  const clean = String(name || '')
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .trim();
  if (!clean) return 'Unknown';
  const g4 = clean.match(/^gemini[\s-]+4[\s-]+([a-z0-9]+)/i);
  if (g4) return g4[1].charAt(0).toUpperCase() + g4[1].slice(1).toLowerCase();
  const gVer = clean.match(/^gemini[\s-]+(\d+(?:\.\d+)?)[\s-]+(pro|flash)/i);
  if (gVer) return `${gVer[1]} ${gVer[2].charAt(0).toUpperCase()}${gVer[2].slice(1).toLowerCase()}`;
  return clean.replace(/-(?:high|xhigh|medium|low|trial|n)$/i, '');
}

const hasProviderUsage = (g) => Number.isFinite(g?.providerInputTokens) && g.providerInputTokens > 0;
const hasLandedContext = (g) => hasProviderUsage(g) || Boolean(g?.context && g.stepIndices?.length);

function priorCapacityForModel(targetGen, generations) {
  if (!targetGen?.modelName || targetGen.context?.maxTokens > 0) return null;
  const capacities = new Set();
  for (const earlier of generations) {
    if (earlier === targetGen) break;
    if (
      earlier.modelName === targetGen.modelName &&
      earlier.role === targetGen.role &&
      earlier.modelEnum === targetGen.modelEnum &&
      earlier.context?.maxTokens > 0
    ) {
      capacities.add(earlier.context.maxTokens);
    }
  }
  return capacities.size === 1 ? capacities.values().next().value : null;
}

/**
 * Decodes an Antigravity conversation SQLite DB (`conversations/<id>.db`) read-only
 * into verified context usage %, token counts, and compaction count.
 */
export function decodeConversationDb(appDataDir, conversationId, { lang = 'en' } = {}) {
  if (!DatabaseSync || !appDataDir || !conversationId) {
    return {
      verified: false,
      unverifiedReason: ts(lang, 'server.chatHealth.sqliteUnavailable', {}, 'SQLite reader is unavailable in this Node runtime.'),
    };
  }
  const dbPath = path.join(appDataDir, 'conversations', `${conversationId}.db`);
  if (!existsSync(dbPath)) {
    return {
      verified: false,
      unverifiedReason: ts(lang, 'server.chatHealth.dbNotFound', {}, 'Conversation database file was not found locally.'),
    };
  }

  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1000;');

    const generations = [];
    try {
      for (const row of db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx').all()) {
        try {
          generations.push({ index: row.idx, ...decodeGeneration(row.data) });
        } catch {
          // Skip incomplete generation row
        }
      }
    } catch {
      return {
        verified: false,
        unverifiedReason: ts(lang, 'server.chatHealth.dbSchemaError', {}, 'Session database schema could not be read.'),
      };
    }

    const checkpointSteps = [];
    let latestCheckpoint = null;
    try {
      const cols = db
        .prepare('PRAGMA table_info(steps)')
        .all()
        .map((c) => c.name);
      const hasStepType = cols.includes('step_type');
      const hasStatus = cols.includes('status');
      const hasPayload = cols.includes('step_payload');
      if (hasStepType) {
        const rows = db
          .prepare(
            `SELECT idx${hasStatus ? ', status' : ''}${hasPayload ? ', step_payload' : ''} FROM steps WHERE step_type = 23 ORDER BY idx`
          )
          .all();
        for (const row of rows) {
          const { isCompaction, summaryTokens } = classifyCheckpoint(row.step_payload ?? null, {
            status: hasStatus ? row.status : null,
            hasStatus,
            hasPayload,
          });
          if (isCompaction) {
            checkpointSteps.push(row.idx);
            if (!hasStatus || row.status === 3) {
              latestCheckpoint = { stepIndex: row.idx, summaryTokens };
            }
          }
        }
      }
    } catch {
      // Ignore missing steps table
    }

    let workspacePath = null;
    try {
      const metaRow = db.prepare("SELECT data FROM trajectory_metadata_blob WHERE id = 'main'").get();
      if (metaRow?.data) {
        workspacePath = decodeWorkspaceMetadataBlob(metaRow.data);
      }
    } catch {
      // Optional metadata blob
    }

    const landed = generations.filter(hasLandedContext);
    const ctxGens = landed.length > 0 ? landed : generations.filter((g) => g?.context);
    const lastGen = ctxGens.at(-1) || null;
    if (!lastGen) {
      return {
        verified: false,
        workspacePath,
        unverifiedReason: ts(
          lang,
          'server.chatHealth.noTelemetryYet',
          {},
          'No completed model generations with token telemetry were found in this chat yet.'
        ),
      };
    }

    const priorCap = priorCapacityForModel(lastGen, generations);
    const reportedMaxTokens = lastGen.context?.maxTokens > 0 ? lastGen.context.maxTokens : priorCap;
    const hasActual = hasProviderUsage(lastGen);
    const baseUsedTokens = hasActual ? lastGen.providerInputTokens : lastGen.context?.usedTokens ?? 0;

    let usedTokens = baseUsedTokens;
    const genMaxStep =
      Array.isArray(lastGen.stepIndices) && lastGen.stepIndices.length > 0
        ? Math.max(...lastGen.stepIndices)
        : -1;
    const isPostCompact = Boolean(
      latestCheckpoint &&
        Number.isFinite(latestCheckpoint.stepIndex) &&
        latestCheckpoint.stepIndex > genMaxStep &&
        genMaxStep >= 0 &&
        baseUsedTokens > 0
    );

    if (isPostCompact) {
      const rawGroups = (lastGen.context?.categories || []).filter(
        (g) => Number.isFinite(g.tokens) && g.tokens > 0
      );
      const summaryEst =
        Number(latestCheckpoint.summaryTokens) > 0
          ? Number(latestCheckpoint.summaryTokens)
          : Math.min(Math.round(baseUsedTokens * 0.12), 12000);
      const nonMessages = rawGroups.filter((g) => !/^(?:chat\s+)?messages$/i.test(String(g.label || '')));
      const fixedTokens = nonMessages.length
        ? nonMessages.reduce((sum, g) => sum + Math.max(0, g.tokens), 0)
        : Math.min(Math.round(baseUsedTokens * 0.12), 18000);
      const estTotal = fixedTokens + summaryEst;
      if (estTotal < baseUsedTokens) {
        usedTokens = estTotal;
      }
    }

    const maxTokens =
      reportedMaxTokens != null && reportedMaxTokens > 0 && usedTokens > 0 && usedTokens <= reportedMaxTokens
        ? reportedMaxTokens
        : null;

    if (maxTokens === null || !(usedTokens > 0)) {
      return {
        verified: false,
        workspacePath,
        unverifiedReason: ts(
          lang,
          'server.chatHealth.capacityUnverified',
          {},
          'Context window capacity or token usage could not be verified from this session database.'
        ),
      };
    }

    // Detect compactions per model/role across landed generations + checkpoint steps
    const knownExecEnum = generations.find((g) => g.executionModelEnum)?.executionModelEnum || null;
    const hasOrchestrator =
      Boolean(knownExecEnum) ||
      generations.some((g) => g.role === 'execution' || g.role === 'planner' || /orchestrator/i.test(g.modelName));

    const byKey = new Map();
    for (const g of ctxGens) {
      if (!g.modelName) continue;
      const used = hasProviderUsage(g) ? g.providerInputTokens : g.context?.usedTokens ?? 0;
      if (!(used > 0)) continue;
      const inferredRole =
        g.role || (knownExecEnum && g.modelEnum ? (g.modelEnum === knownExecEnum ? 'execution' : 'planner') : '');
      const role = hasOrchestrator ? inferredRole || 'planner' : '';
      const key = `${role}:${shortModelGroupName(g.modelName).toLowerCase()}`;
      const prev = byKey.get(key);
      let compactions = prev?.compactions || 0;
      if (
        hasLandedContext(g) &&
        prev &&
        prev.usedTokens > 0 &&
        used < prev.usedTokens * 0.72 &&
        prev.usedTokens - used > 30_000
      ) {
        compactions += 1;
      }
      byKey.set(key, { usedTokens: used, compactions });
    }

    let detectedCompactions = 0;
    for (const entry of byKey.values()) {
      detectedCompactions += entry.compactions;
    }
    const compactions = Math.max(checkpointSteps.length, detectedCompactions);

    let totalInput = 0;
    let totalCache = 0;
    for (const g of landed) {
      totalInput += Math.max(0, Number(g.inputTokens) || 0);
      totalCache += Math.max(0, Number(g.cacheReadTokens) || 0);
    }
    const totalIn = totalInput + totalCache;
    const cacheHitRate = totalIn > 0 ? Math.round((totalCache / totalIn) * 100) : null;

    const contextPercentExact = Number(((usedTokens / maxTokens) * 100).toFixed(1));
    const contextPercent = Math.min(100, Math.max(0, Math.round(contextPercentExact)));

    return {
      verified: true,
      model: lastGen.modelName || null,
      tokensUsed: usedTokens,
      contextWindow: maxTokens,
      contextPercent,
      contextPercentExact,
      compactions,
      cacheHitRate,
      workspacePath,
    };
  } catch {
    return {
      verified: false,
      unverifiedReason: ts(lang, 'server.chatHealth.dbReadError', {}, 'Could not read local Antigravity conversation database.'),
    };
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close error
    }
  }
}

function resolveSamePathSet(targetPath) {
  const set = new Set();
  if (!targetPath) return set;
  const resolved = path.resolve(targetPath);
  const norm = normalizeComparePath(resolved);
  if (norm) set.add(norm);
  try {
    const realNorm = normalizeComparePath(realpathSync(resolved));
    if (realNorm) set.add(realNorm);
  } catch {
    // Ignore missing path on disk
  }
  return set;
}

/**
 * Lists recent main Antigravity chat sessions from `conversation_summaries.db`,
 * excluding background subagent runs and optionally filtering strictly to `projectDir`.
 */
export function listMainSessions({ geminiDir = '', projectDir = '', limit = 10 } = {}) {
  const result = { dbAvailable: false, sessions: [] };
  if (!DatabaseSync || !geminiDir) return result;
  const appDataDir = path.join(geminiDir, 'antigravity');
  const dbPath = path.join(appDataDir, 'conversation_summaries.db');
  if (!existsSync(dbPath)) return result;

  const targetPaths = projectDir ? resolveSamePathSet(projectDir) : null;
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1000;');
    result.dbAvailable = true;

    const subagentCounts = new Map();
    try {
      const counts = db
        .prepare(
          `SELECT parent_conversation_id AS parent_id, COUNT(*) AS cnt
           FROM conversation_summaries
           WHERE parent_conversation_id IS NOT NULL AND parent_conversation_id != ''
           GROUP BY parent_conversation_id`
        )
        .all();
      for (const row of counts) {
        if (row.parent_id) subagentCounts.set(row.parent_id, Number(row.cnt) || 0);
      }
    } catch {
      // Ignore count failure
    }

    const rows = db
      .prepare(
        `SELECT conversation_id, title, step_count, last_modified_time, workspace_uris,
                status, agent_name, parent_conversation_id, nesting_depth
         FROM conversation_summaries
         WHERE nesting_depth = 0
           AND (parent_conversation_id IS NULL OR parent_conversation_id = '')
           AND (agent_name IS NULL OR agent_name = '')`
      )
      .all();

    const mapped = [];
    for (const row of rows) {
      const id = String(row.conversation_id || '').trim();
      if (!id) continue;
      const wsPaths = parseWorkspaceUrisColumn(row.workspace_uris);
      if (targetPaths) {
        const matchesProject = wsPaths.some((p) => {
          const norm = normalizeComparePath(p);
          if (norm && targetPaths.has(norm)) return true;
          try {
            const realNorm = normalizeComparePath(realpathSync(p));
            return Boolean(realNorm && targetPaths.has(realNorm));
          } catch {
            return false;
          }
        });
        if (!matchesProject) continue;
      }

      const ts = parseAntigravityTimestamp(row.last_modified_time);
      const primaryPath = wsPaths[0] || (projectDir ? path.resolve(projectDir) : null);
      const cleanTitle = String(row.title || '').trim() || `Chat ${id.slice(0, 8)}`;

      mapped.push({
        id,
        shortId: id.slice(0, 8),
        title: cleanTitle,
        projectPath: primaryPath,
        projectName: primaryPath ? path.basename(primaryPath) || primaryPath : 'Unbound Workspace',
        updatedAtIso: ts.iso,
        updatedAtMs: ts.ms,
        status: String(row.status || ''),
        isRunning: row.status === 'CASCADE_RUN_STATUS_RUNNING',
        stepCount: Number(row.step_count) || 0,
        subagentCount: subagentCounts.get(id) || 0,
      });
    }

    mapped.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
    result.sessions = mapped.slice(0, Math.max(1, Number(limit) || 10));
    return result;
  } catch {
    return result;
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close error
    }
  }
}
