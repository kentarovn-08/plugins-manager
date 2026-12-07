import {
  els,
  readStoredThemePref,
  state,
  writeStoredThemePref,
} from '../core/state.js';
import { postJson } from '../core/api.js';
import { escapeHtml, showToast, tr } from '../core/ui-utils.js';
import { renderIgnoredListsHtml, wireIgnoredHandlers } from '../components/health-view.js';
import { applyStaticTranslations, loadBasicsLocale, loadLocale, t } from '../components/i18n.js';

function detectSystemTheme() {
  try {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    }
  } catch {
    // Ignore matchMedia issues
  }
  return state.hostPreferredTheme || 'dark';
}

function parseColorLuminance(rawColor) {
  const s = String(rawColor || '').trim();
  const hex = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    const h = hex[1].length === 3 ? hex[1].split('').map((c) => c + c).join('') : hex[1];
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  }
  const rgb = s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (rgb) {
    return (0.299 * Number(rgb[1]) + 0.587 * Number(rgb[2]) + 0.114 * Number(rgb[3])) / 255;
  }
  return null;
}

function resolveEffectiveTheme(pref) {
  if (pref === 'light') return 'light';
  if (pref === 'system') return state.hostPreferredTheme || detectSystemTheme();
  return 'dark';
}

export function applyTheme(pref = state.themePref || 'dark', { persistServer = false } = {}) {
  const normalized = pref === 'light' || pref === 'system' ? pref : 'dark';
  state.themePref = normalized;
  const effective = resolveEffectiveTheme(normalized);
  document.documentElement.setAttribute('data-theme', effective);
  if (document.documentElement.style) {
    document.documentElement.style.colorScheme = effective;
  }

  const themeBtns = [
    { el: els.themeSystemBtn, val: 'system' },
    { el: els.themeLightBtn, val: 'light' },
    { el: els.themeDarkBtn, val: 'dark' },
  ];
  for (const item of themeBtns) {
    if (!item.el) continue;
    const isActive = normalized === item.val;
    item.el.classList.toggle('active', isActive);
    item.el.setAttribute('aria-pressed', isActive ? 'true' : 'false');
  }

  if (els.settingsThemeDesc) {
    if (normalized === 'system') {
      const effectiveLabel =
        effective === 'light'
          ? tr('settings.themeNameLight', 'Light')
          : tr('settings.themeNameDark', 'Dark');
      els.settingsThemeDesc.textContent = tr(
        'settings.systemModeDescWithEffective',
        `Follows your system / Antigravity host theme automatically (currently ${effectiveLabel}).`,
        { theme: effectiveLabel }
      );
    } else if (normalized === 'light') {
      els.settingsThemeDesc.textContent = tr('settings.lightModeDesc', 'Light Mode is active.');
    } else {
      els.settingsThemeDesc.textContent = tr('settings.darkModeDesc', 'Dark Mode is active.');
    }
  }

  writeStoredThemePref(normalized);

  if (persistServer) {
    postJson('./api/preferences', { theme: normalized })
      .then((out) => {
        if (state.scan && out?.preferences) state.scan.preferences = out.preferences;
      })
      .catch(() => {});
  }
}

export function initTheme() {
  const saved = readStoredThemePref();
  state.hostPreferredTheme = detectSystemTheme();
  applyTheme(saved);

  if (typeof window !== 'undefined') {
    if (typeof window.matchMedia === 'function') {
      try {
        const mq = window.matchMedia('(prefers-color-scheme: light)');
        const onSchemeChange = () => {
          state.hostPreferredTheme = mq.matches ? 'light' : 'dark';
          if (state.themePref === 'system') applyTheme('system');
        };
        if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onSchemeChange);
      } catch {
        // Ignore matchMedia listener errors
      }
    }
    window.addEventListener('message', (event) => {
      if (event?.data?.type === 'theme-change') {
        const vars = event.data?.payload?.cssVariables || {};
        const bgLum = parseColorLuminance(vars['--background'] || vars['--vscode-editor-background']);
        if (bgLum !== null) {
          state.hostPreferredTheme = bgLum > 0.5 ? 'light' : 'dark';
          if (state.themePref === 'system') applyTheme('system');
        }
      }
    });
  }
}

export function applyUiMode(uiMode, { onSwitchView } = {}) {
  const isAdvanced = uiMode === 'advanced';
  els.uiModeSimpleBtn?.classList.toggle('active', !isAdvanced);
  els.uiModeSimpleBtn?.setAttribute('aria-pressed', !isAdvanced ? 'true' : 'false');
  els.uiModeAdvancedBtn?.classList.toggle('active', isAdvanced);
  els.uiModeAdvancedBtn?.setAttribute('aria-pressed', isAdvanced ? 'true' : 'false');
  if (els.uiModeDesc) {
    els.uiModeDesc.textContent = isAdvanced
      ? tr('settings.workspaceModeAdvancedDesc', 'Advanced unlocks Utilities, Permissions & Hooks, Multi-Agent Sync, Custom Tags, and Subagent controls.')
      : tr('settings.workspaceModeSimpleDesc', 'Simple focuses on Manage, Health, and Setup for everyday use.');
  }
  const advNodes =
    typeof document !== 'undefined' && typeof document.querySelectorAll === 'function'
      ? Array.from(document.querySelectorAll('[data-advanced-only="true"]'))
      : els.advancedTabs;
  advNodes.forEach((node) => node.classList.toggle('hidden', !isAdvanced));
  els.mainNav?.classList.toggle('mode-simple', !isAdvanced);
  if (!isAdvanced) {
    if (state.filterType === 'subagents') state.filterType = 'all';
    if (state.filterTag !== 'all') state.filterTag = 'all';
    state.tagManagerOpen = false;
    if (state.setupSubtab === 'permissions') state.setupSubtab = 'rules';
    if (state.view === 'utilities' || state.view === 'recommended' || state.view === 'mcp') {
      onSwitchView?.('manage');
    }
  }
}

export function renderSettingsControlCenter({ onReload } = {}) {
  if (els.settingsEstimatorNote) {
    const meta = state.scan?.health?.estimatorMeta || {};
    const charsPerToken = meta.charsPerToken ?? 3.5;
    const ruleWrapper = meta.ruleWrapperTokens ?? 10;
    const skillWrapper = meta.skillWrapperTokens ?? 28;
    const note =
      meta.note ||
      tr(
        'settings.tokenCalibDefaultNote',
        'Offline estimate (~3.5 chars/token plus Antigravity prompt framing). Exact numbers can vary slightly from Antigravity’s internal tokenizer.'
      );
    els.settingsEstimatorNote.innerHTML = `
      <strong>${escapeHtml(tr('settings.tokenCalibTitle', 'Token Estimator Calibration'))}</strong>
      <p class="helper-text" style="margin-top:4px;">${escapeHtml(note)}</p>
      <ul class="settings-estimator-list">
        <li><strong>${escapeHtml(tr('settings.tokenCalibBulletChars', '~{charsPerToken} characters per token:', { charsPerToken }))}</strong> ${escapeHtml(tr('settings.tokenCalibBulletCharsDesc', 'Text size is divided locally without calling any external tokenizer API.'))}</li>
        <li><strong>${escapeHtml(tr('settings.tokenCalibBulletWrapper', 'Prompt wrapper overhead:'))}</strong> ${escapeHtml(tr('settings.tokenCalibBulletWrapperDesc', 'Adds ~{ruleWrapper} tokens per active always-on rule and ~{skillWrapper} tokens per active skill to reflect Antigravity’s prompt framing.', { ruleWrapper, skillWrapper }))}</li>
        <li><strong>${escapeHtml(tr('settings.tokenCalibBulletDual', 'Dual 20,000-token budgets:'))}</strong> ${escapeHtml(tr('settings.tokenCalibBulletDualDesc', 'Rules and Other Customizations (Skills, Subagents, MCP) are tracked separately.'))}</li>
      </ul>
    `;
  }

  if (els.settingsIgnoredHost) {
    const ignoredHtml = renderIgnoredListsHtml({
      ignoredDups: state.scan?.ignoredDuplicates || [],
      ignoredMissing: state.scan?.ignoredMissingRepos || [],
      showEmpty: true,
      collapsible: true,
    }).combinedHtml;
    els.settingsIgnoredHost.innerHTML = ignoredHtml;
    if (state.scan) {
      wireIgnoredHandlers({
        containerEl: els.settingsIgnoredHost,
        onResolved: () => onReload?.(),
        onGithubRefreshed: () => onReload?.(),
        onToast: showToast,
      });
    }
  }

  const serverPort = state.scan?.serverPort || null;
  const savedFixedPort = state.scan?.preferences?.fixedPort ?? serverPort?.fixedPort ?? null;
  if (els.serverPortStatus) {
    if (serverPort?.port) {
      els.serverPortStatus.textContent = serverPort.isSidecar
        ? tr('settings.serverPortSidecar', 'Running on port {port} (managed by Antigravity Sidecar)', {
            port: serverPort.port,
          })
        : tr('settings.serverPortRunning', 'Running on {url}', {
            url: `http://127.0.0.1:${serverPort.port}`,
          });
    } else {
      els.serverPortStatus.textContent = '';
    }
  }
  if (els.serverPortFallbackNote) {
    if (serverPort?.fellBack && serverPort?.fellBackFromPort && serverPort?.port) {
      els.serverPortFallbackNote.textContent = tr(
        'settings.serverPortFallback',
        'Port {requested} was already in use, so the server automatically switched to free port {actual}.',
        { requested: serverPort.fellBackFromPort, actual: serverPort.port }
      );
      els.serverPortFallbackNote.classList.remove('hidden');
    } else {
      els.serverPortFallbackNote.textContent = '';
      els.serverPortFallbackNote.classList.add('hidden');
    }
  }
  if (els.fixedPortInput && typeof document !== 'undefined' && document.activeElement !== els.fixedPortInput) {
    els.fixedPortInput.value = savedFixedPort ? String(savedFixedPort) : '';
  }
}

export function openSettingsModal() {
  if (!els.settingsModal) return;
  els.settingsModal.classList.remove('hidden');
  els.settingsModal.setAttribute('aria-hidden', 'false');
}

export function closeSettingsModal() {
  if (!els.settingsModal) return;
  els.settingsModal.classList.add('hidden');
  els.settingsModal.setAttribute('aria-hidden', 'true');
}

function updateSelfUninstallConfirmState() {
  const ready = Boolean(els.selfUninstallCheck?.checked && els.selfUninstallInput?.value.trim() === 'UNINSTALL');
  if (els.confirmSelfUninstallBtn) {
    els.confirmSelfUninstallBtn.disabled = !ready;
  }
}

function openSelfUninstallModal() {
  if (!els.selfUninstallModal) return;
  if (els.selfUninstallCheck) els.selfUninstallCheck.checked = false;
  if (els.selfUninstallInput) els.selfUninstallInput.value = '';
  if (els.selfUninstallMsg) {
    els.selfUninstallMsg.textContent = '';
    els.selfUninstallMsg.classList.add('hidden');
  }
  if (els.confirmSelfUninstallBtn) {
    els.confirmSelfUninstallBtn.textContent = tr('uninstall.moveBtn', 'Move Sidecar to Trash');
    els.confirmSelfUninstallBtn.disabled = true;
  }
  els.selfUninstallModal.classList.remove('hidden');
  els.selfUninstallModal.setAttribute('aria-hidden', 'false');
}

function closeSelfUninstallModal() {
  if (!els.selfUninstallModal) return;
  els.selfUninstallModal.classList.add('hidden');
  els.selfUninstallModal.setAttribute('aria-hidden', 'true');
}

export function wireSettingsModal({
  onReload,
  onRender,
  onSwitchView,
  onSwitchProject,
  onRefreshTrash,
  onLanguageChanged,
}) {
  els.themeSystemBtn?.addEventListener('click', () => applyTheme('system', { persistServer: true }));
  els.themeLightBtn?.addEventListener('click', () => applyTheme('light', { persistServer: true }));
  els.themeDarkBtn?.addEventListener('click', () => applyTheme('dark', { persistServer: true }));

  els.settingsToggleBtn?.addEventListener('click', () => {
    if (els.settingsModal?.classList.contains('hidden')) openSettingsModal();
    else closeSettingsModal();
  });

  els.closeSettingsBtn?.addEventListener('click', closeSettingsModal);
  els.settingsModal?.addEventListener('click', (e) => {
    if (e.target === els.settingsModal) closeSettingsModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && els.settingsModal && !els.settingsModal.classList.contains('hidden')) {
      closeSettingsModal();
    }
  });

  const setUiMode = async (mode) => {
    try {
      const out = await postJson('./api/preferences', { uiMode: mode });
      if (state.scan) state.scan.preferences = out.preferences;
      applyUiMode(out.preferences?.uiMode || mode, { onSwitchView });
      onRender?.();
      showToast(
        mode === 'advanced'
          ? tr('toast.modeAdvanced', 'Switched to Advanced Mode.')
          : tr('toast.modeSimple', 'Switched to Simple Mode.')
      );
    } catch (err) {
      showToast(err.message);
    }
  };

  els.uiModeSimpleBtn?.addEventListener('click', () => setUiMode('simple'));
  els.uiModeAdvancedBtn?.addEventListener('click', () => setUiMode('advanced'));

  els.languageSelect?.addEventListener('change', async (e) => {
    const nextLang = e.target.value || 'en';
    try {
      const out = await postJson('./api/preferences', { language: nextLang });
      if (state.scan) state.scan.preferences = out.preferences;
      await loadLocale(nextLang);
      if (state.view === 'basics') {
        await loadBasicsLocale(nextLang);
      }
      applyStaticTranslations(document);
      if (typeof onLanguageChanged === 'function') {
        await onLanguageChanged(nextLang);
      } else {
        onRender?.();
      }
      const label = nextLang === 'vi' ? 'Tiếng Việt' : 'English';
      showToast(t('toast.languageSaved', { language: label }));
    } catch (err) {
      showToast(err.message);
    }
  });

  els.settingsTrashBtn?.addEventListener('click', async () => {
    closeSettingsModal();
    els.trashDrawer?.classList.remove('hidden');
    await onRefreshTrash?.();
  });

  els.openSelfUninstallBtn?.addEventListener('click', openSelfUninstallModal);
  els.closeSelfUninstallBtn?.addEventListener('click', closeSelfUninstallModal);
  els.cancelSelfUninstallBtn?.addEventListener('click', closeSelfUninstallModal);
  els.selfUninstallModal?.addEventListener('click', (e) => {
    if (e.target === els.selfUninstallModal) closeSelfUninstallModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && els.selfUninstallModal && !els.selfUninstallModal.classList.contains('hidden')) {
      closeSelfUninstallModal();
    }
  });
  els.selfUninstallCheck?.addEventListener('change', updateSelfUninstallConfirmState);
  els.selfUninstallInput?.addEventListener('input', updateSelfUninstallConfirmState);
  els.confirmSelfUninstallBtn?.addEventListener('click', async () => {
    if (!els.confirmSelfUninstallBtn) return;
    els.confirmSelfUninstallBtn.disabled = true;
    els.confirmSelfUninstallBtn.textContent = tr('common.removing', 'Removing...');
    if (els.selfUninstallMsg) {
      els.selfUninstallMsg.textContent = '';
      els.selfUninstallMsg.classList.add('hidden');
    }
    try {
      const out = await postJson('./api/self-uninstall', {
        confirmed: Boolean(els.selfUninstallCheck?.checked),
        confirmText: els.selfUninstallInput?.value.trim() || '',
      });
      closeSelfUninstallModal();
      closeSettingsModal();
      await onRefreshTrash?.();
      showToast(out.message || tr('toast.uninstallComplete', 'Moved sidecar registration safely to Trash.'));
    } catch (err) {
      if (els.selfUninstallMsg) {
        els.selfUninstallMsg.textContent = err.message;
        els.selfUninstallMsg.classList.remove('hidden');
      }
      els.confirmSelfUninstallBtn.textContent = tr('uninstall.moveBtn', 'Move Sidecar to Trash');
      updateSelfUninstallConfirmState();
    }
  });

  els.tooltipsPrefToggle?.addEventListener('change', async () => {
    const enabled = els.tooltipsPrefToggle.checked;
    const out = await postJson('./api/preferences', { tooltipsEnabled: enabled });
    if (state.scan) state.scan.preferences = out.preferences;
    showToast(enabled ? tr('toast.tooltipsOn', 'Hover tooltips turned On.') : tr('toast.tooltipsOff', 'Hover tooltips turned Off.'));
  });

  els.refreshBtn?.addEventListener('click', async () => {
    try {
      await Promise.all([onReload?.(), onRefreshTrash?.()]);
      showToast(tr('toast.foldersRescanned', 'Folders rescanned.'));
    } catch (err) {
      showToast(err?.message || tr('toast.foldersRescanFailed', 'Could not rescan folders.'));
    }
  });

  els.closeTrashBtn?.addEventListener('click', () => els.trashDrawer?.classList.add('hidden'));

  els.openTrashExplorerBtn?.addEventListener('click', async () => {
    try {
      await postJson('./api/trash/open-explorer', {});
      showToast(tr('toast.openedTrashExplorer', 'Opened Trash folder in File Explorer.'));
    } catch (err) {
      showToast(err.message);
    }
  });

  const applyDirectoryOverride = async (field, inputEl, successMsg) => {
    const raw = inputEl?.value.trim() || '';
    if (!raw) {
      showToast(tr('toast.pasteValidFolder', 'Please paste a valid folder path first.'));
      return;
    }
    try {
      const out = await postJson('./api/paths', { [field]: raw });
      inputEl.value = '';
      if (field === 'projectDir' && out.projectDir) {
        await onSwitchProject?.(out.projectDir, { userSelected: true });
      } else {
        await onReload?.(state.selectedProjectDir);
      }
      showToast(successMsg);
    } catch (err) {
      showToast(err.message);
    }
  };

  els.applyGlobalPathBtn?.addEventListener('click', () =>
    applyDirectoryOverride('geminiDir', els.globalPathInput, tr('toast.updatedGlobalDir', 'Updated Global Antigravity folder.'))
  );

  els.applyProjectPathBtn?.addEventListener('click', () =>
    applyDirectoryOverride('projectDir', els.projectPathInput, tr('toast.updatedProjectDir', 'Updated Active Project folder.'))
  );

  const openScopeFolder = async (scope) => {
    try {
      await postJson('./api/open-folder', {
        scope,
        projectDir: state.selectedProjectDir,
      });
      showToast(tr('toast.openedFolder', 'Opened folder'));
    } catch (err) {
      showToast(err.message || tr('toast.openFolderFailed', 'Could not open folder.'));
    }
  };

  els.openGlobalFolderBtn?.addEventListener('click', () => openScopeFolder('global'));
  els.openProjectFolderBtn?.addEventListener('click', () => openScopeFolder('project'));

  els.resetPathsBtn?.addEventListener('click', async () => {
    try {
      const out = await postJson('./api/paths', { reset: true });
      if (out.projectDir) {
        await onSwitchProject?.(out.projectDir, { userSelected: false });
      } else {
        state.selectedProjectDir = '';
        await onReload?.('');
      }
      showToast(tr('toast.resetDirs', 'Reset directories back to recommended defaults.'));
    } catch (err) {
      showToast(err.message);
    }
  });

  els.saveFixedPortBtn?.addEventListener('click', async () => {
    const rawVal = els.fixedPortInput?.value.trim() || '';
    let nextPort = null;
    if (rawVal) {
      if (!/^\d+$/.test(rawVal)) {
        showToast(
          tr(
            'server.errors.invalidFixedPort',
            'Please enter a valid port number between 1024 and 65535 (or leave blank for default 4318).'
          )
        );
        return;
      }
      const num = Number(rawVal);
      if (!Number.isInteger(num) || num < 1024 || num > 65535) {
        showToast(
          tr(
            'server.errors.invalidFixedPort',
            'Please enter a valid port number between 1024 and 65535 (or leave blank for default 4318).'
          )
        );
        return;
      }
      nextPort = num;
    }
    try {
      const out = await postJson('./api/preferences', { fixedPort: nextPort });
      if (state.scan) state.scan.preferences = out.preferences;
      renderSettingsControlCenter({ onReload });
      showToast(
        nextPort
          ? tr('toast.fixedPortSaved', 'Saved fixed port {port}. Restart the server to use it.', { port: nextPort })
          : tr('toast.fixedPortReset', 'Reset to default port 4318. Restart the server to apply.')
      );
    } catch (err) {
      showToast(err.message);
    }
  });

  els.resetFixedPortBtn?.addEventListener('click', async () => {
    try {
      const out = await postJson('./api/preferences', { fixedPort: null });
      if (state.scan) state.scan.preferences = out.preferences;
      if (els.fixedPortInput) els.fixedPortInput.value = '';
      renderSettingsControlCenter({ onReload });
      showToast(tr('toast.fixedPortReset', 'Reset to default port 4318. Restart the server to apply.'));
    } catch (err) {
      showToast(err.message);
    }
  });
}
