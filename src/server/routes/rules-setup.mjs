import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  detectInstalledAgents,
  loadAgentsRegistry,
  removeCustomAgent,
  saveCustomAgent,
  syncSkillToAgent,
} from '../agents-registry.mjs';
import { describePathMismatch, pathsEqual } from '../environment.mjs';
import { ts } from '../i18n-server.mjs';
import {
  applyPermissionPreset,
  readPermissionsConfig,
  savePermissionsConfig,
  saveUserHooks,
  scanAllHooks,
} from '../permissions-hooks.mjs';
import { applyLeanStarterPack, applyProjectSetupTemplate, getProjectSetupStatus } from '../project-setup.mjs';
import { readRuleDocument, saveRuleDocument } from '../rules-editor.mjs';
import { discoverProjects } from '../scanner.mjs';
import {
  getPathMapEntry,
  getRequestLang,
  isCopyableManagedSource,
  isInsideRealManagedRoots,
  readJsonBody,
  resolveTrustedProjectDir,
  resolveUserPath,
  sendJson,
} from './shared.mjs';

export async function handleRulesSetupRoutes(req, res, url, paths, ctx) {
  const { options, envInfo, runtimeHomeDir, prefsStore, broadcastChange, buildEnrichedScan } = ctx;
  const lang = await getRequestLang(ctx, req, url);
  const agentEnv = options?.env || (pathsEqual(runtimeHomeDir, os.homedir()) ? process.env : {});

  if (req.method === 'GET' && url.pathname === '/api/agents') {
    const trustedProjectDir = await resolveTrustedProjectDir(
      paths,
      url.searchParams.get('projectDir'),
      envInfo
    );
    if (!trustedProjectDir) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.chooseValidProject') });
    }
    const registry = await loadAgentsRegistry({
      registryFile: paths.agentsRegistryFile,
      customAgentsFile: paths.customAgentsFile,
    });
    const detection = await detectInstalledAgents({
      registry,
      homeDir: runtimeHomeDir,
      projectDir: trustedProjectDir,
      envInfo,
      env: agentEnv,
    });
    return sendJson(res, 200, { ok: true, ...detection });
  }

  if (req.method === 'POST' && url.pathname === '/api/agents/custom') {
    const body = await readJsonBody(req, undefined, lang);
    const trustedProjectDir = await resolveTrustedProjectDir(paths, body.projectDir, envInfo);
    if (!trustedProjectDir) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.chooseValidProject') });
    }
    const saved = await saveCustomAgent({
      customAgentsFile: paths.customAgentsFile,
      registryFile: paths.agentsRegistryFile,
      name: body.name,
      globalSkillsDir: body.globalSkillsDir,
      projectSkillsDir: body.projectSkillsDir,
      formatNotes: body.formatNotes,
      envInfo,
      homeDir: runtimeHomeDir,
    });
    const registry = await loadAgentsRegistry({
      registryFile: paths.agentsRegistryFile,
      customAgentsFile: paths.customAgentsFile,
    });
    const detection = await detectInstalledAgents({
      registry,
      homeDir: runtimeHomeDir,
      projectDir: trustedProjectDir,
      envInfo,
      env: agentEnv,
    });
    return sendJson(res, 200, { ok: true, agent: saved.agent, ...detection });
  }

  if (req.method === 'DELETE' && url.pathname === '/api/agents/custom') {
    const idFromQuery = url.searchParams.get('id');
    const projectDirFromQuery = url.searchParams.get('projectDir');
    const body = idFromQuery ? {} : await readJsonBody(req, undefined, lang).catch(() => ({}));
    const trustedProjectDir = await resolveTrustedProjectDir(
      paths,
      projectDirFromQuery || body.projectDir,
      envInfo
    );
    if (!trustedProjectDir) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.chooseValidProject') });
    }
    const removed = await removeCustomAgent({
      customAgentsFile: paths.customAgentsFile,
      id: idFromQuery || body.id || '',
    });
    const registry = await loadAgentsRegistry({
      registryFile: paths.agentsRegistryFile,
      customAgentsFile: paths.customAgentsFile,
    });
    const detection = await detectInstalledAgents({
      registry,
      homeDir: runtimeHomeDir,
      projectDir: trustedProjectDir,
      envInfo,
      env: agentEnv,
    });
    return sendJson(res, 200, { ok: true, removedId: removed.removedId, ...detection });
  }

  if (req.method === 'POST' && url.pathname === '/api/agents/sync') {
    const body = await readJsonBody(req, undefined, lang);
    const trustedProjectDir = await resolveTrustedProjectDir(paths, body.projectDir, envInfo);
    if (!trustedProjectDir) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.chooseValidProject') });
    }
    const allProjects = await discoverProjects({
      projectsRegistryDir: paths.projectsRegistryDir,
      customProjectsFile: paths.customProjectsFile,
      fallbackProjectDir: paths.defaultProjectDir,
    });
    const allowedSource =
      isCopyableManagedSource(body.sourcePath || '', paths, trustedProjectDir, allProjects) &&
      (await isInsideRealManagedRoots(body.sourcePath || '', paths, trustedProjectDir, { envInfo }));
    if (!allowedSource) {
      return sendJson(res, 400, {
        error: ts(lang, 'server.errors.agentSyncOutside'),
      });
    }
    const registry = await loadAgentsRegistry({
      registryFile: paths.agentsRegistryFile,
      customAgentsFile: paths.customAgentsFile,
    });
    const result = await syncSkillToAgent({
      sourcePath: body.sourcePath,
      skillId: body.skillId,
      targetAgentId: body.targetAgentId,
      targetScope: body.targetScope === 'project' ? 'project' : 'global',
      projectDir: trustedProjectDir,
      registry,
      backupDir: paths.backupDir,
      paths,
      overwrite: body.overwrite === true,
      homeDir: runtimeHomeDir,
      envInfo,
      env: agentEnv,
    });
    if (result.needsOverwriteConfirm) {
      return sendJson(res, 409, result);
    }
    broadcastChange();
    return sendJson(res, 200, result);
  }

  if (req.method === 'GET' && url.pathname === '/api/permissions-hooks') {
    const trustedProjectDir = await resolveTrustedProjectDir(
      paths,
      url.searchParams.get('projectDir'),
      envInfo
    );
    if (!trustedProjectDir) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.chooseValidProject') });
    }
    const [permissions, hooks] = await Promise.all([
      readPermissionsConfig({ geminiDir: paths.geminiDir, projectDir: trustedProjectDir, lang }),
      scanAllHooks({
        geminiDir: paths.geminiDir,
        pluginsDir: paths.pluginsDir,
        projectDir: trustedProjectDir,
        lang,
      }),
    ]);
    return sendJson(res, 200, { ok: true, permissions, hooks });
  }

  if (req.method === 'POST' && url.pathname === '/api/permissions/save') {
    const body = await readJsonBody(req, undefined, lang);
    const trustedProjectDir = await resolveTrustedProjectDir(paths, body.projectDir, envInfo);
    if (!trustedProjectDir) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.chooseValidProject') });
    }
    const result = await savePermissionsConfig({
      scope: body.scope === 'global' ? 'global' : 'project',
      config: body.config || {},
      geminiDir: paths.geminiDir,
      projectDir: trustedProjectDir,
      backupDir: paths.backupDir,
      lang,
    });
    broadcastChange();
    return sendJson(res, 200, result);
  }

  if (req.method === 'POST' && url.pathname === '/api/permissions/preset') {
    const body = await readJsonBody(req, undefined, lang);
    const trustedProjectDir = await resolveTrustedProjectDir(paths, body.projectDir, envInfo);
    if (!trustedProjectDir) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.chooseValidProject') });
    }
    const result = await applyPermissionPreset({
      scope: body.scope === 'global' ? 'global' : 'project',
      presetId: body.presetId,
      geminiDir: paths.geminiDir,
      projectDir: trustedProjectDir,
      backupDir: paths.backupDir,
      lang,
    });
    broadcastChange();
    return sendJson(res, 200, result);
  }

  if (req.method === 'POST' && url.pathname === '/api/hooks/save') {
    const body = await readJsonBody(req, undefined, lang);
    const trustedProjectDir = await resolveTrustedProjectDir(paths, body.projectDir, envInfo);
    if (!trustedProjectDir) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.chooseValidProject') });
    }
    const result = await saveUserHooks({
      scope: body.scope === 'plugin' ? 'plugin' : body.scope === 'global' ? 'global' : 'project',
      hooks: body.hooks || [],
      geminiDir: paths.geminiDir,
      projectDir: trustedProjectDir,
      backupDir: paths.backupDir,
      lang,
    });
    broadcastChange();
    return sendJson(res, 200, result);
  }

  if (req.method === 'GET' && url.pathname === '/api/rules/read') {
    const rawFilePath = url.searchParams.get('path') || '';
    const projectDir = url.searchParams.get('projectDir') || '';
    const mismatch =
      describePathMismatch(rawFilePath, envInfo, { lang }) ||
      describePathMismatch(projectDir, envInfo, { lang });
    if (mismatch) {
      return sendJson(res, 400, { error: mismatch });
    }
    if (!(await isInsideRealManagedRoots(rawFilePath, paths, projectDir, { envInfo }))) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.ruleOutside') });
    }
    const resolvedPath = resolveUserPath(rawFilePath, envInfo);
    try {
      return sendJson(res, 200, await readRuleDocument(resolvedPath));
    } catch {
      return sendJson(res, 404, { error: ts(lang, 'server.errors.ruleNotFound', { path: resolvedPath }) });
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/rules/save') {
    const body = await readJsonBody(req, undefined, lang);
    const mismatch =
      describePathMismatch(body.filePath, envInfo, { lang }) ||
      describePathMismatch(body.projectDir, envInfo, { lang });
    if (mismatch) {
      return sendJson(res, 400, { error: mismatch });
    }
    const trustedProjectDir = await resolveTrustedProjectDir(paths, body.projectDir, envInfo);
    if (!trustedProjectDir) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.chooseValidProject') });
    }
    const rawFilePath = typeof body.filePath === 'string' ? body.filePath.trim() : '';
    if (!rawFilePath && body.filePath !== undefined && body.filePath !== null && body.filePath !== '') {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.ruleSaveOutside') });
    }
    let filePath = rawFilePath ? resolveUserPath(rawFilePath, envInfo) : '';
    if (!filePath) {
      const cleanName = String(body.name || 'new-rule.md').replace(/[^a-zA-Z0-9._-]/g, '-');
      const safeFile = cleanName.endsWith('.md') ? cleanName : `${cleanName}.md`;
      const baseDir = body.scope === 'global' ? paths.globalRulesDir : path.join(trustedProjectDir, '.agents', 'rules');
      await fs.mkdir(baseDir, { recursive: true });
      filePath = path.join(baseDir, safeFile);
    }
    if (!(await isInsideRealManagedRoots(filePath, paths, trustedProjectDir, { allowNonexistentFile: true, envInfo }))) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.ruleSaveOutside') });
    }
    const result = await saveRuleDocument({
      filePath,
      kind: body.kind,
      trigger: body.trigger,
      description: body.description,
      globs: body.globs,
      body: body.body,
      backupDir: paths.backupDir,
    });
    broadcastChange();
    return sendJson(res, 200, { ok: true, ...result });
  }

  if (req.method === 'GET' && url.pathname === '/api/project-setup') {
    const trustedProjectDir = await resolveTrustedProjectDir(paths, url.searchParams.get('projectDir'), envInfo);
    if (!trustedProjectDir) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.chooseValidProject') });
    }
    const [scanResult, prefs] = await Promise.all([
      buildEnrichedScan(paths, trustedProjectDir, lang),
      prefsStore.get(),
    ]);
    const requestedType = url.searchParams.get('projectType');
    const effectiveType =
      requestedType === 'auto'
        ? null
        : requestedType || getPathMapEntry(prefs.projectTypeByProject, trustedProjectDir, null);
    return sendJson(
      res,
      200,
      await getProjectSetupStatus(trustedProjectDir, {
        geminiDir: paths.geminiDir,
        scanResult,
        projectType: effectiveType,
        lang,
      })
    );
  }

  if (req.method === 'POST' && url.pathname === '/api/project-setup/lean-pack') {
    const body = await readJsonBody(req, undefined, lang);
    const trustedProjectDir = await resolveTrustedProjectDir(paths, body.projectDir, envInfo);
    if (!trustedProjectDir) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.chooseValidProject') });
    }
    const prefs = await prefsStore.get();
    const projectType = body.projectType || getPathMapEntry(prefs.projectTypeByProject, trustedProjectDir, null);
    const result = await applyLeanStarterPack({
      projectDir: trustedProjectDir,
      backupDir: paths.backupDir,
      overwriteExisting: Boolean(body.overwriteExisting),
      projectType,
      lang,
    });
    broadcastChange();
    return sendJson(res, 200, result);
  }

  if (req.method === 'POST' && url.pathname === '/api/project-setup/apply') {
    const body = await readJsonBody(req, undefined, lang);
    const trustedProjectDir = await resolveTrustedProjectDir(paths, body.projectDir, envInfo);
    if (!trustedProjectDir) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.chooseValidProject') });
    }
    const prefs = await prefsStore.get();
    const projectType = body.projectType || getPathMapEntry(prefs.projectTypeByProject, trustedProjectDir, null);
    const result = await applyProjectSetupTemplate({
      projectDir: trustedProjectDir,
      templateId: body.templateId,
      customBody: body.customBody,
      trigger: body.trigger,
      description: body.description,
      backupDir: paths.backupDir,
      projectType,
      lang,
    });
    broadcastChange();
    return sendJson(res, 200, { ok: true, ...result });
  }

  return false;
}
