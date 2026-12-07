import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { decodeConversationDb, listMainSessions } from './antigravity-sessions.mjs';
import { pathsEqual } from './environment.mjs';
import { ts } from './i18n-server.mjs';

export const CHAT_HANDOFF_PROMPT =
  'Before I open a clean new chat, please summarize our current checkpoint into progress.md (or our active plan file): list completed steps, key decisions made so far, modified file paths, tests/checks already verified, and the exact next task to start in the new chat. Keep it concise so I can continue with a clean context.';

const COMPANION_SPECS = [
  {
    id: 'agy-powertools',
    name: 'agy-powertools',
    description: 'Session transcript & branching tools',
  },
  {
    id: 'antigravity-usage-monitor',
    name: 'antigravity-usage-monitor',
    description: 'Local context & quota monitor',
  },
];

async function pathExistsSafe(targetPath) {
  if (!targetPath) return false;
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

function clampNumber(val, min, max, fallback = 0) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/**
 * Evaluates a chat's context percentage, compaction count, and subagent count into a calm Traffic-Light verdict.
 */
export function evaluateChatCheckIn({ contextPercent = 0, compactions = 0, subagentCount = 0, lang = 'en' } = {}) {
  const ctx = Math.round(clampNumber(contextPercent, 0, 100, 0));
  const comp = Math.round(clampNumber(compactions, 0, 20, 0));
  const subs = Math.round(clampNumber(subagentCount, 0, 200, 0));

  let status = 'green';
  let tone = 'ok';
  let label = ts(lang, 'server.chatHealth.greenLabel', {}, 'Green — Healthy & Focused');
  let summary =
    comp === 1
      ? ts(lang, 'server.chatHealth.greenSummaryOne', { ctx }, `Your chat has plenty of desk space (~${ctx}% context used, 1 compaction). Keep working normally.`)
      : ts(lang, 'server.chatHealth.greenSummaryMany', { ctx, comp }, `Your chat has plenty of desk space (~${ctx}% context used, ${comp} compactions). Keep working normally.`);
  let actions = [
    ts(lang, 'server.chatHealth.greenAction1', {}, 'Continue your current milestone in this chat.'),
    ts(lang, 'server.chatHealth.greenAction2', {}, 'Save a quick Git commit after completing each logical step.'),
  ];

  if (ctx >= 55 || comp >= 2) {
    status = 'red';
    tone = 'danger';
    label = ts(lang, 'server.chatHealth.redLabel', {}, 'Red — Start a Fresh Chat');
    summary =
      comp >= 2
        ? ts(lang, 'server.chatHealth.redSummaryCompacted', { comp, ctx }, `This chat has compacted ${comp}x (~${ctx}% context). Older details may be blurry—rotate to a fresh chat now.`)
        : ts(lang, 'server.chatHealth.redSummaryContext', { ctx }, `Context is at ${ctx}% (55%+). Antigravity stays sharper and avoids repeating mistakes if you hand off to a fresh chat now.`);
    actions = [
      ts(lang, 'server.chatHealth.redAction1', {}, 'Commit or save your working files on disk.'),
      ts(lang, 'server.chatHealth.redAction2', {}, 'Copy the Handoff Prompt below so Antigravity records your checkpoint.'),
      ts(lang, 'server.chatHealth.redAction3', {}, 'Open a fresh chat and continue the next step cleanly.'),
    ];
  } else if (ctx >= 40 || comp === 1) {
    status = 'yellow';
    tone = 'warn';
    label = ts(lang, 'server.chatHealth.yellowLabel', {}, 'Yellow — Plan Your Handoff');
    summary =
      comp === 1
        ? ts(lang, 'server.chatHealth.yellowSummaryCompacted', { ctx }, `This chat compacted once (~${ctx}% context). Finish your current step, save a checkpoint, and plan a fresh chat next.`)
        : ts(lang, 'server.chatHealth.yellowSummaryContext', { ctx }, `Context is at ${ctx}% (40%–54%). Wrap up the current small step cleanly and prepare to rotate soon.`);
    actions = [
      ts(lang, 'server.chatHealth.yellowAction1', {}, 'Avoid starting a brand-new large milestone in this same chat.'),
      ts(lang, 'server.chatHealth.yellowAction2', {}, 'Finish the current step, run your test check, and commit.'),
      ts(lang, 'server.chatHealth.yellowAction3', {}, 'Use the Handoff Prompt below before switching to a clean new chat.'),
    ];
  }

  const quotaNote =
    subs >= 5
      ? ts(
          lang,
          'server.chatHealth.quotaNote',
          { subs },
          `Heads up: ${subs} subagents spawned in one session multiplies token usage across separate context windows and burns weekly quota faster. Save multi-agent runs for big planned milestones.`
        )
      : null;

  return {
    status,
    tone,
    label,
    contextPercent: ctx,
    compactions: comp,
    subagentCount: subs,
    summary,
    actions,
    quotaNote,
    handoffPrompt: ts(lang, 'server.chatHealth.handoffPrompt', {}, CHAT_HANDOFF_PROMPT),
  };
}

async function findLatestBrainTranscript(geminiDir) {
  if (!geminiDir) return null;
  const brainDir = path.join(geminiDir, 'antigravity', 'brain');
  let entries = [];
  try {
    entries = await fs.readdir(brainDir, { withFileTypes: true });
  } catch {
    return null;
  }
  const candidates = [];
  await Promise.all(
    entries.map(async (entry) => {
      if (!entry.isDirectory()) return;
      const transcriptPath = path.join(brainDir, entry.name, '.system_generated', 'logs', 'transcript.jsonl');
      try {
        const stat = await fs.stat(transcriptPath);
        if (stat.isFile() && stat.size > 0) {
          candidates.push({ id: entry.name, path: transcriptPath, mtimeMs: stat.mtimeMs, size: stat.size });
        }
      } catch {
        // Ignore folders without transcripts
      }
    })
  );
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return candidates[0] || null;
}

async function readTranscriptTailSafe(filePath, sizeBytes) {
  const MAX_FULL_BYTES = 4 * 1024 * 1024;
  const TAIL_BYTES = 2 * 1024 * 1024;
  if (sizeBytes <= MAX_FULL_BYTES) {
    return fs.readFile(filePath, 'utf8');
  }
  const fh = await fs.open(filePath, 'r');
  try {
    const start = Math.max(0, sizeBytes - TAIL_BYTES);
    const len = sizeBytes - start;
    const buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, start);
    const text = buf.toString('utf8');
    const firstNl = text.indexOf('\n');
    return firstNl >= 0 ? text.slice(firstNl + 1) : text;
  } finally {
    await fh.close();
  }
}

/**
 * Checks whether optional companion monitors (agy-powertools, antigravity-usage-monitor) or local Antigravity sessions exist.
 */
export async function detectCompanionMonitors({ pluginsDir = '', sidecarsDir = '', geminiDir = '', lang = 'en' } = {}) {
  const monitors = [];
  for (const spec of COMPANION_SPECS) {
    const pluginPath = pluginsDir ? path.join(pluginsDir, spec.id) : '';
    const sidecarPath = sidecarsDir ? path.join(sidecarsDir, spec.id) : '';
    const [inPlugins, inSidecars] = await Promise.all([
      pathExistsSafe(pluginPath),
      pathExistsSafe(sidecarPath),
    ]);
    const installed = inPlugins || inSidecars;
    const descKey = spec.id === 'agy-powertools' ? 'server.chatHealth.compPowertools' : 'server.chatHealth.compUsageMonitor';
    monitors.push({
      id: spec.id,
      name: spec.name,
      description: ts(lang, descKey, {}, spec.description),
      installed,
      location: inPlugins ? 'plugin' : inSidecars ? 'sidecar' : null,
    });
  }
  const hasSummaryDb = Boolean(geminiDir && existsSync(path.join(geminiDir, 'antigravity', 'conversation_summaries.db')));
  const latestSession = hasSummaryDb ? null : await findLatestBrainTranscript(geminiDir);
  return {
    monitors,
    anyInstalled: monitors.some((m) => m.installed),
    sessionsDetected: hasSummaryDb || Boolean(latestSession),
  };
}

/**
 * Fault-tolerant read-only probe for Antigravity's local SQLite session databases,
 * optional companion telemetry JSON files, and verified transcript telemetry.
 * Never invents fake context percentages or picks child subagent sessions as the main chat.
 */
export async function probeLocalChatHealth({ geminiDir = '', projectDir = '', sessionId = '', lang = 'en' } = {}) {
  const resolvedProject = projectDir ? path.resolve(projectDir) : null;
  const projectName = resolvedProject ? path.basename(resolvedProject) || resolvedProject : null;
  const unverified = (extra = {}) => ({
    liveAvailable: false,
    verified: false,
    source: null,
    sourceLabel: null,
    sessionId: null,
    shortSessionId: null,
    title: null,
    projectPath: resolvedProject,
    projectName,
    updatedAtIso: null,
    updatedAtMs: null,
    model: null,
    tokensUsed: null,
    contextWindow: null,
    contextPercent: null,
    contextPercentExact: null,
    compactions: null,
    subagentCount: null,
    cacheHitRate: null,
    unverifiedReason: ts(lang, 'server.chatHealth.unverifiedDefault', {}, "Live chat metrics couldn't be verified from local files."),
    sessions: [],
    verdict: null,
    ...extra,
  });

  if (!geminiDir) return unverified();

  // Path A: Authoritative Antigravity SQLite session stores (conversation_summaries.db + conversations/<id>.db)
  const mainData = listMainSessions({ geminiDir, projectDir: resolvedProject || '', limit: 10 });
  if (mainData.dbAvailable) {
    const sessions = mainData.sessions;
    const cleanReqId = typeof sessionId === 'string' ? sessionId.trim() : '';
    const target = cleanReqId
      ? sessions.find((s) => s.id === cleanReqId || s.shortId === cleanReqId) || null
      : sessions[0] || null;

    if (!target) {
      return unverified({
        source: 'antigravity-db',
        sourceLabel: ts(lang, 'server.chatHealth.sourceAntigravityDb', {}, 'Antigravity Session DB'),
        sessions,
        unverifiedReason: resolvedProject
          ? ts(lang, 'server.chatHealth.noProjectChats', { projectName }, `No main Antigravity chats found for project "${projectName}" yet.`)
          : ts(lang, 'server.chatHealth.noChats', {}, 'No main Antigravity chats found yet.'),
      });
    }

    const decoded = decodeConversationDb(path.join(geminiDir, 'antigravity'), target.id, { lang });
    if (decoded?.verified) {
      const subagentCount = target.subagentCount;
      return {
        liveAvailable: true,
        verified: true,
        source: 'antigravity-db',
        sourceLabel: ts(lang, 'server.chatHealth.sourceAntigravityDb', {}, 'Antigravity Session DB'),
        sessionId: target.id,
        shortSessionId: target.shortId,
        title: target.title,
        projectPath: target.projectPath,
        projectName: target.projectName,
        updatedAtIso: target.updatedAtIso,
        updatedAtMs: target.updatedAtMs,
        model: decoded.model,
        tokensUsed: decoded.tokensUsed,
        contextWindow: decoded.contextWindow,
        contextPercent: decoded.contextPercent,
        contextPercentExact: decoded.contextPercentExact,
        compactions: decoded.compactions,
        subagentCount,
        cacheHitRate: decoded.cacheHitRate,
        unverifiedReason: null,
        checkedAt: new Date().toISOString(),
        verdict: evaluateChatCheckIn({
          contextPercent: decoded.contextPercent,
          compactions: decoded.compactions,
          subagentCount,
          lang,
        }),
        sessions,
      };
    }

    return unverified({
      source: 'antigravity-db',
      sourceLabel: ts(lang, 'server.chatHealth.sourceAntigravityDb', {}, 'Antigravity Session DB'),
      sessionId: target.id,
      shortSessionId: target.shortId,
      title: target.title,
      projectPath: target.projectPath,
      projectName: target.projectName,
      updatedAtIso: target.updatedAtIso,
      updatedAtMs: target.updatedAtMs,
      subagentCount: target.subagentCount,
      unverifiedReason: decoded?.unverifiedReason || ts(lang, 'server.chatHealth.unverifiedDefault', {}, "Live chat metrics couldn't be verified from local files."),
      sessions,
    });
  }

  // Path B: Optional companion telemetry JSON files (when SQLite store is absent)
  const candidates = [
    path.join(geminiDir, 'config', 'plugins', 'agy-powertools', 'chat-health.json'),
    path.join(geminiDir, 'antigravity', 'usage-monitor', 'status.json'),
    path.join(geminiDir, 'config', 'sidecars', 'antigravity-usage-monitor', 'status.json'),
    path.join(geminiDir, 'chat-health.json'),
  ];

  for (const filePath of candidates) {
    try {
      const raw = JSON.parse(await fs.readFile(filePath, 'utf8'));
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      if (resolvedProject && raw.projectPath && !pathsEqual(raw.projectPath, resolvedProject)) {
        continue;
      }
      const contextPercent = Number(raw.contextPercent);
      if (!Number.isFinite(contextPercent) || contextPercent < 0 || contextPercent > 100) continue;

      const compactions = Number.isFinite(Number(raw.compactions)) ? Math.max(0, Math.round(Number(raw.compactions))) : 0;
      const subagentCount = Number.isFinite(Number(raw.subagentCount))
        ? Math.max(0, Math.round(Number(raw.subagentCount)))
        : 0;
      const cacheHitRate =
        raw.cacheHitRate !== undefined && raw.cacheHitRate !== null && Number.isFinite(Number(raw.cacheHitRate))
          ? Math.min(100, Math.max(0, Math.round(Number(raw.cacheHitRate))))
          : null;
      const sourceName = path.basename(path.dirname(filePath)) || 'local';

      return {
        liveAvailable: true,
        verified: true,
        source: sourceName,
        sourceLabel: sourceName,
        sessionId: typeof raw.sessionId === 'string' ? raw.sessionId : null,
        shortSessionId: typeof raw.sessionId === 'string' ? raw.sessionId.slice(0, 8) : null,
        title: typeof raw.title === 'string' && raw.title.trim()
          ? raw.title.trim()
          : ts(lang, 'server.chatHealth.companionTitle', {}, 'Companion Telemetry'),
        projectPath: raw.projectPath ? path.resolve(raw.projectPath) : resolvedProject,
        projectName: raw.projectPath ? path.basename(path.resolve(raw.projectPath)) : projectName,
        updatedAtIso: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
        updatedAtMs: Date.now(),
        model: typeof raw.model === 'string' ? raw.model : null,
        tokensUsed: Number.isFinite(Number(raw.tokensUsed)) ? Number(raw.tokensUsed) : null,
        contextWindow: Number.isFinite(Number(raw.contextWindow)) ? Number(raw.contextWindow) : null,
        contextPercent: Math.round(contextPercent),
        contextPercentExact: Number(contextPercent.toFixed(1)),
        compactions,
        subagentCount,
        cacheHitRate,
        unverifiedReason: null,
        checkedAt: new Date().toISOString(),
        verdict: evaluateChatCheckIn({ contextPercent, compactions, subagentCount, lang }),
        sessions: [],
      };
    } catch {
      // Try next candidate
    }
  }

  // Path C: Verified transcript fallback (never guess a fake context window size)
  try {
    const latest = await findLatestBrainTranscript(geminiDir);
    if (!latest) return unverified();
    const rawText = await readTranscriptTailSafe(latest.path, latest.size);
    const lines = rawText.split('\n');
    let lastTurnTokens = 0;
    let peakTurnTokens = 0;
    let prevTurnTokens = 0;
    let explicitWindow = 0;
    let explicitPercent = null;
    let lastModel = '';
    let totalUncached = 0;
    let totalCached = 0;
    let explicitCompactions = 0;
    let inferredCompactions = 0;
    let subagentCount = 0;

    for (const line of lines) {
      if (!line.trim()) continue;
      let row;
      try {
        row = JSON.parse(line);
      } catch {
        continue;
      }
      if (!row || typeof row !== 'object') continue;
      if (typeof row.model === 'string' && row.model.trim()) {
        lastModel = row.model.trim();
      }
      const rowWindow = Number(row.context_window ?? row.contextWindow ?? row.max_tokens ?? row.maxTokens);
      if (Number.isFinite(rowWindow) && rowWindow > 0) {
        explicitWindow = rowWindow;
      }
      const rowPct = Number(row.context_percent ?? row.contextPercent);
      if (Number.isFinite(rowPct) && rowPct >= 0 && rowPct <= 100) {
        explicitPercent = rowPct;
      }
      if (/compact/i.test(String(row.type || ''))) {
        explicitCompactions += 1;
      }
      if (row.source === 'MODEL' && line.includes('invoke_subagent')) {
        subagentCount += 1;
      }
      const hasUncached = typeof row.input_tokens === 'number' && Number.isFinite(row.input_tokens);
      const hasCached = typeof row.cache_read_tokens === 'number' && Number.isFinite(row.cache_read_tokens);
      if (hasUncached || hasCached) {
        const inTok = hasUncached ? Math.max(0, row.input_tokens) : 0;
        const cacheTok = hasCached ? Math.max(0, row.cache_read_tokens) : 0;
        const turnTotal = inTok + cacheTok;
        if (turnTotal > 0) {
          if (peakTurnTokens >= 100_000 && prevTurnTokens > 0 && turnTotal < prevTurnTokens * 0.5) {
            inferredCompactions += 1;
          }
          prevTurnTokens = turnTotal;
          peakTurnTokens = Math.max(peakTurnTokens, turnTotal);
          lastTurnTokens = turnTotal;
        }
        totalUncached += inTok;
        totalCached += cacheTok;
      }
    }

    const updatedAtIso = new Date(latest.mtimeMs).toISOString();
    const canVerifyPercent =
      explicitPercent !== null || (explicitWindow > 0 && lastTurnTokens > 0 && lastTurnTokens <= explicitWindow);

    if (!canVerifyPercent) {
      return unverified({
        source: 'antigravity-session',
        sourceLabel: ts(lang, 'server.chatHealth.sourceTranscript', {}, 'Transcript Log'),
        sessionId: latest.id,
        shortSessionId: latest.id.slice(0, 8),
        title: ts(lang, 'server.chatHealth.sessionTitle', { id: latest.id.slice(0, 8) }, `Session ${latest.id.slice(0, 8)}`),
        updatedAtIso,
        updatedAtMs: latest.mtimeMs,
        subagentCount,
        unverifiedReason: ts(lang, 'server.chatHealth.unverifiedDefault', {}, "Live chat metrics couldn't be verified from local files."),
      });
    }

    const contextPercentExact =
      explicitPercent !== null
        ? Number(explicitPercent.toFixed(1))
        : Number(((lastTurnTokens / explicitWindow) * 100).toFixed(1));
    const contextPercent = Math.min(100, Math.max(0, Math.round(contextPercentExact)));
    const compactions = Math.max(explicitCompactions, inferredCompactions);
    const totalTokens = totalUncached + totalCached;
    const cacheHitRate = totalTokens > 0 ? Math.round((totalCached / totalTokens) * 100) : null;

    return {
      liveAvailable: true,
      verified: true,
      source: 'antigravity-session',
      sourceLabel: ts(lang, 'server.chatHealth.sourceTranscript', {}, 'Transcript Log'),
      sessionId: latest.id,
      shortSessionId: latest.id.slice(0, 8),
      title: ts(lang, 'server.chatHealth.sessionTitle', { id: latest.id.slice(0, 8) }, `Session ${latest.id.slice(0, 8)}`),
      projectPath: resolvedProject,
      projectName,
      updatedAtIso,
      updatedAtMs: latest.mtimeMs,
      model: lastModel || null,
      tokensUsed: lastTurnTokens || null,
      contextWindow: explicitWindow || null,
      contextPercent,
      contextPercentExact,
      compactions,
      subagentCount,
      cacheHitRate,
      unverifiedReason: null,
      checkedAt: new Date().toISOString(),
      verdict: evaluateChatCheckIn({ contextPercent, compactions, subagentCount, lang }),
      sessions: [],
    };
  } catch {
    return unverified();
  }
}
