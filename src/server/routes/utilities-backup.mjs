import fs from 'node:fs/promises';
import path from 'node:path';
import { isPathInside, pathsEqual } from '../environment.mjs';
import {
  connectWithPat,
  disconnectGithubBackup,
  getGithubBackupStatus,
  listGithubBackups,
  pollDeviceFlow,
  pushBackupToGithub,
  restoreGithubBackup,
  startDeviceFlow,
} from '../github-backup.mjs';
import { ts } from '../i18n-server.mjs';
import { launchFileManager, resolveOpenFolderTarget } from '../open-folder.mjs';
import { isProtectedSelfPlugin, resolveProtectedSelfIds } from '../self-protection.mjs';
import { listTrash, moveToTrash, openTrashInExplorer, restoreFromTrash } from '../trash.mjs';
import {
  createLocalArchive,
  exportSnapshot,
  importSnapshot,
  listLocalArchives,
  migrateManualSetup,
  previewSnapshotImport,
  restoreLocalArchive,
} from '../utilities.mjs';
import { getRequestLang, isAllowedManagedPath, readJsonBody, resolveTrustedProjectDir, resolveUserPath, sendJson } from './shared.mjs';

export async function handleUtilitiesBackupRoutes(req, res, url, paths, ctx) {
  const { options, envInfo, broadcastChange } = ctx;
  const lang = await getRequestLang(ctx, req, url);

  if (req.method === 'GET' && url.pathname === '/api/utilities/export') {
    const trustedProjectDir = await resolveTrustedProjectDir(
      paths,
      url.searchParams.get('projectDir'),
      envInfo
    );
    if (!trustedProjectDir) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.chooseValidProject') });
    }
    const snapshot = await exportSnapshot({ paths, projectDir: trustedProjectDir });
    return sendJson(res, 200, { ok: true, snapshot });
  }

  if (req.method === 'POST' && url.pathname === '/api/utilities/import/preview') {
    const body = await readJsonBody(req, undefined, lang);
    const trustedProjectDir = await resolveTrustedProjectDir(paths, body.projectDir, envInfo);
    if (!trustedProjectDir) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.chooseValidProject') });
    }
    const preview = await previewSnapshotImport({
      snapshot: body.snapshot,
      paths,
      projectDir: trustedProjectDir,
    });
    return sendJson(res, 200, preview);
  }

  if (req.method === 'POST' && url.pathname === '/api/utilities/import/apply') {
    const body = await readJsonBody(req, undefined, lang);
    const trustedProjectDir = await resolveTrustedProjectDir(paths, body.projectDir, envInfo);
    if (!trustedProjectDir) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.chooseValidProject') });
    }
    const result = await importSnapshot({
      snapshot: body.snapshot,
      paths,
      projectDir: trustedProjectDir,
      createSafetyArchive: body.createSafetyArchive !== false,
    });
    broadcastChange();
    return sendJson(res, 200, result);
  }

  if (req.method === 'POST' && url.pathname === '/api/utilities/migrate') {
    const body = await readJsonBody(req, undefined, lang);
    const trustedProjectDir = await resolveTrustedProjectDir(paths, body.projectDir, envInfo);
    if (!trustedProjectDir) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.chooseValidProject') });
    }
    const result = await migrateManualSetup({ paths, projectDir: trustedProjectDir });
    broadcastChange();
    return sendJson(res, 200, result);
  }

  if (req.method === 'GET' && url.pathname === '/api/utilities/archives') {
    const archives = await listLocalArchives({ archivesDir: paths.archivesDir });
    return sendJson(res, 200, { ok: true, archives });
  }

  if (req.method === 'POST' && url.pathname === '/api/utilities/archives/create') {
    const body = await readJsonBody(req, undefined, lang);
    const trustedProjectDir = await resolveTrustedProjectDir(paths, body.projectDir, envInfo);
    if (!trustedProjectDir) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.chooseValidProject') });
    }
    const result = await createLocalArchive({
      paths,
      projectDir: trustedProjectDir,
      label: body.label || ts(lang, 'utilities.manualBackupLabel'),
    });
    return sendJson(res, 200, result);
  }

  if (req.method === 'POST' && url.pathname === '/api/utilities/archives/restore') {
    const body = await readJsonBody(req, undefined, lang);
    const trustedProjectDir = await resolveTrustedProjectDir(paths, body.projectDir, envInfo);
    if (!trustedProjectDir) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.chooseValidProject') });
    }
    const result = await restoreLocalArchive({
      archiveId: body.archiveId,
      paths,
      projectDir: trustedProjectDir,
    });
    broadcastChange();
    return sendJson(res, 200, result);
  }

  if (req.method === 'GET' && url.pathname === '/api/github-backup/status') {
    const status = await getGithubBackupStatus({ authFile: paths.githubBackupAuthFile });
    return sendJson(res, 200, { ok: true, status });
  }

  if (req.method === 'POST' && url.pathname === '/api/github-backup/connect-pat') {
    const body = await readJsonBody(req, undefined, lang);
    const result = await connectWithPat({
      authFile: paths.githubBackupAuthFile,
      token: body.token,
      repo: body.repo,
      branch: body.branch || 'main',
      fetchImpl: options.fetchImpl,
    });
    return sendJson(res, 200, result);
  }

  if (req.method === 'POST' && url.pathname === '/api/github-backup/device/start') {
    const body = await readJsonBody(req, undefined, lang);
    const result = await startDeviceFlow({
      clientId: body.clientId,
      scope: body.scope || 'repo',
      fetchImpl: options.fetchImpl,
    });
    return sendJson(res, 200, result);
  }

  if (req.method === 'POST' && url.pathname === '/api/github-backup/device/poll') {
    const body = await readJsonBody(req, undefined, lang);
    const result = await pollDeviceFlow({
      authFile: paths.githubBackupAuthFile,
      clientId: body.clientId,
      deviceCode: body.deviceCode,
      repo: body.repo,
      branch: body.branch || 'main',
      fetchImpl: options.fetchImpl,
    });
    return sendJson(res, 200, result);
  }

  if (req.method === 'POST' && url.pathname === '/api/github-backup/disconnect') {
    const result = await disconnectGithubBackup({ authFile: paths.githubBackupAuthFile });
    return sendJson(res, 200, result);
  }

  if (req.method === 'POST' && url.pathname === '/api/github-backup/push') {
    const body = await readJsonBody(req, undefined, lang);
    const trustedProjectDir = await resolveTrustedProjectDir(paths, body.projectDir, envInfo);
    if (!trustedProjectDir) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.chooseValidProject') });
    }
    const result = await pushBackupToGithub({
      authFile: paths.githubBackupAuthFile,
      paths,
      projectDir: trustedProjectDir,
      label: body.label || 'GitHub backup',
      fetchImpl: options.fetchImpl,
    });
    return sendJson(res, 200, result);
  }

  if (req.method === 'GET' && url.pathname === '/api/github-backup/list') {
    const result = await listGithubBackups({
      authFile: paths.githubBackupAuthFile,
      fetchImpl: options.fetchImpl,
    });
    return sendJson(res, 200, result);
  }

  if (req.method === 'POST' && url.pathname === '/api/github-backup/restore') {
    const body = await readJsonBody(req, undefined, lang);
    const trustedProjectDir = await resolveTrustedProjectDir(paths, body.projectDir, envInfo);
    if (!trustedProjectDir) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.chooseValidProject') });
    }
    const result = await restoreGithubBackup({
      authFile: paths.githubBackupAuthFile,
      backupPath: body.backupPath,
      paths,
      projectDir: trustedProjectDir,
      fetchImpl: options.fetchImpl,
    });
    broadcastChange();
    return sendJson(res, 200, result);
  }

  if (req.method === 'GET' && url.pathname === '/api/trash') {
    const items = await listTrash(paths.trashDir);
    return sendJson(res, 200, { items, trashDir: paths.trashDir });
  }

  if (req.method === 'POST' && url.pathname === '/api/trash/delete') {
    const body = await readJsonBody(req, undefined, lang);
    const projectDir = (body.projectDir ? resolveUserPath(body.projectDir, envInfo) : '') || path.resolve(paths.defaultProjectDir);
    if (!isAllowedManagedPath(body.targetPath || '', paths, projectDir)) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.trashOutside') });
    }
    const protectedSelf = await resolveProtectedSelfIds({
      appRoot: paths.appRoot,
      pluginsDir: paths.pluginsDir,
      sidecarDir: paths.sidecarDir,
    });
    const resolvedTarget = path.resolve(body.targetPath || '');
    const realTarget = await fs.realpath(resolvedTarget).catch(() => resolvedTarget);
    const pluginsRoot = path.resolve(paths.pluginsDir);
    const isSelfPluginEntry =
      pathsEqual(realTarget, protectedSelf.realAppRoot) ||
      (isPathInside(resolvedTarget, pluginsRoot) &&
        isProtectedSelfPlugin(path.basename(resolvedTarget), protectedSelf));
    if (isSelfPluginEntry) {
      return sendJson(res, 400, { error: ts(lang, 'server.errors.protectedSelf') });
    }
    const entry = await moveToTrash({
      targetPath: body.targetPath,
      trashDir: paths.trashDir,
      label: body.label,
      kind: body.kind,
    });
    broadcastChange();
    return sendJson(res, 200, { ok: true, entry });
  }

  if (req.method === 'POST' && url.pathname === '/api/trash/restore') {
    const body = await readJsonBody(req, undefined, lang);
    const result = await restoreFromTrash({ trashDir: paths.trashDir, trashId: body.trashId });
    broadcastChange();
    return sendJson(res, 200, { ok: true, ...result });
  }

  if (req.method === 'POST' && url.pathname === '/api/trash/open-explorer') {
    const result = await openTrashInExplorer(paths.trashDir);
    return sendJson(res, 200, { ok: true, ...result });
  }

  if (req.method === 'POST' && url.pathname === '/api/open-folder') {
    const body = await readJsonBody(req, undefined, lang);
    const resolved = await resolveOpenFolderTarget({
      targetPath: body.targetPath,
      scope: body.scope,
      type: body.type,
      projectDir: body.projectDir,
      paths,
      envInfo,
      lang,
    });
    if (!resolved.ok) {
      return sendJson(res, resolved.status || 400, { error: resolved.error });
    }
    const launched = await launchFileManager(resolved.dirPath, {
      lang,
      openFolderImpl: options?.openFolderImpl,
    });
    if (!launched.ok) {
      return sendJson(res, launched.status || 500, { error: launched.error });
    }
    return sendJson(res, 200, { ok: true, openedPath: launched.openedPath });
  }

  if (req.method === 'POST' && url.pathname === '/api/self-uninstall') {
    const body = await readJsonBody(req, undefined, lang);
    if (body?.confirmed !== true || body?.confirmText !== 'UNINSTALL') {
      return sendJson(res, 400, {
        error: ts(lang, 'server.errors.uninstallConfirm'),
      });
    }
    const sidecarsRoot = path.resolve(paths.configDir, 'sidecars');
    const resolvedSidecar = path.resolve(paths.sidecarDir);
    if (!isPathInside(resolvedSidecar, sidecarsRoot)) {
      return sendJson(res, 400, {
        error: ts(lang, 'server.errors.sidecarOutside'),
      });
    }
    const exists = await fs
      .access(resolvedSidecar)
      .then(() => true)
      .catch(() => false);
    if (!exists) {
      return sendJson(res, 200, {
        ok: true,
        alreadyRemoved: true,
        message: ts(lang, 'server.uninstall.alreadyRemoved'),
      });
    }
    const entry = await moveToTrash({
      targetPath: resolvedSidecar,
      trashDir: paths.trashDir,
      label: 'kt08-skills-manager (Sidecar Registration)',
      kind: 'sidecar',
    });
    return sendJson(res, 200, {
      ok: true,
      alreadyRemoved: false,
      entry,
      message: ts(lang, 'server.uninstall.movedToTrash'),
    });
  }

  return false;
}
