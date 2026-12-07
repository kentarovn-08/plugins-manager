import path from 'node:path';
import { isPathInside, pathsEqual } from '../environment.mjs';
import { ts } from '../i18n-server.mjs';
import { addMcpServer, toggleMcpServer, toggleMcpTool } from '../mcp-manager.mjs';
import { discoverProjects } from '../scanner.mjs';
import {
  inspectPluginIdeUiStatus,
  isProtectedSelfPlugin,
  resolveProtectedSelfIds,
} from '../self-protection.mjs';
import { toggleStaticSubagent, updateSubagentModel } from '../subagents.mjs';
import {
  bulkToggleProjectSkills,
  copyItemToProject,
  movePluginScope,
  moveStandaloneSkill,
  reconcilePluginExemptionInActiveIsolation,
  setProjectOnlyIsolation,
  syncProjectIsolationOnSwitch,
  togglePluginEnabled,
  toggleProjectPluginEnabled,
  toggleProjectPluginSkill,
  toggleStandaloneSkill,
} from '../toggles.mjs';
import {
  getRequestLang,
  isCopyableManagedSource,
  isInsideRealManagedRoots,
  readJsonBody,
  resolveTrustedProjectDir,
  resolveUserPath,
  sendJson,
} from './shared.mjs';

async function resolveMcpMutationTarget(paths, body, envInfo, lang = 'en') {
  const rawScope = body?.scope;
  if (rawScope === 'plugin') {
    return {
      ok: false,
      error: ts(lang, 'server.errors.mcpPluginReadOnly'),
    };
  }
  const scope = rawScope === undefined || rawScope === '' ? 'global' : rawScope;
  if (scope !== 'global' && scope !== 'project') {
    return { ok: false, error: ts(lang, 'server.errors.scopeGlobalOrProject') };
  }

  let trustedProjectDir = paths.defaultProjectDir;
  let configPath = paths.globalMcpConfigPath;
  if (scope === 'project') {
    trustedProjectDir = await resolveTrustedProjectDir(paths, body?.projectDir, envInfo);
    if (!trustedProjectDir) {
      return { ok: false, error: ts(lang, 'server.errors.chooseValidProject') };
    }
    configPath = path.join(trustedProjectDir, '.agents', 'mcp_config.json');
  }

  const allowed = await isInsideRealManagedRoots(configPath, paths, trustedProjectDir, {
    allowNonexistentFile: true,
    envInfo,
  });
  if (!allowed) {
    return { ok: false, error: ts(lang, 'server.errors.mcpOutsideRoot') };
  }

  return { ok: true, scope, configPath };
}

function parseDisabledFlag(body) {
  if (typeof body?.disabled === 'boolean') return body.disabled;
  if (typeof body?.enabled === 'boolean') return !body.enabled;
  return null;
}

export async function handleToggleRoutes(req, res, url, paths, ctx) {
  const { envInfo, prefsStore, broadcastChange } = ctx;
  const lang = await getRequestLang(ctx, req, url);

  if (req.method === 'POST' && url.pathname === '/api/toggle/skill') {
    const body = await readJsonBody(req, undefined, lang);
    const trustedProjectDir = await resolveTrustedProjectDir(paths, body.projectDir, envInfo);
    if (!trustedProjectDir) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.chooseValidProject') });
    }
    const skillsDir = body.scope === 'project' ? path.join(trustedProjectDir, '.agents', 'skills') : paths.globalSkillsDir;
    const result = await toggleStandaloneSkill({ skillsDir, skillId: body.skillId, enabled: Boolean(body.enabled) });
    broadcastChange();
    return sendJson(res, 200, { ok: true, ...result });
  }

  if (req.method === 'POST' && url.pathname === '/api/toggle/plugin') {
    const body = await readJsonBody(req, undefined, lang);
    const trustedProjectDir = await resolveTrustedProjectDir(paths, body.projectDir, envInfo);
    if (!trustedProjectDir) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.chooseValidProject') });
    }
    const result =
      body.scope === 'project'
        ? await toggleProjectPluginEnabled({
            projectDir: trustedProjectDir,
            pluginId: body.pluginId,
            enabled: Boolean(body.enabled),
            backupDir: paths.backupDir,
          })
        : await togglePluginEnabled({
            configJsonPath: paths.configJsonPath,
            backupDir: paths.backupDir,
            pluginId: body.pluginId,
            enabled: Boolean(body.enabled),
            appRoot: paths.appRoot,
            pluginsDir: paths.pluginsDir,
          });
    broadcastChange();
    return sendJson(res, 200, { ok: true, ...result });
  }

  if (req.method === 'POST' && url.pathname === '/api/toggle/plugin-skill') {
    const body = await readJsonBody(req, undefined, lang);
    const trustedProjectDir = await resolveTrustedProjectDir(paths, body.projectDir, envInfo);
    if (!trustedProjectDir) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.chooseValidProject') });
    }
    const result = await toggleProjectPluginSkill({
      projectDir: trustedProjectDir,
      backupDir: paths.backupDir,
      pluginId: body.pluginId,
      skillId: body.skillId,
      enabled: Boolean(body.enabled),
    });
    broadcastChange();
    return sendJson(res, 200, { ok: true, ...result });
  }

  if (req.method === 'POST' && url.pathname === '/api/toggle/project-skills-bulk') {
    const body = await readJsonBody(req, undefined, lang);
    const trustedProjectDir = await resolveTrustedProjectDir(paths, body.projectDir, envInfo);
    if (!trustedProjectDir) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.chooseValidProject') });
    }
    if (typeof body.enabled !== 'boolean') {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.specifyToggleBulk') });
    }
    const result = await bulkToggleProjectSkills({
      projectDir: trustedProjectDir,
      backupDir: paths.backupDir,
      skills: Array.isArray(body.skills) ? body.skills : [],
      pluginSkills: Array.isArray(body.pluginSkills) ? body.pluginSkills : [],
      enabled: body.enabled,
    });
    broadcastChange();
    return sendJson(res, 200, result);
  }

  if (req.method === 'POST' && url.pathname === '/api/mcp/toggle-server') {
    const body = await readJsonBody(req, undefined, lang);
    const target = await resolveMcpMutationTarget(paths, body, envInfo, lang);
    if (!target.ok) return sendJson(res, 400, { error: target.error });
    const disabled = parseDisabledFlag(body);
    if (disabled === null) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.specifyMcpToggle') });
    }
    const result = await toggleMcpServer({
      configPath: target.configPath,
      backupDir: paths.backupDir,
      serverId: body.serverId,
      disabled,
    });
    broadcastChange();
    return sendJson(res, 200, { ok: true, scope: target.scope, ...result });
  }

  if (req.method === 'POST' && url.pathname === '/api/mcp/toggle-tool') {
    const body = await readJsonBody(req, undefined, lang);
    const target = await resolveMcpMutationTarget(paths, body, envInfo, lang);
    if (!target.ok) return sendJson(res, 400, { error: target.error });
    const disabled = parseDisabledFlag(body);
    if (disabled === null) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.specifyToolToggle') });
    }
    const result = await toggleMcpTool({
      configPath: target.configPath,
      backupDir: paths.backupDir,
      serverId: body.serverId,
      toolName: body.toolName,
      disabled,
    });
    broadcastChange();
    return sendJson(res, 200, { ok: true, scope: target.scope, ...result });
  }

  if (req.method === 'POST' && url.pathname === '/api/mcp/add') {
    const body = await readJsonBody(req, undefined, lang);
    const target = await resolveMcpMutationTarget(paths, body, envInfo, lang);
    if (!target.ok) return sendJson(res, 400, { error: target.error });
    const result = await addMcpServer({
      configPath: target.configPath,
      backupDir: paths.backupDir,
      serverId: body.serverId,
      transport: body.transport,
      type: body.type,
      serverUrl: body.serverUrl,
      url: body.url,
      httpUrl: body.httpUrl,
      command: body.command,
      args: body.args,
      env: body.env,
      rawJson: body.rawJson,
    });
    broadcastChange();
    return sendJson(res, 200, { ok: true, scope: target.scope, ...result });
  }

  if (req.method === 'POST' && url.pathname === '/api/subagents/toggle') {
    const body = await readJsonBody(req, undefined, lang);
    if (body.scope === 'plugin') {
      return sendJson(res, 400, {
        error: ts(lang, 'server.errors.subagentPluginToggle'),
      });
    }
    const scope = body.scope === 'project' ? 'project' : body.scope === 'global' ? 'global' : null;
    if (!scope) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.scopeGlobalOrProject') });
    }
    let agentsDir = paths.globalAgentsDir;
    if (scope === 'project') {
      const trustedProjectDir = await resolveTrustedProjectDir(paths, body.projectDir, envInfo);
      if (!trustedProjectDir) {
        return sendJson(res, 400, { error: ts(lang, 'server.errors.chooseValidProject') });
      }
      agentsDir = path.join(trustedProjectDir, '.agents', 'agents');
    }
    const result = await toggleStaticSubagent({
      agentsDir,
      agentId: body.agentId,
      enabled: Boolean(body.enabled),
    });
    broadcastChange();
    return sendJson(res, 200, { ok: true, scope, ...result });
  }

  if (req.method === 'POST' && url.pathname === '/api/subagents/model') {
    const body = await readJsonBody(req, undefined, lang);
    if (body.scope === 'plugin') {
      return sendJson(res, 400, {
        error: ts(lang, 'server.errors.subagentPluginModel'),
      });
    }
    const scope = body.scope === 'project' ? 'project' : body.scope === 'global' ? 'global' : null;
    if (!scope) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.scopeGlobalOrProject') });
    }
    let trustedProjectDir = paths.defaultProjectDir;
    let expectedAgentsBase = path.resolve(paths.globalAgentsDir);
    if (scope === 'project') {
      trustedProjectDir = await resolveTrustedProjectDir(paths, body.projectDir, envInfo);
      if (!trustedProjectDir) {
        return sendJson(res, 400, { error: ts(lang, 'server.errors.chooseValidProject') });
      }
      expectedAgentsBase = path.join(trustedProjectDir, '.agents', 'agents');
    }
    const resolvedFile = resolveUserPath(body.filePath, envInfo);
    if (
      !resolvedFile ||
      !resolvedFile.toLowerCase().endsWith('.md') ||
      !isPathInside(resolvedFile, expectedAgentsBase) ||
      !(await isInsideRealManagedRoots(resolvedFile, paths, trustedProjectDir, { envInfo }))
    ) {
      return sendJson(res, 400, {
        error: ts(lang, 'server.errors.subagentOutside'),
      });
    }
    const result = await updateSubagentModel({
      filePath: resolvedFile,
      model: body.model,
      backupDir: paths.backupDir,
    });
    broadcastChange();
    return sendJson(res, 200, { ok: true, scope, ...result });
  }

  if (req.method === 'POST' && url.pathname === '/api/project/switch') {
    const body = await readJsonBody(req, undefined, lang);
    const trustedProjectDir = await resolveTrustedProjectDir(paths, body.projectDir, envInfo);
    if (!trustedProjectDir) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.chooseValidProject') });
    }
    const [protectedSelf, prefs] = await Promise.all([
      resolveProtectedSelfIds({
        appRoot: paths.appRoot,
        pluginsDir: paths.pluginsDir,
        sidecarDir: paths.sidecarDir,
      }),
      prefsStore.get(),
    ]);
    const result = await syncProjectIsolationOnSwitch({
      nextProjectDir: trustedProjectDir,
      configJsonPath: paths.configJsonPath,
      globalSkillsDir: paths.globalSkillsDir,
      pluginsDir: paths.pluginsDir,
      backupDir: paths.backupDir,
      isolationFile: paths.isolationFile,
      protectedPluginIds: protectedSelf.pluginIds,
      appRoot: paths.appRoot,
      projectOnlyExemptions: prefs.projectOnlyExemptions || {},
    });
    if (result.changed || result.configWritten) {
      broadcastChange();
    }
    return sendJson(res, 200, { ok: true, ...result });
  }

  if (req.method === 'POST' && url.pathname === '/api/project/isolation') {
    const body = await readJsonBody(req, undefined, lang);
    const projectDir = (body.projectDir ? resolveUserPath(body.projectDir, envInfo) : '') || path.resolve(paths.defaultProjectDir);
    const [protectedSelf, prefs] = await Promise.all([
      resolveProtectedSelfIds({
        appRoot: paths.appRoot,
        pluginsDir: paths.pluginsDir,
        sidecarDir: paths.sidecarDir,
      }),
      prefsStore.get(),
    ]);
    const result = await setProjectOnlyIsolation({
      projectDir,
      enabled: Boolean(body.enabled),
      configJsonPath: paths.configJsonPath,
      globalSkillsDir: paths.globalSkillsDir,
      pluginsDir: paths.pluginsDir,
      backupDir: paths.backupDir,
      isolationFile: paths.isolationFile,
      protectedPluginIds: protectedSelf.pluginIds,
      appRoot: paths.appRoot,
      projectOnlyExemptions: prefs.projectOnlyExemptions || {},
    });
    broadcastChange();
    return sendJson(res, 200, { ok: true, ...result });
  }

  if (req.method === 'POST' && url.pathname === '/api/project-only/exemptions') {
    const body = await readJsonBody(req, undefined, lang);
    const pluginId = typeof body.pluginId === 'string' ? body.pluginId.trim() : '';
    if (!pluginId || pluginId.includes('/') || pluginId.includes('\\') || pluginId === '.' || pluginId === '..') {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.invalidPluginName') });
    }
    const keepActive = Boolean(body.keepActive);
    const protectedSelf = await resolveProtectedSelfIds({
      appRoot: paths.appRoot,
      pluginsDir: paths.pluginsDir,
      sidecarDir: paths.sidecarDir,
    });
    if (!keepActive && isProtectedSelfPlugin(pluginId, protectedSelf)) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.protectedSelf') });
    }
    const trustedProjectDir = body.projectDir
      ? await resolveTrustedProjectDir(paths, body.projectDir, envInfo)
      : null;
    const ideUiStatus = await inspectPluginIdeUiStatus(path.join(paths.pluginsDir, pluginId), pluginId);
    const overrideVal = keepActive === Boolean(ideUiStatus.isIdeUiPlugin) ? null : keepActive;
    const updated = await prefsStore.update({ projectOnlyExemptions: { [pluginId]: overrideVal } });
    const reconcile = await reconcilePluginExemptionInActiveIsolation({
      pluginId,
      keepActive,
      projectDir: trustedProjectDir,
      configJsonPath: paths.configJsonPath,
      pluginsDir: paths.pluginsDir,
      backupDir: paths.backupDir,
      isolationFile: paths.isolationFile,
      protectedPluginIds: protectedSelf.pluginIds,
      appRoot: paths.appRoot,
    });
    broadcastChange();
    return sendJson(res, 200, {
      ok: true,
      pluginId,
      keepActive,
      isIdeUiPlugin: ideUiStatus.isIdeUiPlugin,
      projectOnlyExemptions: updated.projectOnlyExemptions,
      ...reconcile,
    });
  }

  if (req.method === 'POST' && url.pathname === '/api/copy-to-project') {
    const body = await readJsonBody(req, undefined, lang);
    const projectDir = (body.projectDir ? resolveUserPath(body.projectDir, envInfo) : '') || path.resolve(paths.defaultProjectDir);
    const projects = await discoverProjects({
      projectsRegistryDir: paths.projectsRegistryDir,
      customProjectsFile: paths.customProjectsFile,
      fallbackProjectDir: paths.defaultProjectDir,
    });
    const matchedProject = projects.find((p) => pathsEqual(p.path, projectDir));
    if (!matchedProject) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.chooseFromList') });
    }
    if (!isCopyableManagedSource(body.sourcePath, paths, matchedProject.path, projects)) {
      return sendJson(res, 400, {
        error: ts(lang, 'server.errors.copyOutside'),
      });
    }
    const result = await copyItemToProject({
      sourcePath: body.sourcePath,
      kind: body.kind === 'plugin' ? 'plugin' : 'skill',
      itemId: body.itemId,
      activeProjectDir: matchedProject.path,
    });
    broadcastChange();
    return sendJson(res, 200, { ok: true, ...result });
  }

  if (req.method === 'POST' && url.pathname === '/api/move/skill') {
    const body = await readJsonBody(req, undefined, lang);
    const projectDir = (body.projectDir ? resolveUserPath(body.projectDir, envInfo) : '') || path.resolve(paths.defaultProjectDir);
    const globalDir = paths.globalSkillsDir;
    const projSkillsDir = path.join(projectDir, '.agents', 'skills');
    const fromDir = body.fromScope === 'global' ? globalDir : projSkillsDir;
    const toDir = body.toScope === 'global' ? globalDir : projSkillsDir;
    const result = await moveStandaloneSkill({
      fromDir,
      toDir,
      skillId: body.skillId,
      enabled: body.enabled !== false,
    });
    broadcastChange();
    return sendJson(res, 200, { ok: true, ...result });
  }

  if (req.method === 'POST' && url.pathname === '/api/move/plugin') {
    const body = await readJsonBody(req, undefined, lang);
    const projectDir = (body.projectDir ? resolveUserPath(body.projectDir, envInfo) : '') || path.resolve(paths.defaultProjectDir);
    const projects = await discoverProjects({
      projectsRegistryDir: paths.projectsRegistryDir,
      customProjectsFile: paths.customProjectsFile,
      fallbackProjectDir: paths.defaultProjectDir,
    });
    const matchedProject = projects.find((p) => pathsEqual(p.path, projectDir));
    if (!matchedProject) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.chooseFromList') });
    }
    const result = await movePluginScope({
      fromScope: body.fromScope,
      toScope: body.toScope,
      pluginId: body.pluginId,
      pluginsDir: paths.pluginsDir,
      projectDir: matchedProject.path,
      configJsonPath: paths.configJsonPath,
      backupDir: paths.backupDir,
      enabled: body.enabled !== false,
      appRoot: paths.appRoot,
    });
    broadcastChange();
    return sendJson(res, 200, { ok: true, ...result });
  }

  return false;
}
