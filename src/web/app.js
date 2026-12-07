import { askAiRegistry, docsTargetRegistry, els, state } from './core/state.js';
import { fetchWithTimeout, postJson } from './core/api.js';
import { beginScrollLock, escapeHtml, restoreScrollState, setupTooltips, showToast, tr } from './core/ui-utils.js';
import {
  loadChatHealth,
  loadDetectedAgents,
  loadEnv,
  loadProjectRecommendations,
  readHostWorkspaceUris,
  renderShellChrome,
  renderStartupError,
  samePathUi,
  updateProjectAutoHint,
  wireProjectSwitcherControls,
} from './core/workspace.js';
import {
  applyTheme,
  applyUiMode,
  initTheme,
  renderSettingsControlCenter,
  wireSettingsModal,
} from './modals/settings-modal.js';
import { initAppModals } from './modals/app-modals.js';
import {
  renderManageBudgetStrip,
  renderTagAndPresetControls,
  updateFilterButtonBadge,
  wireManageBarControls,
} from './views/manage-controls.js';
import { renderManageView } from './views/manage-view.js';
import { renderSetupView } from './views/setup-view.js';
import { renderUtilitiesTabView } from './views/utilities-view.js';
import { renderTrashDrawer } from './components/trash-drawer.js';
import { renderBasicsGuide, wireBasicsGuideHandlers } from './components/basics-guide.js';
import { renderHealthView } from './components/health-view.js';
import { renderMcpView, wireMcpViewHandlers } from './components/mcp-view.js';
import { rerenderDocsDrawerIfOpen } from './components/docs-drawer.js';
import {
  applyStaticTranslations,
  getCurrentLocale,
  hasLoadedBasicsLocale,
  hasLoadedLocale,
  loadBasicsLocale,
  loadLocale,
} from './components/i18n.js';

let installModalRef = null;
let smartSetupModalRef = null;

function render({ preserveScroll = true } = {}) {
  if (!state.scan) return;
  const releaseScrollLock = beginScrollLock(els.contentArea, preserveScroll);

  askAiRegistry.clear();
  docsTargetRegistry.clear();
  const { activePaths, summary, preferences, learnedCount } = state.scan;
  const isAdvanced = (preferences?.uiMode || 'simple') === 'advanced';

  applyStaticTranslations(document);
  renderShellChrome({
    scan: state.scan,
    isAdvanced,
    installModal: installModalRef,
    applyThemeFn: applyTheme,
    applyUiModeFn: applyUiMode,
    onSwitchView: switchView,
  });
  renderSettingsControlCenter({ onReload: () => loadScan() });
  renderTagAndPresetControls({ onRender: render });
  updateFilterButtonBadge();
  renderManageBudgetStrip();

  if (state.view === 'basics') {
    const activeLang = getCurrentLocale();
    if (!hasLoadedBasicsLocale(activeLang)) {
      loadBasicsLocale(activeLang)
        .then(() => {
          if (state.view === 'basics') render({ preserveScroll: true });
        })
        .catch(() => {});
    }
    const totalLearnables = summary.totalPlugins + summary.bundledSkills + summary.globalSkills + summary.projectSkills;
    els.contentArea.innerHTML = renderBasicsGuide(learnedCount || 0, totalLearnables, state.basicsSection, { showBack: true });
    wireBasicsGuideHandlers({
      containerEl: els.contentArea,
      popoverEl: els.askAiPopover,
      onBack: () => switchView(state.previousView && state.previousView !== 'basics' ? state.previousView : 'manage'),
      onSectionChange: (sec) => {
        state.basicsSection = sec || 'level1';
      },
      onToast: showToast,
    });
    releaseScrollLock();
    return;
  }

  if (state.view === 'setup' || state.view === 'rules') {
    renderSetupView({
      isAdvanced,
      onReload: () => loadScan(),
      onRender: render,
      onLoadProjectRecommendations: loadProjectRecommendations,
      onDone: releaseScrollLock,
    });
    return;
  }

  if (state.view === 'utilities') {
    renderUtilitiesTabView({
      onReload: () => loadScan(),
      onLoadDetectedAgents: loadDetectedAgents,
      onDone: releaseScrollLock,
    });
    return;
  }

  if (state.view === 'dashboard' || state.view === 'health') {
    renderHealthView({
      containerEl: els.contentArea,
      scan: state.scan,
      projectDir: activePaths.activeProjectDir,
      chatHealth: state.chatHealth,
      selectedChatSessionId: state.selectedChatSessionId || '',
      chatCheckinState: state.chatCheckinState,
      updatesState: state.updatesState,
      popoverEl: els.askAiPopover,
      onOpenUpdates: () => installModalRef?.open('updates'),
      onChatLiveUpdated: (nextLive) => {
        state.chatHealth = nextLive;
        if (nextLive?.live?.sessionId) {
          state.selectedChatSessionId = nextLive.live.sessionId;
        }
      },
      onChatSessionSelected: (nextId) => {
        state.selectedChatSessionId = nextId || null;
        state.chatCheckinState = null;
      },
      onCheckInResult: (next) => {
        state.chatCheckinState = next;
      },
      onResolved: () => loadScan(),
      onGithubRefreshed: () => loadScan(),
      onOpenRules: (rulePath) => {
        state.selectedRulePath = rulePath || '';
        state.setupSubtab = 'rules';
        switchView('setup');
      },
      onToast: showToast,
    });
    releaseScrollLock();
    return;
  }

  renderManageView({
    isAdvanced,
    renderMcpHtml: renderMcpView,
    wireMcpHandlers: wireMcpViewHandlers,
    onReload: () => loadScan(),
    onRender: render,
    onSwitchView: switchView,
    onRefreshTrash: refreshTrash,
  });
  releaseScrollLock();
}

function switchView(view) {
  const normalized = view === 'dashboard' ? 'health' : view === 'rules' ? 'setup' : view;
  if (normalized === 'basics' && state.view === 'basics') {
    state.basicsSection = 'level1';
    render({ preserveScroll: false });
    restoreScrollState({ y: 0 });
    return;
  }
  const changed = state.view !== normalized;
  if (state.view && changed) {
    state.previousView = state.view;
  }
  state.view = normalized;
  els.navTabs.forEach((tab) => tab.classList.toggle('active', tab.dataset.view === normalized));
  if (normalized === 'basics' && !hasLoadedBasicsLocale(getCurrentLocale())) {
    loadBasicsLocale(getCurrentLocale())
      .then(() => {
        if (state.view === 'basics') render({ preserveScroll: true });
      })
      .catch(() => {});
  }
  if (normalized === 'health') {
    loadChatHealth({ onRender: render });
  }
  render({ preserveScroll: !changed });
  if (changed) restoreScrollState({ y: 0 });
}

async function switchActiveProject(nextProjectDir, { userSelected = false } = {}) {
  if (!nextProjectDir) return false;
  const seq = ++state.projectSwitchSeq;
  state.projectSwitchInFlight = true;
  if (userSelected) {
    state.userPinnedProject = true;
  }
  state.selectedProjectDir = nextProjectDir;
  state.browseProjectData = null;
  state.selectedChatSessionId = null;
  state.chatCheckinState = null;
  try {
    const sw = await postJson('./api/project/switch', { projectDir: nextProjectDir });
    if (seq !== state.projectSwitchSeq) return false;
    if (typeof sw?.projectOnly === 'boolean') {
      if (els.projectOnlyToggle) els.projectOnlyToggle.checked = sw.projectOnly;
      els.projectOnlyNotice?.classList.toggle('hidden', !sw.projectOnly);
    }
    await loadScan(nextProjectDir);
    if (seq === state.projectSwitchSeq) {
      updateProjectAutoHint();
    }
    return true;
  } finally {
    if (seq === state.projectSwitchSeq) {
      state.projectSwitchInFlight = false;
    }
  }
}

async function syncCurrentWorkspace({ silent = true, force = false, urisOverride = null, initialLoad = false } = {}) {
  state.lastWorkspaceSyncAt = Date.now();
  try {
    const uris = Array.isArray(urisOverride) ? urisOverride : await readHostWorkspaceUris();
    const params = new URLSearchParams();
    for (const u of uris) {
      if (u) params.append('workspaceUri', u);
    }
    const convId = typeof window !== 'undefined' ? window.sidecar?.conversationId : '';
    if (convId) params.set('conversationId', convId);
    const qs = params.toString() ? `?${params.toString()}` : '';
    const r = await fetchWithTimeout(`./api/workspace/current${qs}`, {}, 4000);
    if (r.ok) {
      const data = await r.json();
      const ws = data?.workspace;
      if (ws?.path) {
        state.detectedWorkspacePath = ws.path;
        state.detectedWorkspaceSource = ws.source || null;
        if (force) state.userPinnedProject = false;
        const canAutoSwitch = force || (initialLoad && !state.userPinnedProject);
        const shouldSwitch = canAutoSwitch && !samePathUi(ws.path, state.selectedProjectDir);
        if (shouldSwitch) {
          await switchActiveProject(ws.path, { userSelected: false });
          if (!silent) showToast(tr('toast.syncedProject', 'Synced to project: {name}', { name: ws.name }));
          return true;
        }
        updateProjectAutoHint();
        if (initialLoad && !state.scan) {
          await loadScan(state.selectedProjectDir);
          return true;
        }
        if (!silent) showToast(tr('toast.alreadySynced', 'Already synced to {name}.', { name: ws.name }));
        return false;
      }
    }
  } catch {
    // Fall back to regular loadScan on initialLoad
  }
  if (initialLoad && !state.scan) {
    await loadScan();
  }
  return false;
}

async function refreshTrash() {
  await renderTrashDrawer({
    listEl: els.trashList,
    countBadgeEl: els.trashCountBadge,
    onRestored: () => loadScan(),
    onToast: showToast,
  });
}

async function loadScan(projectDir = state.selectedProjectDir) {
  const qs = projectDir ? `?projectDir=${encodeURIComponent(projectDir)}` : '';
  const res = await fetchWithTimeout(`./api/scan${qs}`, {}, 12000);
  let data = null;
  try {
    data = await res.json();
  } catch {
    throw new Error(tr('errors.scanUnexpected', 'Received an unexpected response while scanning your folders.'));
  }
  if (!res.ok || !data || typeof data !== 'object') {
    throw new Error(data?.error || tr('errors.scanFailed', 'Could not scan your folders.'));
  }
  state.scan = data;
  state.selectedProjectDir = data.activePaths.activeProjectDir;
  const preferredLang = data.preferences?.language || 'en';
  if (preferredLang !== getCurrentLocale() || !hasLoadedLocale()) {
    try {
      await loadLocale(preferredLang);
      if (state.view === 'basics') {
        await loadBasicsLocale(preferredLang);
      }
      applyStaticTranslations(document);
      installModalRef?.rerender?.();
      smartSetupModalRef?.rerender?.();
    } catch {
      // Keep English fallback
    }
  } else if (state.view === 'basics' && !hasLoadedBasicsLocale(preferredLang)) {
    await loadBasicsLocale(preferredLang);
  }
  if (data.projectRecommendations) {
    state.projectRecommenderData = data.projectRecommendations;
  } else {
    await loadProjectRecommendations(state.selectedProjectDir);
  }
  await loadDetectedAgents(state.selectedProjectDir);
  if (state.view === 'dashboard' || state.view === 'health') {
    loadChatHealth({ onRender: render });
  }
  render();
}

const modals = initAppModals({
  onReload: (dir) => loadScan(dir),
  onRender: render,
  onRefreshRecommendations: loadProjectRecommendations,
});
installModalRef = modals.installModal;
smartSetupModalRef = modals.smartSetupModal;

wireSettingsModal({
  onReload: (dir) => loadScan(dir),
  onRender: render,
  onSwitchView: switchView,
  onSwitchProject: switchActiveProject,
  onRefreshTrash: refreshTrash,
  onLanguageChanged: async () => {
    if (state.view === 'basics') {
      await loadBasicsLocale(getCurrentLocale());
    }
    installModalRef?.rerender?.();
    smartSetupModalRef?.rerender?.();
    rerenderDocsDrawerIfOpen(els.docsDrawer);
    render();
    await Promise.allSettled([refreshTrash(), loadScan()]);
    installModalRef?.rerender?.();
    smartSetupModalRef?.rerender?.();
  },
});

wireManageBarControls({
  onReload: () => loadScan(),
  onRender: render,
  onSwitchView: switchView,
});

wireProjectSwitcherControls({
  onSwitchProject: switchActiveProject,
  onSyncWorkspace: syncCurrentWorkspace,
});

els.navTabs.forEach((tab) => {
  tab.addEventListener('click', () => switchView(tab.dataset.view));
});

setupTooltips(() => state.scan?.preferences?.tooltipsEnabled !== false);

const isEmbeddedSidecar = Boolean(
  window.__AGY_IS_REMOTE_SIDECAR__ ||
    window.__AGY_SIDECAR_TOKEN__ ||
    window.location?.protocol === 'blob:' ||
    (typeof window !== 'undefined' && window.parent && window.parent !== window)
);

if (isEmbeddedSidecar) {
  let lastChangeSeq = null;
  let changePollInFlight = false;
  let lastPollAt = 0;

  const pollChangeSeq = async () => {
    if (document.visibilityState === 'hidden' || changePollInFlight) return;
    changePollInFlight = true;
    lastPollAt = Date.now();
    try {
      const res = await fetchWithTimeout('./api/change-seq', {}, 4000);
      if (!res.ok) return;
      const data = await res.json();
      if (typeof data?.seq !== 'number') return;
      if (lastChangeSeq === null) {
        lastChangeSeq = data.seq;
      } else if (data.seq > lastChangeSeq) {
        lastChangeSeq = data.seq;
        if (!state.projectSwitchInFlight) {
          loadScan().catch(() => {});
        }
      }
    } catch {
      // Ignore transient poll errors
    } finally {
      changePollInFlight = false;
    }
  };

  const pollTimer = typeof setInterval === 'function' ? setInterval(pollChangeSeq, 4000) : null;
  const onVisibilityOrFocus = () => {
    if (document.visibilityState !== 'hidden' && Date.now() - lastPollAt > 1500) pollChangeSeq();
  };
  document.addEventListener?.('visibilitychange', onVisibilityOrFocus);
  window.addEventListener?.('focus', onVisibilityOrFocus);

  const stopPolling = () => {
    if (pollTimer !== null && typeof clearInterval === 'function') clearInterval(pollTimer);
    document.removeEventListener?.('visibilitychange', onVisibilityOrFocus);
    window.removeEventListener?.('focus', onVisibilityOrFocus);
  };
  window.addEventListener?.('pagehide', stopPolling);
  window.addEventListener?.('beforeunload', stopPolling);
  window.addEventListener?.('unload', stopPolling);
} else if (typeof EventSource === 'function') {
  try {
    const eventsUrl =
      typeof window.__AGY_RESOLVE_URL__ === 'function'
        ? window.__AGY_RESOLVE_URL__('./api/events')
        : './api/events';
    const es = new EventSource(eventsUrl);
    es.addEventListener('changed', () => {
      loadScan().catch(() => {});
    });
    const closeEventSource = () => {
      try {
        es.close();
      } catch {
        // Ignore close errors
      }
    };
    window.addEventListener('pagehide', closeEventSource);
    window.addEventListener('beforeunload', closeEventSource);
    window.addEventListener('unload', closeEventSource);
  } catch {
    // Ignore if SSE unavailable
  }
}

async function bootstrapStartup() {
  if (els.contentArea && !state.scan) {
    els.contentArea.innerHTML = `<div class="loading-box">${escapeHtml(tr('app.loading', 'Scanning your Antigravity folders...'))}</div>`;
  }
  const envPromise = loadEnv();
  const trashPromise = refreshTrash().catch(() => {});
  try {
    await syncCurrentWorkspace({ silent: true, force: true, initialLoad: true });
  } catch (err) {
    renderStartupError(err, bootstrapStartup);
  } finally {
    await Promise.allSettled([envPromise, trashPromise]);
  }
}

if (typeof window !== 'undefined' && typeof window.sidecar?.onWorkspaceChange === 'function') {
  window.sidecar.onWorkspaceChange((uris) => {
    state.hostWorkspaceUris = Array.isArray(uris) ? uris.filter(Boolean) : [];
    updateProjectAutoHint();
  });
}

initTheme();
renderSettingsControlCenter({ onReload: () => loadScan() });
bootstrapStartup();
