import { askAiRegistry, docsTargetRegistry, els, state } from '../core/state.js';
import { persistCollapsedCard, postJson } from '../core/api.js';
import { showToast, tr } from '../core/ui-utils.js';
import { openWalkthroughDrawer } from '../components/skill-drawer.js';
import { openDocsDrawer } from '../components/docs-drawer.js';
import {
  handleBulkProjectSkills,
  wireAskAiButtons,
  wireCopyToProjectButtons,
} from './manage-controls.js';

export function wireManageHandlers({
  onReload,
  onRender,
  onSwitchView,
  onRefreshTrash,
  wireMcpHandlers,
}) {
  els.contentArea.querySelectorAll('.toggle-plugin-input').forEach((input) => {
    input.addEventListener('change', async () => {
      try {
        await postJson('./api/toggle/plugin', {
          pluginId: input.dataset.pluginId,
          scope: input.dataset.scope || 'global',
          projectDir: state.selectedProjectDir,
          enabled: input.checked,
        });
        showToast(tr('toast.pluginUpdated', 'Plugin updated safely.'));
        await onReload?.();
      } catch (err) {
        input.checked = !input.checked;
        showToast(err.message);
      }
    });
  });

  els.contentArea.querySelectorAll('.toggle-plugin-skill-input').forEach((input) => {
    input.addEventListener('change', async () => {
      try {
        await postJson('./api/toggle/plugin-skill', {
          projectDir: state.selectedProjectDir,
          pluginId: input.dataset.pluginId,
          skillId: input.dataset.skillId,
          enabled: input.checked,
        });
        showToast(
          input.checked
            ? tr('toast.subskillEnabled', 'Skill enabled for this project.')
            : tr('toast.subskillSkipped', 'Skill skipped in this project.')
        );
        await onReload?.();
      } catch (err) {
        showToast(err.message);
      }
    });
  });

  els.contentArea.querySelectorAll('.toggle-skill-input').forEach((input) => {
    input.addEventListener('change', async () => {
      try {
        await postJson('./api/toggle/skill', {
          scope: input.dataset.scope,
          projectDir: state.selectedProjectDir,
          skillId: input.dataset.skillId,
          enabled: input.checked,
        });
        showToast(tr('toast.skillUpdated', 'Skill status updated.'));
        await onReload?.();
      } catch (err) {
        showToast(err.message);
      }
    });
  });

  els.contentArea.querySelectorAll('.inline-hide-installed-toggle').forEach((box) => {
    box.addEventListener('change', () => {
      state.hideInstalledInProject = Boolean(box.checked);
      onRender?.();
    });
  });

  els.contentArea.querySelectorAll('.keep-project-only-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const nextKeepActive = btn.dataset.keepActive !== 'true';
      const pluginId = btn.dataset.pluginId;
      const targetPlugin = (state.scan?.plugins || []).find((p) => p.id === pluginId && p.scope !== 'project');
      const skillsCount = targetPlugin?.skills?.length || 0;
      const isProjectOnly = Boolean(state.scan?.projectOnly);
      btn.disabled = true;
      try {
        await postJson('./api/project-only/exemptions', {
          pluginId,
          keepActive: nextKeepActive,
          projectDir: state.selectedProjectDir,
        });
        if (isProjectOnly) {
          if (nextKeepActive) {
            showToast(
              skillsCount === 0
                ? tr('toast.exemptActiveZero', 'Exempt from Project-Only: plugin is now On (0 skills — skill token budget unchanged).')
                : skillsCount === 1
                  ? tr('toast.exemptActiveSkillsOne', 'Exempt from Project-Only: plugin is now On (1 skill active in budget).')
                  : tr('toast.exemptActiveSkillsMany', 'Exempt from Project-Only: plugin is now On ({count} skills active in budget).', {
                      count: skillsCount,
                    })
            );
          } else {
            showToast(
              skillsCount === 0
                ? tr('toast.exemptRemovedZero', 'Exemption removed: plugin paused for Project-Only Mode (0 skills — skill token budget unchanged).')
                : tr('toast.exemptRemovedActive', 'Exemption removed: plugin paused and removed from this project’s budget.')
            );
          }
        } else {
          showToast(
            nextKeepActive
              ? tr('toast.exemptSavedOn', 'Exempt from Project-Only: stays On when Project-Only Mode pauses your other Global tools.')
              : tr('toast.exemptSavedOff', 'Removed Project-Only exemption for this plugin.')
          );
        }
        await onReload?.();
      } catch (err) {
        showToast(err.message);
      } finally {
        btn.disabled = false;
      }
    });
  });

  els.contentArea.querySelectorAll('.pin-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const nextPinned = btn.dataset.pinned !== 'true';
      await postJson('./api/pins', { key: btn.dataset.key, pinned: nextPinned });
      showToast(nextPinned ? tr('toast.pinnedTop', 'Pinned to top!') : tr('toast.unpinned', 'Unpinned.'));
      await onReload?.();
    });
  });

  els.contentArea.querySelectorAll('.bundled-drawer').forEach((drawer) => {
    drawer.addEventListener('toggle', () => {
      const id = drawer.dataset.drawerId;
      if (!id) return;
      if (drawer.open) state.openBundledDrawers.add(id);
      else state.openBundledDrawers.delete(id);
    });
  });

  els.contentArea.querySelectorAll('.open-folder-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const targetPath = btn.dataset.folderPath || '';
      if (!targetPath) return;
      try {
        await postJson('./api/open-folder', {
          targetPath,
          projectDir: state.selectedProjectDir,
        });
        showToast(tr('toast.openedFolder', 'Opened folder'));
      } catch (err) {
        showToast(err.message || tr('toast.openFolderFailed', 'Could not open folder.'));
      }
    });
  });

  els.contentArea.querySelectorAll('.toggle-desc-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.descId;
      const expanded = !state.expandedDescs.has(id);
      if (expanded) state.expandedDescs.add(id);
      else state.expandedDescs.delete(id);
      const descEl = btn.previousElementSibling;
      if (descEl?.classList.contains('item-desc')) {
        descEl.classList.toggle('clamped', !expanded);
        btn.textContent = expanded ? tr('cards.showLess', 'Show less') : tr('cards.showMore', 'Show more');
      } else {
        onRender?.();
      }
    });
  });

  els.contentArea.querySelectorAll('.open-walkthrough-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      let suggestedPrompts = [];
      let github = null;
      try {
        suggestedPrompts = JSON.parse(btn.dataset.prompts || '[]');
      } catch {
        suggestedPrompts = [];
      }
      try {
        github = JSON.parse(btn.dataset.github || 'null');
      } catch {
        github = null;
      }
      const askMeta = askAiRegistry.get(btn.dataset.askKey) || {};
      openWalkthroughDrawer({
        drawerEl: els.walkthroughDrawer,
        askAiPopoverEl: els.askAiPopover,
        item: {
          skillPath: btn.dataset.path,
          name: btn.dataset.name,
          description: btn.dataset.desc,
          learnKey: btn.dataset.learnKey,
          isLearned: btn.dataset.learned === 'true',
          subtitle: btn.dataset.subtitle,
          suggestedPrompts,
          github: askMeta.github ?? github,
          slashCommands: askMeta.slashCommands || [],
          autoInfo: askMeta.autoInfo || '',
          skills: askMeta.skills || [],
        },
        projectDir: state.selectedProjectDir,
        onLearnedChange: () => onReload?.(),
        onToast: showToast,
      });
    });
  });

  els.contentArea.querySelectorAll('.edit-rule-link').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedRulePath = btn.dataset.rulePath || '';
      state.setupSubtab = 'rules';
      onSwitchView?.('setup');
    });
  });

  els.contentArea.querySelectorAll('.move-skill-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await postJson('./api/move/skill', {
          fromScope: btn.dataset.fromScope,
          toScope: btn.dataset.toScope,
          projectDir: state.selectedProjectDir,
          skillId: btn.dataset.skillId,
          enabled: btn.dataset.enabled === 'true',
        });
        showToast(
          tr('toast.movedSkillTo', 'Moved skill to {scope}.', {
            scope: btn.dataset.toScope === 'global' ? tr('common.global', 'Global') : tr('common.thisProject', 'This Project'),
          })
        );
        await onReload?.();
      } catch (err) {
        showToast(err.message);
      }
    });
  });

  els.contentArea.querySelectorAll('.delete-item-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await postJson('./api/trash/delete', {
          targetPath: btn.dataset.path,
          label: btn.dataset.label,
          kind: btn.dataset.kind,
          projectDir: state.selectedProjectDir,
        });
        showToast(tr('toast.movedTrash', 'Moved safely to Trash.'));
        await Promise.all([onReload?.(), onRefreshTrash?.()]);
      } catch (err) {
        showToast(err.message);
      }
    });
  });

  els.contentArea.querySelectorAll('[data-watch-key]').forEach((card) => {
    card.addEventListener('click', async (e) => {
      if (e.target.closest('button, label, input')) return;
      const key = card.dataset.watchKey;
      if (key && card.querySelector('.badge-new')) {
        await postJson('./api/seen', { key }).catch(() => {});
        await onReload?.();
      }
    });
  });

  els.contentArea.querySelectorAll('.draggable-skill').forEach((card) => {
    card.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/x-agy-skill-id', card.dataset.skillId);
      e.dataTransfer.setData('text/x-agy-from-scope', card.dataset.scope);
      e.dataTransfer.setData('text/x-agy-enabled', card.dataset.enabled);
    });
  });

  els.contentArea.querySelectorAll('.section-drop-target').forEach((section) => {
    section.addEventListener('dragover', (e) => {
      if (!e.dataTransfer?.types?.includes('text/x-agy-skill-id')) return;
      e.preventDefault();
      section.classList.add('drag-over');
    });
    section.addEventListener('dragleave', () => section.classList.remove('drag-over'));
    section.addEventListener('drop', async (e) => {
      const skillId = e.dataTransfer?.getData('text/x-agy-skill-id');
      if (!skillId) return;
      e.preventDefault();
      section.classList.remove('drag-over');
      const fromScope = e.dataTransfer.getData('text/x-agy-from-scope');
      const toScope = section.dataset.dropScope;
      if (!fromScope || !toScope || fromScope === toScope) return;
      try {
        await postJson('./api/move/skill', {
          fromScope,
          toScope,
          projectDir: state.selectedProjectDir,
          skillId,
          enabled: e.dataTransfer.getData('text/x-agy-enabled') === 'true',
        });
        showToast(
          tr('toast.movedNamedSkillTo', 'Moved "{id}" to {scope}.', {
            id: skillId,
            scope: toScope === 'global' ? tr('common.global', 'Global') : tr('common.thisProject', 'This Project'),
          })
        );
        await onReload?.();
      } catch (err) {
        showToast(err.message);
      }
    });
  });

  wireAskAiButtons(els.contentArea);
  wireCopyToProjectButtons(els.contentArea, { onReload });

  els.contentArea.querySelectorAll('.toggle-linker-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.key;
      if (!key) return;
      if (state.openRepoLinkers.has(key)) state.openRepoLinkers.delete(key);
      else state.openRepoLinkers.add(key);
      onRender?.();
    });
  });

  els.contentArea.querySelectorAll('.save-inline-repo-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const box = btn.closest('.repo-inline-linker');
      const repoUrl = box?.querySelector('.inline-repo-input')?.value.trim() || '';
      if (!repoUrl) {
        showToast(tr('toast.pasteGithubUrlFirst', 'Please paste a GitHub URL or owner/repo first.'));
        return;
      }
      try {
        await postJson('./api/github/link', { key: btn.dataset.key, repoUrl });
        state.openRepoLinkers.delete(btn.dataset.key);
        showToast(tr('toast.linkedGithubRepo', 'Linked GitHub repository!'));
        await onReload?.();
      } catch (err) {
        showToast(err.message);
      }
    });
  });

  els.contentArea.querySelectorAll('.open-docs-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = docsTargetRegistry.get(btn.dataset.docsKey);
      if (!target) return;
      const wtItem = target.walkthroughItem;
      openDocsDrawer({
        drawerEl: els.docsDrawer,
        docPath: target.docPath,
        title: target.title,
        githubUrl: target.githubUrl,
        projectDir: state.selectedProjectDir,
        onOpenWalkthrough: wtItem
          ? () =>
              openWalkthroughDrawer({
                drawerEl: els.walkthroughDrawer,
                askAiPopoverEl: els.askAiPopover,
                item: wtItem,
                projectDir: state.selectedProjectDir,
                onLearnedChange: () => onReload?.(),
                onToast: showToast,
              })
          : null,
        onToast: showToast,
      });
    });
  });

  els.contentArea.querySelectorAll('.hide-item-btn, .unhide-item-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const hidden = btn.classList.contains('hide-item-btn');
      try {
        await postJson('./api/hidden', {
          projectDir: state.selectedProjectDir,
          watchKey: btn.dataset.watchKey,
          hidden,
        });
        showToast(hidden ? tr('toast.hiddenInProject', 'Hidden in this project.') : tr('toast.restoredActiveView', 'Restored to active view.'));
        await onReload?.();
      } catch (err) {
        showToast(err.message);
      }
    });
  });

  els.contentArea.querySelector('#bulkProjectSkillsOnBtn')?.addEventListener('click', () =>
    handleBulkProjectSkills(true, { onReload })
  );
  els.contentArea.querySelector('#bulkProjectSkillsOffBtn')?.addEventListener('click', () =>
    handleBulkProjectSkills(false, { onReload })
  );

  els.contentArea.querySelectorAll('.toggle-tag-assigner-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.watchKey || '';
      state.openTagAssignerKey = state.openTagAssignerKey === key ? null : key;
      onRender?.();
    });
  });

  els.contentArea.querySelectorAll('.assign-tag-chip').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const assigned = btn.dataset.assigned !== 'true';
      try {
        await postJson('./api/tags/assign', {
          watchKey: btn.dataset.watchKey,
          tagId: btn.dataset.tagId,
          assigned,
        });
        await onReload?.();
      } catch (err) {
        showToast(err.message);
      }
    });
  });

  els.contentArea.querySelectorAll('.toggle-subagent-input').forEach((input) => {
    input.addEventListener('change', async () => {
      try {
        await postJson('./api/subagents/toggle', {
          scope: input.dataset.scope,
          projectDir: state.selectedProjectDir,
          agentId: input.dataset.agentId,
          enabled: input.checked,
        });
        showToast(input.checked ? tr('toast.subagentOn', 'Subagent turned On.') : tr('toast.subagentPaused', 'Subagent paused.'));
        await onReload?.();
      } catch (err) {
        showToast(err.message);
      }
    });
  });

  els.contentArea.querySelectorAll('.subagent-model-select').forEach((selectEl) => {
    selectEl.addEventListener('change', async () => {
      try {
        await postJson('./api/subagents/model', {
          scope: selectEl.dataset.scope,
          projectDir: state.selectedProjectDir,
          filePath: selectEl.dataset.agentPath,
          model: selectEl.value,
        });
        showToast(tr('toast.subagentModelUpdated', 'Updated subagent model tier to "{model}".', { model: selectEl.value }));
        await onReload?.();
      } catch (err) {
        showToast(err.message);
      }
    });
  });

  if (els.contentArea.querySelector('.mcp-view-stack') && wireMcpHandlers) {
    wireMcpHandlers({
      containerEl: els.contentArea,
      projectDir: state.selectedProjectDir,
      openToolDrawers: state.openMcpTools,
      addDraft: state.mcpAddDraft,
      onToggleAddForm: (isOpen) => {
        state.mcpAddFormOpen = Boolean(isOpen);
      },
      onUpdated: () => onReload?.(),
      onToast: showToast,
    });
  }

  const mcpManageDrawer = els.contentArea.querySelector('details.mcp-manage-drawer[data-card-key="manageMcp"]');
  mcpManageDrawer?.addEventListener('toggle', () => {
    persistCollapsedCard('manageMcp', !mcpManageDrawer.open, state.scan);
  });

  els.contentArea.querySelectorAll('.sync-to-agent-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const detected = state.agentsData?.detected || [];
      const preferredTarget = detected.find((a) => a.id !== 'antigravity') || detected[0];
      state.agentsSyncDraft = {
        sourcePath: btn.dataset.sourcePath || '',
        skillId: btn.dataset.skillId || '',
        targetAgentId: preferredTarget?.id || '',
        targetScope: preferredTarget?.availableScopes?.includes('global')
          ? 'global'
          : preferredTarget?.availableScopes?.[0] || 'global',
      };
      state.agentsOverwritePrompt = null;
      state.agentsPanelOpen = true;
      onSwitchView?.('utilities');
    });
  });
}
