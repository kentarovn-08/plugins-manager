import path from 'node:path';
import { detectCompanionMonitors, evaluateChatCheckIn, probeLocalChatHealth } from '../chat-health.mjs';
import { resolveDuplicateGroup } from '../duplicates.mjs';
import { ts } from '../i18n-server.mjs';
import { buildSkillWalkthrough } from '../learning.mjs';
import { parseFixedPortPreference } from '../preferences.mjs';
import { applyPresetChanges, buildCrossAiSetupPrompt, parseAndPreviewPresetJson } from '../preset-apply.mjs';
import { scanEnvironment } from '../scanner.mjs';
import { applyPreset, buildPresetItemsFromScan } from '../tags-presets.mjs';
import {
  getPathMapEntry,
  getRequestLang,
  isInsideRealManagedRoots,
  readJsonBody,
  resolveTrustedProjectDir,
  resolveUserPath,
  sendJson,
} from './shared.mjs';

export async function handleHealthSessionRoutes(req, res, url, paths, ctx) {
  const {
    options,
    envInfo,
    watcherTracker,
    pinsStore,
    learnedStore,
    prefsStore,
    tagsStore,
    presetsStore,
    broadcastChange,
    buildEnrichedScan,
  } = ctx;
  const lang = await getRequestLang(ctx, req, url);

  if (req.method === 'POST' && url.pathname === '/api/duplicates/resolve') {
    const body = await readJsonBody(req, undefined, lang);
    const trustedProjectDir = await resolveTrustedProjectDir(paths, body.projectDir, envInfo);
    if (!trustedProjectDir) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.chooseValidProject') });
    }
    const out = await resolveDuplicateGroup({
      winnerKey: body.winnerKey,
      keepKeys: Array.isArray(body.keepKeys) ? body.keepKeys : undefined,
      items: Array.isArray(body.items) ? body.items : [],
      globalSkillsDir: paths.globalSkillsDir,
      projectDir: trustedProjectDir,
      backupDir: paths.backupDir,
      configJsonPath: paths.configJsonPath,
      lang,
    });
    broadcastChange();
    return sendJson(res, 200, { ok: true, ...out });
  }

  if (req.method === 'POST' && url.pathname === '/api/duplicates/ignore') {
    const body = await readJsonBody(req, undefined, lang);
    if (!body.id) return sendJson(res, 400, { error: ts(lang, 'server.errors.missingDupId') });
    const prefs = await prefsStore.get();
    const existing = Array.isArray(prefs.ignoredDuplicates) ? prefs.ignoredDuplicates : [];
    const filtered = existing.filter((d) => (typeof d === 'string' ? d !== body.id : d?.id !== body.id));
    const ignoredDuplicates =
      body.ignore !== false ? [...filtered, { id: String(body.id), title: String(body.title || body.id) }] : filtered;
    const updated = await prefsStore.update({ ignoredDuplicates });
    return sendJson(res, 200, { ok: true, ignoredDuplicates: updated.ignoredDuplicates });
  }

  if (req.method === 'POST' && url.pathname === '/api/seen') {
    const body = await readJsonBody(req, undefined, lang);
    if (Array.isArray(body.keys)) await watcherTracker.markAllSeen(body.keys);
    else if (body.key) await watcherTracker.markSeen(body.key);
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'POST' && url.pathname === '/api/pins') {
    const body = await readJsonBody(req, undefined, lang);
    const items = await pinsStore.set(body.key, Boolean(body.pinned));
    return sendJson(res, 200, { ok: true, items });
  }

  if (req.method === 'POST' && url.pathname === '/api/learned') {
    const body = await readJsonBody(req, undefined, lang);
    const items = await learnedStore.set(body.key, Boolean(body.learned));
    return sendJson(res, 200, { ok: true, items });
  }

  if (req.method === 'POST' && url.pathname === '/api/hidden') {
    const body = await readJsonBody(req, undefined, lang);
    const trustedProjectDir = await resolveTrustedProjectDir(paths, body.projectDir, envInfo);
    if (!trustedProjectDir) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.chooseValidProject') });
    }
    const keys = Array.isArray(body.watchKeys)
      ? body.watchKeys.map((k) => String(k || '').trim()).filter(Boolean)
      : body.watchKey
        ? [String(body.watchKey).trim()]
        : [];
    if (keys.length === 0) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.missingHideKey') });
    }
    const shouldHide = body.hidden !== false;
    const prefs = await prefsStore.get();
    const existingRaw = getPathMapEntry(prefs.hiddenByProject, trustedProjectDir, []);
    const existing = Array.isArray(existingRaw) ? existingRaw : [];
    const nextSet = new Set(existing);
    for (const k of keys) {
      if (shouldHide) nextSet.add(k);
      else nextSet.delete(k);
    }
    const hiddenKeys = Array.from(nextSet);
    await prefsStore.update({ hiddenByProject: { [trustedProjectDir]: hiddenKeys } });
    broadcastChange();
    return sendJson(res, 200, { ok: true, projectDir: trustedProjectDir, hiddenKeys });
  }

  if (req.method === 'GET' && url.pathname === '/api/tags') {
    return sendJson(res, 200, await tagsStore.getAll());
  }

  if (req.method === 'POST' && url.pathname === '/api/tags') {
    const body = await readJsonBody(req, undefined, lang);
    const created = await tagsStore.createTag({ name: body.name, color: body.color });
    broadcastChange();
    return sendJson(res, 200, { ok: true, ...created });
  }

  if (req.method === 'DELETE' && url.pathname === '/api/tags') {
    const idFromQuery = url.searchParams.get('id');
    const body = idFromQuery ? {} : await readJsonBody(req, undefined, lang).catch(() => ({}));
    const data = await tagsStore.deleteTag(idFromQuery || body.id);
    broadcastChange();
    return sendJson(res, 200, { ok: true, ...data });
  }

  if (req.method === 'POST' && url.pathname === '/api/tags/assign') {
    const body = await readJsonBody(req, undefined, lang);
    const data = await tagsStore.assignTag({
      watchKey: body.watchKey,
      tagId: body.tagId,
      assigned: body.assigned !== false,
    });
    broadcastChange();
    return sendJson(res, 200, { ok: true, ...data });
  }

  if (req.method === 'GET' && url.pathname === '/api/presets') {
    return sendJson(res, 200, { presets: await presetsStore.list() });
  }

  if (req.method === 'POST' && url.pathname === '/api/presets') {
    const body = await readJsonBody(req, undefined, lang);
    const scope = body.scope === 'project' ? 'project' : 'global';
    let trustedProjectDir = null;
    if (scope === 'project') {
      trustedProjectDir = await resolveTrustedProjectDir(paths, body.projectDir, envInfo);
      if (!trustedProjectDir) {
        return sendJson(res, 400, { error: ts(lang, 'server.errors.chooseValidProject') });
      }
    }
    let items = body.items;
    if (!items || typeof items !== 'object') {
      const scanResult = await scanEnvironment({
        ...options,
        environment: envInfo,
        geminiDir: paths.geminiDir,
        dataDir: paths.dataDir,
        defaultProjectDir: paths.defaultProjectDir,
        projectDir: trustedProjectDir || paths.defaultProjectDir,
        lang,
      });
      items = buildPresetItemsFromScan({ scanResult, scope });
    }
    const preset = await presetsStore.savePreset({
      name: body.name,
      scope,
      projectDir: trustedProjectDir,
      items,
    });
    broadcastChange();
    return sendJson(res, 200, { ok: true, preset, presets: await presetsStore.list() });
  }

  if (req.method === 'DELETE' && url.pathname === '/api/presets') {
    const idFromQuery = url.searchParams.get('id');
    const body = idFromQuery ? {} : await readJsonBody(req, undefined, lang).catch(() => ({}));
    const presets = await presetsStore.deletePreset(idFromQuery || body.id);
    broadcastChange();
    return sendJson(res, 200, { ok: true, presets });
  }

  if (req.method === 'POST' && url.pathname === '/api/presets/apply') {
    const body = await readJsonBody(req, undefined, lang);
    const preset = await presetsStore.get(body.presetId);
    if (!preset) {
      return sendJson(res, 404, { error: ts(lang, 'server.errors.presetNotFound') });
    }
    let targetProjectDir = null;
    if (preset.scope === 'project') {
      targetProjectDir = await resolveTrustedProjectDir(paths, body.projectDir || preset.projectDir, envInfo);
      if (!targetProjectDir) {
        return sendJson(res, 400, { error: ts(lang, 'server.errors.chooseValidProject') });
      }
    }
    const applied = await applyPreset({ preset, paths, projectDir: targetProjectDir });
    broadcastChange();
    return sendJson(res, 200, applied);
  }

  if (req.method === 'POST' && url.pathname === '/api/preset-apply/prompt') {
    const body = await readJsonBody(req, undefined, lang);
    const rawProjectDir = body.projectDir ? resolveUserPath(body.projectDir, envInfo) : null;
    const scanResult = await buildEnrichedScan(paths, rawProjectDir, lang);
    const prompt = buildCrossAiSetupPrompt({
      scanResult,
      projectDir: scanResult.activePaths.activeProjectDir,
      goal: body.goal || '',
      lang,
    });
    return sendJson(res, 200, { ok: true, prompt });
  }

  if (req.method === 'POST' && url.pathname === '/api/preset-apply/preview') {
    const body = await readJsonBody(req, undefined, lang);
    const rawProjectDir = body.projectDir ? resolveUserPath(body.projectDir, envInfo) : null;
    const [scanResult, prefs] = await Promise.all([
      buildEnrichedScan(paths, rawProjectDir, lang),
      prefsStore.get(),
    ]);
    const preview = parseAndPreviewPresetJson({
      rawText: body.rawText || '',
      scanResult,
      projectDir: scanResult.activePaths.activeProjectDir,
      hiddenByProject: prefs.hiddenByProject || {},
      lang,
    });
    return sendJson(res, 200, preview);
  }

  if (req.method === 'POST' && url.pathname === '/api/preset-apply/run') {
    const body = await readJsonBody(req, undefined, lang);
    const trustedProjectDir = await resolveTrustedProjectDir(paths, body.projectDir, envInfo);
    if (!trustedProjectDir) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.chooseValidProject') });
    }
    const [scanResult, prefs] = await Promise.all([
      buildEnrichedScan(paths, trustedProjectDir, lang),
      prefsStore.get(),
    ]);
    const preview = parseAndPreviewPresetJson({
      rawText: body.rawText || '',
      scanResult,
      projectDir: trustedProjectDir,
      hiddenByProject: prefs.hiddenByProject || {},
      lang,
    });
    if (!preview.valid) {
      return sendJson(res, 400, { error: preview.error || ts(lang, 'quickApply.errInvalidJson') });
    }
    const applied = await applyPresetChanges({
      changes: preview.changes,
      paths,
      projectDir: trustedProjectDir,
      preferencesStore: prefsStore,
    });
    if (applied.appliedCount > 0) {
      broadcastChange();
    }
    return sendJson(res, 200, { ...applied, preview });
  }

  if (req.method === 'GET' && url.pathname === '/api/preferences') {
    return sendJson(res, 200, await prefsStore.get());
  }

  if (req.method === 'POST' && url.pathname === '/api/preferences') {
    const body = await readJsonBody(req, undefined, lang);
    if (Object.prototype.hasOwnProperty.call(body, 'fixedPort')) {
      const parsedPort = parseFixedPortPreference(body.fixedPort);
      if (parsedPort === undefined) {
        return sendJson(res, 400, {
          error: ts(lang, 'server.errors.invalidFixedPort'),
        });
      }
    }
    const updated = await prefsStore.update(body);
    return sendJson(res, 200, { ok: true, preferences: updated });
  }

  if (req.method === 'POST' && url.pathname === '/api/stale/review') {
    const body = await readJsonBody(req, undefined, lang);
    if (!body.key || typeof body.key !== 'string') {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.missingReviewKey') });
    }
    const stamp = body.reviewed === false ? null : new Date().toISOString();
    const updated = await prefsStore.update({ reviewedStale: { [body.key]: stamp } });
    broadcastChange();
    return sendJson(res, 200, { ok: true, reviewedStale: updated.reviewedStale });
  }

  if (req.method === 'GET' && url.pathname === '/api/chat-health') {
    const rawProjectDir = url.searchParams.get('projectDir') || '';
    const normalizedProjectDir = rawProjectDir ? resolveUserPath(rawProjectDir, envInfo) : '';
    const sessionId = url.searchParams.get('sessionId') || '';
    const [companions, live] = await Promise.all([
      detectCompanionMonitors({
        pluginsDir: paths.pluginsDir,
        sidecarsDir: path.join(paths.configDir, 'sidecars'),
        geminiDir: paths.geminiDir,
        lang,
      }),
      probeLocalChatHealth({
        geminiDir: paths.geminiDir,
        projectDir: normalizedProjectDir,
        sessionId,
        lang,
      }),
    ]);
    const defaultVerdict = live.liveAvailable && live.verified ? live.verdict : null;
    return sendJson(res, 200, {
      ok: true,
      companions,
      live,
      sessions: live.sessions || [],
      defaultVerdict,
    });
  }

  if (req.method === 'POST' && url.pathname === '/api/chat-health/checkin') {
    const body = await readJsonBody(req, undefined, lang);
    return sendJson(res, 200, {
      ok: true,
      verdict: evaluateChatCheckIn({
        contextPercent: body.contextPercent,
        compactions: body.compactions,
        subagentCount: body.subagentCount,
        lang,
      }),
    });
  }

  if (req.method === 'GET' && url.pathname === '/api/walkthrough') {
    const skillPath = url.searchParams.get('path') || '';
    const projectDir = url.searchParams.get('projectDir') || '';
    if (skillPath && !(await isInsideRealManagedRoots(skillPath, paths, projectDir, { envInfo }))) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.walkthroughOutside') });
    }
    const promptsRaw = url.searchParams.get('prompts') || '[]';
    let suggestedPrompts = [];
    try {
      suggestedPrompts = JSON.parse(promptsRaw);
    } catch {
      suggestedPrompts = [];
    }
    const walkthrough = await buildSkillWalkthrough({
      skillDir: skillPath,
      name: url.searchParams.get('name') || '',
      description: url.searchParams.get('description') || '',
      suggestedPrompts,
      lang,
    });
    return sendJson(res, 200, walkthrough);
  }

  return false;
}
