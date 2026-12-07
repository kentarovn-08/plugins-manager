export const state = {
  scan: null,
  projectRecommenderData: null,
  projectRecommenderOpen: false,
  selectedProjectDir: '',
  selectedRulePath: '',
  view: 'manage',
  previousView: 'manage',
  setupSubtab: 'rules',
  basicsSection: 'level1',
  themePref: 'dark',
  hostPreferredTheme: 'dark',
  welcomeDismissedLocal: false,
  hiddenDrawerOpen: false,
  scope: 'all',
  filterType: 'all',
  filterGroup: 'all',
  filterTier: 'all',
  filterTag: 'all',
  groupBy: 'location',
  hideInstalledInProject: false,
  query: '',
  openTagAssignerKey: null,
  hiddenTrayOpen: false,
  tagManagerOpen: false,
  savePresetOpen: false,
  expandedDescs: new Set(),
  openBundledDrawers: new Set(),
  openRepoLinkers: new Set(),
  openMcpTools: new Set(),
  mcpAddFormOpen: false,
  mcpAddDraft: {
    mode: 'http',
    scope: 'global',
    serverId: '',
    serverUrl: '',
    command: '',
    args: '',
    env: '',
    rawJson: '',
  },
  browseProjectData: null,
  detectedWorkspacePath: null,
  detectedWorkspaceSource: null,
  userPinnedProject: false,
  projectSwitchInFlight: false,
  projectSwitchSeq: 0,
  hostWorkspaceUris: [],
  lastWorkspaceSyncAt: 0,
  chatHealth: null,
  selectedChatSessionId: null,
  chatCheckinState: null,
  updatesState: null,
  goalFinderOpen: false,
  goalFinderState: { goalText: '', result: null },
  quickApplyOpen: false,
  quickApplyState: { goal: '', rawText: '', preview: null, lastRun: null },
  agentsData: null,
  agentsPanelOpen: false,
  agentsAddFormOpen: false,
  agentsSyncDraft: { sourcePath: '', skillId: '', targetAgentId: '', targetScope: 'global' },
  agentsOverwritePrompt: null,
};

export const askAiRegistry = new Map();
export const docsTargetRegistry = new Map();

export function registerAskAi(key, payload) {
  askAiRegistry.set(key, payload);
  return key;
}

export function registerDocsTarget(key, payload) {
  docsTargetRegistry.set(key, payload);
  return key;
}

export function getTagsById() {
  return new Map((state.scan?.tags || []).map((t) => [t.id, t]));
}

export function readStoredThemePref() {
  try {
    const raw = localStorage.getItem('agy_manager_theme');
    if (raw === 'light' || raw === 'system' || raw === 'dark') {
      return raw;
    }
  } catch {
    // Ignore storage restriction
  }
  return 'dark';
}

export function writeStoredThemePref(pref) {
  try {
    localStorage.setItem('agy_manager_theme', pref);
  } catch {
    // Ignore storage restriction
  }
}

export function queryAppElements(doc = document) {
  return {
    sandboxBanner: doc.getElementById('sandboxBanner'),
    envBadge: doc.getElementById('envBadge'),
    openInstallModalBtn: doc.getElementById('openInstallModalBtn'),
    installModal: doc.getElementById('installModal'),
    smartSetupModal: doc.getElementById('smartSetupModal'),
    openSmartSetupBtn: doc.getElementById('openSmartSetupBtn'),
    refreshBtn: doc.getElementById('refreshBtn'),
    settingsToggleBtn: doc.getElementById('settingsToggleBtn'),
    settingsModal: doc.getElementById('settingsModal'),
    closeSettingsBtn: doc.getElementById('closeSettingsBtn'),
    uiModeSimpleBtn: doc.getElementById('uiModeSimpleBtn'),
    uiModeAdvancedBtn: doc.getElementById('uiModeAdvancedBtn'),
    uiModeDesc: doc.getElementById('uiModeDesc'),
    tooltipsPrefToggle: doc.getElementById('tooltipsPrefToggle'),
    themeSystemBtn: doc.getElementById('themeSystemBtn'),
    themeLightBtn: doc.getElementById('themeLightBtn'),
    themeDarkBtn: doc.getElementById('themeDarkBtn'),
    settingsThemeDesc: doc.getElementById('settingsThemeDesc'),
    settingsTrashBtn: doc.getElementById('settingsTrashBtn'),
    languageSelect: doc.getElementById('languageSelect'),
    settingsIgnoredHost: doc.getElementById('settingsIgnoredHost'),
    settingsEstimatorNote: doc.getElementById('settingsEstimatorNote'),
    openSelfUninstallBtn: doc.getElementById('openSelfUninstallBtn'),
    selfUninstallModal: doc.getElementById('selfUninstallModal'),
    closeSelfUninstallBtn: doc.getElementById('closeSelfUninstallBtn'),
    cancelSelfUninstallBtn: doc.getElementById('cancelSelfUninstallBtn'),
    selfUninstallCheck: doc.getElementById('selfUninstallCheck'),
    selfUninstallInput: doc.getElementById('selfUninstallInput'),
    selfUninstallMsg: doc.getElementById('selfUninstallMsg'),
    confirmSelfUninstallBtn: doc.getElementById('confirmSelfUninstallBtn'),
    trashCountBadge: doc.getElementById('trashCountBadge'),
    trashDrawer: doc.getElementById('trashDrawer'),
    trashList: doc.getElementById('trashList'),
    openTrashExplorerBtn: doc.getElementById('openTrashExplorerBtn'),
    closeTrashBtn: doc.getElementById('closeTrashBtn'),
    walkthroughDrawer: doc.getElementById('walkthroughDrawer'),
    askAiPopover: doc.getElementById('askAiPopover'),
    readmeDrawer: doc.getElementById('readmeDrawer'),
    mainNav: doc.getElementById('mainNav'),
    viewSubtitle: doc.getElementById('viewSubtitle'),
    manageTopStack: doc.getElementById('manageTopStack'),
    welcomeStrip: doc.getElementById('welcomeStrip'),
    dismissWelcomeBtn: doc.getElementById('dismissWelcomeBtn'),
    manageBudgetStrip: doc.getElementById('manageBudgetStrip'),
    manageBudgetStripText: doc.getElementById('manageBudgetStripText'),
    budgetStripFixBtn: doc.getElementById('budgetStripFixBtn'),
    filtersPopoverBtn: doc.getElementById('filtersPopoverBtn'),
    filtersPopover: doc.getElementById('filtersPopover'),
    closeFiltersPopoverBtn: doc.getElementById('closeFiltersPopoverBtn'),
    resetFiltersBtn: doc.getElementById('resetFiltersBtn'),
    globalOnlyFilterRow: doc.getElementById('globalOnlyFilterRow'),
    hideInstalledInProjectToggle: doc.getElementById('hideInstalledInProjectToggle'),
    presetsPopoverBtn: doc.getElementById('presetsPopoverBtn'),
    presetsPopover: doc.getElementById('presetsPopover'),
    closePresetsPopoverBtn: doc.getElementById('closePresetsPopoverBtn'),
    manageOverflowBtn: doc.getElementById('manageOverflowBtn'),
    manageOverflowMenu: doc.getElementById('manageOverflowMenu'),
    overflowToggleAllOnBtn: doc.getElementById('overflowToggleAllOnBtn'),
    overflowToggleAllOffBtn: doc.getElementById('overflowToggleAllOffBtn'),
    overflowHiddenItemsBtn: doc.getElementById('overflowHiddenItemsBtn'),
    overflowHiddenCount: doc.getElementById('overflowHiddenCount'),
    overflowManageTagsBtn: doc.getElementById('overflowManageTagsBtn'),
    closeTagManagerBtn: doc.getElementById('closeTagManagerBtn'),
    hiddenItemsDrawer: doc.getElementById('hiddenItemsDrawer'),
    navTabs: Array.from(doc.querySelectorAll('.nav-tab')),
    advancedTabs: Array.from(doc.querySelectorAll('.nav-tab[data-advanced-only="true"]')),
    projectSelect: doc.getElementById('projectSelect'),
    syncProjectBtn: doc.getElementById('syncProjectBtn'),
    projectAutoHint: doc.getElementById('projectAutoHint'),
    projectOnlyToggle: doc.getElementById('projectOnlyToggle'),
    projectOnlyNotice: doc.getElementById('projectOnlyNotice'),
    addProjectBtn: doc.getElementById('addProjectBtn'),
    addProjectDrawer: doc.getElementById('addProjectDrawer'),
    customProjectPath: doc.getElementById('customProjectPath'),
    saveProjectBtn: doc.getElementById('saveProjectBtn'),
    cancelProjectBtn: doc.getElementById('cancelProjectBtn'),
    addProjectMsg: doc.getElementById('addProjectMsg'),
    manageFilterControls: doc.getElementById('manageFilterControls'),
    manageExtras: doc.getElementById('manageExtras'),
    globalPathText: doc.getElementById('globalPathText'),
    projectPathText: doc.getElementById('projectPathText'),
    globalDefaultHint: doc.getElementById('globalDefaultHint'),
    projectDefaultHint: doc.getElementById('projectDefaultHint'),
    globalPathInput: doc.getElementById('globalPathInput'),
    projectPathInput: doc.getElementById('projectPathInput'),
    applyGlobalPathBtn: doc.getElementById('applyGlobalPathBtn'),
    applyProjectPathBtn: doc.getElementById('applyProjectPathBtn'),
    openGlobalFolderBtn: doc.getElementById('openGlobalFolderBtn'),
    openProjectFolderBtn: doc.getElementById('openProjectFolderBtn'),
    resetPathsBtn: doc.getElementById('resetPathsBtn'),
    serverPortStatus: doc.getElementById('serverPortStatus'),
    serverPortFallbackNote: doc.getElementById('serverPortFallbackNote'),
    fixedPortInput: doc.getElementById('fixedPortInput'),
    saveFixedPortBtn: doc.getElementById('saveFixedPortBtn'),
    resetFixedPortBtn: doc.getElementById('resetFixedPortBtn'),
    groupBySelect: doc.getElementById('groupBySelect'),
    browseProjectSelect: doc.getElementById('browseProjectSelect'),
    browseProjectLoadBtn: doc.getElementById('browseProjectLoadBtn'),
    browseOtherResults: doc.getElementById('browseOtherResults'),
    tagFilterPills: doc.getElementById('tagFilterPills'),
    tagManagerDrawer: doc.getElementById('tagManagerDrawer'),
    newTagNameInput: doc.getElementById('newTagNameInput'),
    newTagColorSelect: doc.getElementById('newTagColorSelect'),
    createTagBtn: doc.getElementById('createTagBtn'),
    existingTagsList: doc.getElementById('existingTagsList'),
    presetSelect: doc.getElementById('presetSelect'),
    applyPresetBtn: doc.getElementById('applyPresetBtn'),
    savePresetToggleBtn: doc.getElementById('savePresetToggleBtn'),
    deletePresetBtn: doc.getElementById('deletePresetBtn'),
    savePresetForm: doc.getElementById('savePresetForm'),
    presetNameInput: doc.getElementById('presetNameInput'),
    presetScopeSelect: doc.getElementById('presetScopeSelect'),
    savePresetConfirmBtn: doc.getElementById('savePresetConfirmBtn'),
    savePresetCancelBtn: doc.getElementById('savePresetCancelBtn'),
    docsDrawer: doc.getElementById('docsDrawer'),
    newBanner: doc.getElementById('newBanner'),
    newBannerText: doc.getElementById('newBannerText'),
    markAllSeenBtn: doc.getElementById('markAllSeenBtn'),
    searchInput: doc.getElementById('searchInput'),
    contentArea: doc.getElementById('contentArea'),
    toastContainer: doc.getElementById('toastContainer'),
    scopeTabs: Array.from(doc.querySelectorAll('.scope-tab')),
  };
}

export const els = queryAppElements();
