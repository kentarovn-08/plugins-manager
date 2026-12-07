import { els, state } from './state.js';
import { fetchWithTimeout, postJson } from './api.js';
import { escapeHtml, renderEnvironmentBadge, showToast, tr } from './ui-utils.js';

export function updateViewSubtitle(isAdvanced) {
  if (!els.viewSubtitle) return;
  const view = state.view;
  if (view === 'health' || view === 'dashboard') {
    els.viewSubtitle.textContent = tr(
      'subtitle.health',
      'Check token budget, fix conflicts/duplicates & inspect chat health.'
    );
  } else if (view === 'setup' || view === 'rules') {
    els.viewSubtitle.textContent = isAdvanced
      ? tr('subtitle.setupAdvanced', 'Edit project rules, .md files & safety permissions.')
      : tr('subtitle.setupSimple', 'Edit project rules & .md starter files.');
  } else if (view === 'utilities') {
    els.viewSubtitle.textContent = tr('subtitle.utilities', 'Multi-agent sync, CLI, backups & migration.');
  } else if (view === 'basics') {
    els.viewSubtitle.textContent = tr(
      'subtitle.basics',
      'Plain-English guides, copy-paste prompts & command reference.'
    );
  } else {
    els.viewSubtitle.textContent = tr(
      'subtitle.manage',
      'Turn plugins, skills & MCPs On/Off for this project.'
    );
  }
}

export function samePathUi(a, b) {
  const norm = (p) => {
    const s = String(p ?? '').trim();
    if (!s) return '';
    if (/^[A-Za-z]:(?:[\\/]|$)/.test(s)) {
      const slashes = s.replace(/\//g, '\\');
      const trimmed = slashes.length > 3 ? slashes.replace(/\\+$/, '') : slashes;
      return trimmed.toLowerCase();
    }
    return s.length > 1 ? s.replace(/\/+$/, '') : s;
  };
  const na = norm(a);
  const nb = norm(b);
  return Boolean(na && nb && na === nb);
}

export function updateProjectAutoHint() {
  if (!els.projectAutoHint) return;
  const isAuto = Boolean(
    state.detectedWorkspacePath &&
      state.selectedProjectDir &&
      samePathUi(state.detectedWorkspacePath, state.selectedProjectDir)
  );
  els.projectAutoHint.classList.toggle('hidden', !isAuto);
}

export function renderShellChrome({
  scan,
  isAdvanced,
  installModal,
  applyThemeFn,
  applyUiModeFn,
  onSwitchView,
  onReload,
  onRender,
}) {
  const {
    isSandboxMode,
    activePaths,
    projects,
    newCount,
    preferences,
    projectOnly,
  } = scan;

  els.sandboxBanner?.classList.toggle('hidden', !isSandboxMode);
  renderEnvironmentBadge(scan.environment);
  applyUiModeFn(preferences?.uiMode || 'simple', { onSwitchView });
  if (els.languageSelect && preferences?.language) {
    els.languageSelect.value = preferences.language;
  }
  applyThemeFn(state.themePref || preferences?.theme || 'dark');
  updateViewSubtitle(isAdvanced);

  els.globalPathText.textContent = activePaths.geminiDir;
  els.projectPathText.textContent = activePaths.activeProjectDir;
  if (els.globalDefaultHint && activePaths.recommendedGeminiDir) {
    els.globalDefaultHint.textContent = tr('settings.recommendedDefault', 'Recommended default: {path}', {
      path: activePaths.recommendedGeminiDir,
    });
  }
  if (els.projectDefaultHint && activePaths.recommendedProjectDir) {
    els.projectDefaultHint.textContent = tr('settings.recommendedDefault', 'Recommended default: {path}', {
      path: activePaths.recommendedProjectDir,
    });
  }
  installModal?.setProjectDir(activePaths.activeProjectDir);
  els.tooltipsPrefToggle.checked = preferences?.tooltipsEnabled !== false;
  els.projectOnlyToggle.checked = Boolean(projectOnly);
  els.projectOnlyNotice?.classList.toggle('hidden', !projectOnly);
  els.groupBySelect.value = state.groupBy;
  els.globalOnlyFilterRow?.classList.toggle('hidden', state.scope !== 'global');
  if (els.hideInstalledInProjectToggle) {
    els.hideInstalledInProjectToggle.checked = Boolean(state.hideInstalledInProject);
  }

  const browseSel = document.getElementById('browseProjectSelect') || els.browseProjectSelect;
  const browseBtn = document.getElementById('browseProjectLoadBtn') || els.browseProjectLoadBtn;
  const otherProjects = projects.filter((p) => !samePathUi(p.path, activePaths.activeProjectDir) && p.exists);
  if (browseSel && browseBtn) {
    if (otherProjects.length === 0) {
      browseSel.innerHTML = `<option value="">${escapeHtml(tr('install.noOtherProjects', 'No other projects added yet'))}</option>`;
      browseSel.disabled = true;
      browseBtn.disabled = true;
    } else {
      const prevBrowse = browseSel.value;
      browseSel.innerHTML = otherProjects
        .map(
          (p) =>
            `<option value="${escapeHtml(p.path)}" ${samePathUi(p.path, prevBrowse) ? 'selected' : ''}>${escapeHtml(p.name)}</option>`
        )
        .join('');
      browseSel.disabled = false;
      browseBtn.disabled = false;
    }
  }

  if (newCount > 0) {
    els.newBannerText.textContent =
      newCount === 1
        ? tr('manage.newItemsOne', '1 new item detected in your folders.')
        : tr('manage.newItemsMany', '{count} new items detected in your folders.', { count: newCount });
    els.newBanner.classList.remove('hidden');
  } else {
    els.newBanner.classList.add('hidden');
  }

  const showWelcome = !(preferences?.welcomeDismissed || state.welcomeDismissedLocal);
  els.welcomeStrip?.classList.toggle('hidden', !showWelcome);

  const movedSuffix = tr('switcher.folderMovedSuffix', ' (folder moved)');
  const addFolderOption = tr('switcher.addFolderOption', '+ Add Folder...');
  els.projectSelect.innerHTML =
    projects
      .map(
        (p) =>
          `<option value="${escapeHtml(p.path)}" ${
            samePathUi(p.path, activePaths.activeProjectDir) ? 'selected' : ''
          }>${escapeHtml(p.name)}${p.exists ? '' : escapeHtml(movedSuffix)}</option>`
      )
      .join('') + `<option value="__add__">${escapeHtml(addFolderOption)}</option>`;
  updateProjectAutoHint();

  els.manageTopStack?.classList.toggle('hidden', state.view !== 'manage');
  void onReload;
  void onRender;
}

export async function loadEnv() {
  try {
    const r = await fetchWithTimeout('./api/env', {}, 5000);
    if (!r.ok) throw new Error(`Environment check returned HTTP ${r.status}`);
    const data = await r.json();
    if (data?.environment) {
      renderEnvironmentBadge(data.environment);
    }
    return data;
  } catch {
    const checkingText = tr('app.checkingEnv', 'Checking env...');
    if (els.envBadge && (els.envBadge.textContent === 'Checking env...' || els.envBadge.textContent === checkingText)) {
      els.envBadge.textContent = tr('app.envOffline', 'Offline');
      els.envBadge.className = 'badge badge-off';
    }
    return null;
  }
}

export async function loadChatHealth({ projectDir = state.selectedProjectDir, sessionId = state.selectedChatSessionId, onRender } = {}) {
  try {
    const params = new URLSearchParams();
    if (projectDir) params.set('projectDir', projectDir);
    if (sessionId) params.set('sessionId', sessionId);
    const qs = params.toString() ? `?${params.toString()}` : '';
    const r = await fetchWithTimeout(`./api/chat-health${qs}`, {}, 5000);
    if (!r.ok) return;
    state.chatHealth = await r.json();
    if (state.chatHealth?.live?.sessionId) {
      state.selectedChatSessionId = state.chatHealth.live.sessionId;
    }
    if (state.view === 'dashboard' || state.view === 'health') {
      onRender?.({ preserveScroll: true });
    }
  } catch {
    // Silent fallback — Quick Chat Check-In still works offline
  }
}

export async function readHostWorkspaceUris({ timeoutMs = 400 } = {}) {
  const results = [];
  if (Array.isArray(state.hostWorkspaceUris) && state.hostWorkspaceUris.length > 0) {
    results.push(...state.hostWorkspaceUris);
  }
  try {
    const params = new URLSearchParams(window.location?.search || '');
    for (const key of ['workspaceUri', 'workspace']) {
      for (const val of params.getAll(key)) {
        if (val) results.push(val);
      }
    }
  } catch {
    // Ignore URL parse errors
  }
  if (typeof window !== 'undefined' && typeof window.sidecar?.getWorkspaceUris === 'function') {
    try {
      const hostUris = await Promise.race([
        window.sidecar.getWorkspaceUris(),
        new Promise((resolve) => setTimeout(() => resolve([]), timeoutMs)),
      ]);
      if (Array.isArray(hostUris) && hostUris.length > 0) {
        state.hostWorkspaceUris = hostUris.filter(Boolean);
        results.unshift(...state.hostWorkspaceUris);
      }
    } catch {
      // Ignore host workspace query failure
    }
  }
  return Array.from(new Set(results.filter(Boolean)));
}

export async function loadProjectRecommendations(projectDir = state.selectedProjectDir, projectType = null) {
  try {
    const params = new URLSearchParams();
    if (projectDir) params.set('projectDir', projectDir);
    if (projectType) params.set('projectType', projectType);
    const qs = params.toString() ? `?${params.toString()}` : '';
    const r = await fetchWithTimeout(`./api/project-recommendations${qs}`, {}, 6000);
    if (r.ok) {
      state.projectRecommenderData = await r.json();
    }
  } catch {
    // Best-effort offline scan
  }
}

export async function loadDetectedAgents(projectDir = state.selectedProjectDir) {
  try {
    const qs = projectDir ? `?projectDir=${encodeURIComponent(projectDir)}` : '';
    const r = await fetchWithTimeout(`./api/agents${qs}`, {}, 5000);
    if (r.ok) {
      state.agentsData = await r.json();
    }
  } catch {
    // Best-effort offline scan
  }
}

export function wireProjectSwitcherControls({ onSwitchProject, onSyncWorkspace }) {
  els.projectSelect?.addEventListener('change', async (e) => {
    if (e.target.value === '__add__') {
      e.target.value = state.selectedProjectDir || '';
      els.addProjectDrawer?.classList.remove('hidden');
      if (els.addProjectMsg) els.addProjectMsg.textContent = '';
      els.customProjectPath?.focus?.();
      return;
    }
    try {
      await onSwitchProject(e.target.value, { userSelected: true });
      showToast(tr('toast.switchedProject', 'Switched active project.'));
    } catch (err) {
      if (state.selectedProjectDir) e.target.value = state.selectedProjectDir;
      showToast(err?.message || tr('toast.switchProjectFailed', 'Could not switch project.'));
    }
  });

  els.syncProjectBtn?.addEventListener('click', async () => {
    if (!els.syncProjectBtn) return;
    els.syncProjectBtn.disabled = true;
    try {
      await onSyncWorkspace({ silent: false, force: true });
    } finally {
      els.syncProjectBtn.disabled = false;
    }
  });

  els.addProjectBtn?.addEventListener('click', () => {
    els.addProjectDrawer?.classList.toggle('hidden');
    if (els.addProjectMsg) els.addProjectMsg.textContent = '';
  });

  els.cancelProjectBtn?.addEventListener('click', () => {
    els.addProjectDrawer?.classList.add('hidden');
  });

  els.saveProjectBtn?.addEventListener('click', async () => {
    const folderPath = els.customProjectPath.value.trim();
    if (!folderPath) {
      els.addProjectMsg.textContent = tr('toast.pasteFolderFirst', 'Please paste a folder path first.');
      return;
    }
    try {
      const data = await postJson('./api/projects', { path: folderPath });
      els.customProjectPath.value = '';
      els.addProjectDrawer.classList.add('hidden');
      await onSwitchProject(data.addedPath, { userSelected: true });
      showToast(tr('toast.addedProjectFolder', 'Added project folder.'));
    } catch (err) {
      els.addProjectMsg.textContent = err.message;
    }
  });
}

export function renderStartupError(err, onRetry) {
  const checkingText = tr('app.checkingEnv', 'Checking env...');
  if (els.envBadge && (els.envBadge.textContent === 'Checking env...' || els.envBadge.textContent === checkingText)) {
    els.envBadge.textContent = tr('app.envConnectionIssue', 'Connection issue');
    els.envBadge.className = 'badge badge-off';
  }
  if (!els.contentArea) return;
  const detail = escapeHtml(err?.message || tr('app.startupErrorDetail', 'Could not reach the local Antigravity manager server.'));
  els.contentArea.innerHTML = `
    <div class="empty-state" role="alert">
      <strong>${escapeHtml(tr('app.startupErrorTitle', 'Could not load your Antigravity folders'))}</strong>
      <p class="helper-text">${detail}</p>
      <div class="card-actions">
        <button id="retryStartupBtn" class="primary-btn" type="button">${escapeHtml(tr('app.retry', 'Retry'))}</button>
      </div>
    </div>
  `;
  document.getElementById('retryStartupBtn')?.addEventListener('click', () => onRetry?.());
}
