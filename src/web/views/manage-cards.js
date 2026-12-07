import { registerAskAi, state } from '../core/state.js';
import {
  escapeHtml,
  PIN_ICON_SVG,
  renderDisabledActionButton,
  tr,
  TRASH_ICON_SVG,
} from '../core/ui-utils.js';
import { sortPluginsActiveFirst } from '../components/manage-search.js';
import {
  matchesItemFilters,
  matchesManageItem,
  renderCardTitle,
  renderCompatAndGithubRow,
  renderItemHealthBadges,
  renderItemSummaryBlock,
  renderItemTagsRow,
  renderOpenFolderControl,
  renderReadmeControl,
  renderTokenBadge,
  renderUsageSnippet,
} from './manage-card-helpers.js';

export function renderPluginCard(
  p,
  { projectSkillIds = new Set(), projectPluginIds = new Set(), isAdvanced = false } = {}
) {
  const descId = `plugin:${p.scope || 'global'}:${p.id}`;
  const pluginKindLabel =
    p.scope === 'project'
      ? tr('cards.projectPlugin', 'Project Plugin')
      : tr('manage.kindPlugin', 'Plugin');
  const askKey = registerAskAi(descId, {
    name: p.name,
    kindLabel: pluginKindLabel,
    description: p.description,
    autoInfo: p.autoInfo,
    slashCommands: p.slashCommands,
    github: p.github,
    skills: p.skills,
  });

  const customizeSummary =
    p.skills.length === 1
      ? tr('cards.customizeOneSkill', 'Customize 1 skill for this project')
      : tr('cards.customizeManySkills', 'Customize {count} skills for this project', { count: p.skills.length });
  const bundledHtml =
    p.skills.length > 0
      ? `<details class="bundled-drawer" data-drawer-id="${escapeHtml(descId)}" ${state.openBundledDrawers.has(descId) ? 'open' : ''}>
          <summary data-tooltip="${escapeHtml(tr('cards.customizeSkillsTooltip', 'Turn individual skills inside this plugin On or Off just for this project.'))}">${escapeHtml(customizeSummary)}</summary>
          <div class="bundled-list">
            ${p.skills
              .map((s) => {
                const pluginScope = p.scope || 'global';
                const subAskKey = registerAskAi(`sub:${pluginScope}:${p.id}:${s.id}`, {
                  name: s.name,
                  kindLabel: tr('cards.skillInside', 'Skill inside {plugin}', { plugin: p.name }),
                  description: s.description,
                  autoInfo: s.autoInfo,
                  slashCommands: s.slashCommands,
                  github: p.github,
                });
                const subAlreadyInProj = projectSkillIds.has(s.id);
                const bundledSubtitle = tr('cards.bundledInside', 'Bundled inside {plugin}', { plugin: p.name });
                const subWalkthrough = {
                  skillPath: s.path,
                  name: s.name,
                  description: s.description,
                  learnKey: s.learnKey,
                  isLearned: s.isLearned,
                  subtitle: bundledSubtitle,
                  github: p.github,
                  slashCommands: s.slashCommands,
                  autoInfo: s.autoInfo,
                };
                return `
              <div class="bundled-item">
                <div class="subskill-top">
                  <button
                    class="subskill-title-btn open-walkthrough-btn"
                    type="button"
                    data-path="${escapeHtml(s.path)}"
                    data-name="${escapeHtml(s.name)}"
                    data-desc="${escapeHtml(s.description)}"
                    data-learn-key="${escapeHtml(s.learnKey)}"
                    data-learned="${s.isLearned ? 'true' : 'false'}"
                    data-ask-key="${escapeHtml(subAskKey)}"
                    data-subtitle="${escapeHtml(bundledSubtitle)}"
                    data-tooltip="${escapeHtml(tr('cards.learnSubskillTooltip', 'Click to view plain-English guide & prompts for this skill.'))}"
                  >${escapeHtml(s.name)}${s.isLearned ? ' ✓' : ''}${renderTokenBadge(s.learnKey)}${renderItemHealthBadges(s.learnKey)}</button>
                  <label class="switch" data-tooltip="${escapeHtml(tr('cards.useInProjectTooltip', 'Use this skill in the active project (does not affect other projects).'))}">
                    <span class="switch-label-text">${escapeHtml(tr('cards.useInProject', 'Use in this project'))}</span>
                    <input
                      type="checkbox"
                      role="switch"
                      class="toggle-plugin-skill-input"
                      data-plugin-id="${escapeHtml(p.id)}"
                      data-skill-id="${escapeHtml(s.id)}"
                      aria-label="${escapeHtml(tr('cards.useInProjectAria', 'Use {name} in this project', { name: s.name }))}"
                      ${s.excludedInProject ? '' : 'checked'}
                    />
                    <span class="switch-slider"></span>
                  </label>
                </div>
                ${renderItemSummaryBlock(`subskill:${pluginScope}:${p.id}:${s.id}`, s, 95, 'subskill-desc')}
                ${renderUsageSnippet(s)}
                <div class="subskill-actions">
                  ${renderReadmeControl({ ...s, github: s.github || p.github }, subWalkthrough)}
                  <button class="secondary-btn mini-btn ask-ai-btn" type="button" data-ask-key="${escapeHtml(subAskKey)}">${escapeHtml(tr('cards.askAi', 'Ask AI'))}</button>
                  ${
                    p.scope !== 'project'
                      ? subAlreadyInProj
                        ? `<span class="tooltip-wrap" data-tooltip="${escapeHtml(tr('cards.inProjectTooltip', 'Already exists in This Project — edit the project copy directly or pause the global duplicate.'))}"><button class="secondary-btn mini-btn" type="button" disabled>${escapeHtml(tr('cards.inProjectBtn', 'In Project ✓'))}</button></span>`
                        : `<button class="secondary-btn mini-btn copy-to-project-btn" type="button" data-source-path="${escapeHtml(s.path)}" data-kind="skill" data-item-id="${escapeHtml(s.id)}" data-tooltip="${escapeHtml(tr('cards.copySkillToProjectTooltip', "Copy this skill into your active project's .agents/skills folder so you can customize it."))}">${escapeHtml(tr('cards.installToActiveProject', 'Install to Active Project'))}</button>`
                      : ''
                  }
                </div>
              </div>`;
              })
              .join('')}
          </div>
        </details>`
      : `<span class="empty-note-muted">${escapeHtml(tr('cards.noBundledSkills', 'No bundled skills inside this plugin.'))}</span>`;

  const alreadyCopiedPlugin = projectPluginIds.has(p.id);
  const copyPluginBtn =
    p.scope !== 'project'
      ? alreadyCopiedPlugin
        ? renderDisabledActionButton(
            tr('cards.installedInProject', 'Installed in Project ✓'),
            tr('cards.pluginAlreadyInProjectTooltip', 'Already copied into this project’s .agents/plugins folder.')
          )
        : `<button class="secondary-btn mini-btn copy-to-project-btn" type="button" data-source-path="${escapeHtml(p.path)}" data-kind="plugin" data-item-id="${escapeHtml(p.id)}" data-tooltip="${escapeHtml(tr('cards.copyPluginToProjectTooltip', "Copy this plugin into your active project's .agents/plugins folder."))}">${escapeHtml(tr('cards.installToActiveProject', 'Install to Active Project'))}</button>`
      : '';
  const pluginSubtitle =
    p.scope === 'project'
      ? tr('cards.projectPlugin', 'Project Plugin')
      : tr('cards.globalPlugin', 'Global Plugin');
  const pluginWalkthrough = {
    skillPath: p.skills[0]?.path || '',
    name: p.name,
    description: p.description,
    learnKey: p.watchKey,
    isLearned: p.isLearned,
    subtitle: pluginSubtitle,
    suggestedPrompts: p.suggestedPrompts || [],
    github: p.github,
    slashCommands: p.slashCommands || [],
    autoInfo: p.autoInfo || '',
    skills: p.skills || [],
  };
  const pluginReadmeBtn = renderReadmeControl(p, pluginWalkthrough);
  const openFolderBtn = renderOpenFolderControl(p.path);

  const isProtectedSelf = Boolean(p.isProtectedSelf);
  const protectedTooltip = tr(
    'cards.protectedTooltip',
    "Stays on automatically so the Side Panel doesn't unload itself. To remove this manager, open Settings → Uninstall."
  );
  const keepActiveInProjectOnly = Boolean(p.keepActiveInProjectOnly);
  const exemptionReason = p.projectOnlyExemptionReason || 'none';
  const isDefaultIdeUi = exemptionReason === 'ide-ui';
  const zeroSkillsNote =
    p.skills.length === 0
      ? tr('cards.exemptZeroSkillsNote', ' (0 bundled skills — skill token budget stays unchanged.)')
      : '';
  const exemptionBadgeHtml =
    p.scope !== 'project' && !isProtectedSelf && keepActiveInProjectOnly
      ? isDefaultIdeUi
        ? `<span class="badge badge-ide-ui" data-tooltip="${escapeHtml(tr('cards.ideUiExemptTooltip', 'IDE UI / sidecar plugin — stays On automatically when Project-Only Mode pauses your other Global tools.'))}">${escapeHtml(tr('cards.ideUiExempt', 'IDE UI · Exempt'))}</span>`
        : `<span class="badge badge-ide-ui" data-tooltip="${escapeHtml(tr('cards.exemptBadgeTooltip', 'Stays On when Project-Only Mode pauses your other Global tools.'))}">${escapeHtml(tr('cards.exemptBadge', 'Exempt from Project-Only'))}</span>`
      : '';
  const keepProjectOnlyTooltip = isDefaultIdeUi
    ? tr(
        'cards.exemptTipIdeUi',
        'IDE UI / sidecar plugin — stays On when Project-Only Mode pauses your other Global tools.{zeroNote} Click to allow Project-Only Mode to pause it.',
        { zeroNote: zeroSkillsNote }
      )
    : keepActiveInProjectOnly
      ? tr(
          'cards.exemptTipOn',
          'Stays On when Project-Only Mode pauses your other Global tools.{zeroNote} Click to remove exemption.',
          { zeroNote: zeroSkillsNote }
        )
      : tr(
          'cards.exemptTipOff',
          'Stays On when Project-Only Mode pauses your other Global tools.{zeroNote} Click to exempt this global plugin.',
          { zeroNote: zeroSkillsNote }
        );
  const keepProjectOnlyBtnHtml =
    p.scope !== 'project' && !isProtectedSelf
      ? `<button
            class="secondary-btn mini-btn keep-project-only-btn ${keepActiveInProjectOnly ? 'is-active' : ''}"
            type="button"
            data-plugin-id="${escapeHtml(p.id)}"
            data-keep-active="${keepActiveInProjectOnly ? 'true' : 'false'}"
            aria-pressed="${keepActiveInProjectOnly ? 'true' : 'false'}"
            data-tooltip="${escapeHtml(keepProjectOnlyTooltip)}"
          >${escapeHtml(keepActiveInProjectOnly ? tr('cards.exemptBtnOn', 'Exempt from Project-Only: On') : tr('cards.exemptBtnOff', 'Exempt from Project-Only'))}</button>`
      : '';
  const exemptionHelperHtml =
    p.scope !== 'project' && !isProtectedSelf && keepActiveInProjectOnly
      ? `<span class="exemption-helper-note">${escapeHtml(
          p.skills.length === 0
            ? tr('cards.exemptHelperZero', 'Stays On when Project-Only Mode pauses your other Global tools · 0 skills (token budget unchanged).')
            : tr('cards.exemptHelper', 'Stays On when Project-Only Mode pauses your other Global tools.')
        )}</span>`
      : '';

  const skillCountBadge =
    p.skills.length === 1
      ? tr('cards.skillCountOne', '1 skill')
      : tr('cards.skillCountMany', '{count} skills', { count: p.skills.length });

  return `
    <article class="item-card" data-watch-key="${escapeHtml(p.watchKey || '')}">
      <div class="item-top">
        ${renderCardTitle(p, pluginWalkthrough)}
        <div class="badge-row">
          <span class="badge ${p.scope === 'project' ? 'badge-on' : 'badge-accent'}">${escapeHtml(p.scope === 'project' ? tr('cards.installedInProject', 'Installed in Project ✓') : tr('cards.installedGlobally', 'Installed Globally'))}</span>
          ${p.scope !== 'project' && alreadyCopiedPlugin ? `<span class="badge badge-on" data-tooltip="${escapeHtml(tr('cards.inThisProjectTooltip', 'Also installed inside your currently active project (.agents/plugins).'))}">${escapeHtml(tr('cards.inThisProject', 'In This Project ✓'))}</span>` : ''}
          ${isProtectedSelf ? `<span class="badge badge-protected" data-tooltip="${escapeHtml(protectedTooltip)}">${escapeHtml(tr('cards.protectedManager', 'Protected (This Manager)'))}</span>` : ''}
          ${exemptionBadgeHtml}
          ${p.isPinned ? `<span class="badge badge-accent">${escapeHtml(tr('cards.pinned', 'Pinned'))}</span>` : ''}
          ${p.isNew ? `<span class="badge badge-new">${escapeHtml(tr('cards.new', 'New'))}</span>` : ''}
          ${p.isLearned ? `<span class="badge badge-on">${escapeHtml(tr('cards.learned', 'Learned'))}</span>` : ''}
          ${renderItemHealthBadges(p.watchKey)}
          <span class="badge badge-accent">${escapeHtml(skillCountBadge)}</span>
        </div>
      </div>

      <div class="card-controls-row">
        <div class="card-controls-left">
          <label class="switch ${isProtectedSelf ? 'switch-protected' : ''}" data-tooltip="${
            isProtectedSelf
              ? escapeHtml(protectedTooltip)
              : p.scope === 'project'
                ? escapeHtml(tr('cards.toggleProjectPluginTooltip', 'Turn this project plugin On or Off inside this project only.'))
                : escapeHtml(tr('cards.toggleGlobalPluginTooltip', 'Turn this plugin On or Off globally across Antigravity.'))
          }">
            <input
              type="checkbox"
              role="switch"
              class="toggle-plugin-input"
              data-plugin-id="${escapeHtml(p.id)}"
              data-scope="${escapeHtml(p.scope || 'global')}"
              aria-label="${escapeHtml(tr('cards.toggleAria', 'Toggle {name}', { name: p.name }))}"
              ${p.enabled || isProtectedSelf ? 'checked' : ''}
              ${isProtectedSelf ? 'disabled' : ''}
            />
            <span class="switch-slider"></span>
            <span class="switch-label-text">${escapeHtml(p.enabled || isProtectedSelf ? tr('common.on', 'On') : tr('common.off', 'Off'))}</span>
          </label>
          <button
            class="secondary-btn btn-subtle open-walkthrough-btn"
            type="button"
            data-path="${escapeHtml(p.skills[0]?.path || '')}"
            data-name="${escapeHtml(p.name)}"
            data-desc="${escapeHtml(p.description)}"
            data-learn-key="${escapeHtml(p.watchKey)}"
            data-learned="${p.isLearned ? 'true' : 'false'}"
            data-prompts="${escapeHtml(JSON.stringify(p.suggestedPrompts || []))}"
            data-github="${escapeHtml(JSON.stringify(p.github || null))}"
            data-ask-key="${escapeHtml(askKey)}"
            data-subtitle="${escapeHtml(pluginSubtitle)}"
            data-tooltip="${escapeHtml(tr('cards.learnTooltip', 'View plain-English guide & copy-paste prompts.'))}"
          >${escapeHtml(tr('cards.learn', 'Learn'))}</button>
          <button class="secondary-btn btn-subtle ask-ai-btn" type="button" data-ask-key="${escapeHtml(askKey)}" data-tooltip="${escapeHtml(tr('cards.askAiTooltip', 'Get a beginner-friendly prompt to paste into ChatGPT, Gemini, or Claude.'))}">${escapeHtml(tr('cards.askAi', 'Ask AI'))}</button>
        </div>
        <div class="card-controls-right">
          ${
            p.watchKey
              ? `<button class="secondary-btn btn-subtle mini-btn hide-item-btn" type="button" data-watch-key="${escapeHtml(p.watchKey)}" data-tooltip="${escapeHtml(tr('cards.hideTooltip', "Hide from this project's active view (reversible anytime)."))}">${escapeHtml(tr('cards.hide', 'Hide'))}</button>`
              : ''
          }
          <button
            class="icon-action-btn pin-btn ${p.isPinned ? 'pinned' : ''}"
            type="button"
            data-key="${escapeHtml(p.watchKey)}"
            data-pinned="${p.isPinned ? 'true' : 'false'}"
            aria-label="${escapeHtml(p.isPinned ? tr('cards.unpinAria', 'Unpin plugin') : tr('cards.pinAria', 'Pin plugin to top'))}"
            data-tooltip="${escapeHtml(p.isPinned ? tr('cards.unpinTooltip', 'Unpin from top of list.') : tr('cards.pinTooltip', 'Pin to keep this item at the top of the list.'))}"
          >${PIN_ICON_SVG}</button>
          ${
            isProtectedSelf
              ? `<span class="tooltip-wrap" data-tooltip="${escapeHtml(tr('cards.uninstallViaSettingsTooltip', 'To remove this manager safely, open Settings → Uninstall.'))}"><button class="icon-action-btn trash" type="button" disabled aria-label="${escapeHtml(tr('cards.uninstallViaSettingsAria', 'Uninstall via Settings'))}">${TRASH_ICON_SVG}</button></span>`
              : `<button
            class="icon-action-btn trash delete-item-btn"
            type="button"
            data-path="${escapeHtml(p.path)}"
            data-label="${escapeHtml(p.name)}"
            data-kind="plugin"
            aria-label="${escapeHtml(tr('cards.moveToTrashAria', 'Move {name} to Trash', { name: p.name }))}"
            data-tooltip="${escapeHtml(tr('cards.moveToTrashTooltip', 'Move safely to Trash (never permanently deleted).'))}"
          >${TRASH_ICON_SVG}</button>`
          }
        </div>
      </div>

      ${renderCompatAndGithubRow(p)}
      ${renderItemTagsRow(p, { isAdvanced })}
      ${renderItemSummaryBlock(descId, p)}
      ${renderUsageSnippet(p)}

      <div class="card-footer">
        ${bundledHtml}
        ${
          copyPluginBtn || pluginReadmeBtn || openFolderBtn || keepProjectOnlyBtnHtml
            ? `<div class="card-actions">${keepProjectOnlyBtnHtml}${pluginReadmeBtn}${openFolderBtn}${copyPluginBtn}</div>`
            : ''
        }
        ${exemptionHelperHtml}
      </div>
    </article>
  `;
}

export function renderPluginsSection(plugins, title = tr('manage.sectionGlobalPlugins', 'Installed Plugins (Global)'), ctx = {}) {
  const sorted = sortPluginsActiveFirst(plugins);
  const hideProjectDupes = Boolean(ctx.hideInstalledInProject);
  const filtered = sorted.filter(
    (p) =>
      !(hideProjectDupes && p.scope !== 'project' && ctx.projectPluginIds?.has(p.id)) &&
      matchesItemFilters(p) &&
      matchesManageItem(p)
  );

  if (filtered.length === 0) {
    return `
      <section>
        <div class="section-header">
          <h2>${escapeHtml(title)}</h2>
          <span class="section-count">${escapeHtml(tr('manage.zeroShown', '0 shown'))}</span>
        </div>
        <div class="empty-state">
          <strong>${escapeHtml(tr('manage.emptyPluginsTitle', 'No matching plugins found'))}</strong>
          ${escapeHtml(tr('manage.emptyPluginsBody', 'Clear filters or search, or click + Install above to add a plugin.'))}
        </div>
      </section>
    `;
  }

  const cards = filtered.map((p) => renderPluginCard(p, ctx)).join('');
  const countLabel =
    filtered.length === 1
      ? tr('manage.pluginCountOne', '1 plugin')
      : tr('manage.pluginCountMany', '{count} plugins', { count: filtered.length });
  return `
    <section>
      <div class="section-header">
        <h2>${escapeHtml(title)}</h2>
        <span class="section-count">${escapeHtml(countLabel)}</span>
      </div>
      <div class="cards-grid">${cards}</div>
    </section>
  `;
}

export function renderSkillCard(
  s,
  scope,
  { projectSkillIds = new Set(), globalSkillIds = new Set(), isAdvanced = false } = {}
) {
  const descId = `${scope}:${s.id}`;
  const skillKindLabel =
    scope === 'global'
      ? tr('manage.kindGlobalSkill', 'Global Skill')
      : tr('manage.kindProjectSkill', 'Project Skill');
  const askKey = registerAskAi(descId, {
    name: s.name,
    kindLabel: skillKindLabel,
    description: s.description,
    autoInfo: s.autoInfo,
    slashCommands: s.slashCommands,
    github: s.github,
  });
  const targetLabel =
    scope === 'global'
      ? tr('cards.moveToProject', 'Move to Project')
      : tr('cards.moveToGlobal', 'Move to Global');
  const toScope = scope === 'global' ? 'project' : 'global';
  const alreadyCopiedSkill = scope === 'global' && projectSkillIds.has(s.id);
  const moveConflict =
    (scope === 'project' && globalSkillIds.has(s.id)) || (scope === 'global' && projectSkillIds.has(s.id));
  const skillWalkthrough = {
    skillPath: s.path,
    name: s.name,
    description: s.description,
    learnKey: s.learnKey,
    isLearned: s.isLearned,
    subtitle: skillKindLabel,
    github: s.github,
    slashCommands: s.slashCommands || [],
    autoInfo: s.autoInfo || '',
  };

  return `
    <article class="item-card draggable-skill" draggable="true" data-skill-id="${escapeHtml(s.id)}" data-scope="${scope}" data-enabled="${s.enabled}" data-watch-key="${escapeHtml(s.watchKey || '')}">
      <div class="item-top">
        ${renderCardTitle(s, skillWalkthrough)}
        <div class="badge-row">
          <span class="badge ${scope === 'project' ? 'badge-on' : 'badge-accent'}">${escapeHtml(scope === 'project' ? tr('cards.installedInProject', 'Installed in Project ✓') : tr('cards.installedGlobally', 'Installed Globally'))}</span>
          ${scope === 'global' && alreadyCopiedSkill ? `<span class="badge badge-on" data-tooltip="${escapeHtml(tr('cards.inThisProjectSkillTooltip', 'Also installed inside your currently active project (.agents/skills).'))}">${escapeHtml(tr('cards.inThisProject', 'In This Project ✓'))}</span>` : ''}
          ${s.isPinned ? `<span class="badge badge-accent">${escapeHtml(tr('cards.pinned', 'Pinned'))}</span>` : ''}
          ${s.isNew ? `<span class="badge badge-new">${escapeHtml(tr('cards.new', 'New'))}</span>` : ''}
          ${s.isLearned ? `<span class="badge badge-on">${escapeHtml(tr('cards.learned', 'Learned'))}</span>` : ''}
          ${renderTokenBadge(s.watchKey)}
          ${renderItemHealthBadges(s.watchKey)}
        </div>
      </div>

      <div class="card-controls-row">
        <div class="card-controls-left">
          <label class="switch" data-tooltip="${escapeHtml(tr('cards.toggleSkillTooltip', 'Paused skills move safely into _disabled/ and can be turned back on anytime.'))}">
            <input
              type="checkbox"
              role="switch"
              class="toggle-skill-input"
              data-scope="${scope}"
              data-skill-id="${escapeHtml(s.id)}"
              aria-label="${escapeHtml(tr('cards.toggleAria', 'Toggle {name}', { name: s.name }))}"
              ${s.enabled ? 'checked' : ''}
            />
            <span class="switch-slider"></span>
            <span class="switch-label-text">${escapeHtml(s.enabled ? tr('common.on', 'On') : tr('common.paused', 'Paused'))}</span>
          </label>
          <button
            class="secondary-btn btn-subtle open-walkthrough-btn"
            type="button"
            data-path="${escapeHtml(s.path)}"
            data-name="${escapeHtml(s.name)}"
            data-desc="${escapeHtml(s.description)}"
            data-learn-key="${escapeHtml(s.learnKey)}"
            data-learned="${s.isLearned ? 'true' : 'false'}"
            data-github="${escapeHtml(JSON.stringify(s.github || null))}"
            data-ask-key="${escapeHtml(askKey)}"
            data-subtitle="${escapeHtml(skillKindLabel)}"
            data-tooltip="${escapeHtml(tr('cards.learnTooltip', 'View plain-English guide & copy-paste prompts.'))}"
          >${escapeHtml(tr('cards.learn', 'Learn'))}</button>
          <button class="secondary-btn btn-subtle ask-ai-btn" type="button" data-ask-key="${escapeHtml(askKey)}" data-tooltip="${escapeHtml(tr('cards.askAiTooltip', 'Get a beginner-friendly prompt to paste into ChatGPT, Gemini, or Claude.'))}">${escapeHtml(tr('cards.askAi', 'Ask AI'))}</button>
        </div>
        <div class="card-controls-right">
          ${
            s.watchKey
              ? `<button class="secondary-btn btn-subtle mini-btn hide-item-btn" type="button" data-watch-key="${escapeHtml(s.watchKey)}" data-tooltip="${escapeHtml(tr('cards.hideTooltip', "Hide from this project's active view (reversible anytime)."))}">${escapeHtml(tr('cards.hide', 'Hide'))}</button>`
              : ''
          }
          <button
            class="icon-action-btn pin-btn ${s.isPinned ? 'pinned' : ''}"
            type="button"
            data-key="${escapeHtml(s.watchKey)}"
            data-pinned="${s.isPinned ? 'true' : 'false'}"
            aria-label="${escapeHtml(s.isPinned ? tr('cards.unpinSkillAria', 'Unpin skill') : tr('cards.pinSkillAria', 'Pin skill to top'))}"
            data-tooltip="${escapeHtml(s.isPinned ? tr('cards.unpinTooltip', 'Unpin from top of list.') : tr('cards.pinSkillTooltip', 'Pin to keep this skill at the top.'))}"
          >${PIN_ICON_SVG}</button>
          <button
            class="icon-action-btn trash delete-item-btn"
            type="button"
            data-path="${escapeHtml(s.path)}"
            data-label="${escapeHtml(s.name)}"
            data-kind="skill"
            aria-label="${escapeHtml(tr('cards.moveToTrashAria', 'Move {name} to Trash', { name: s.name }))}"
            data-tooltip="${escapeHtml(tr('cards.moveToTrashTooltip', 'Move safely to Trash (never permanently deleted).'))}"
          >${TRASH_ICON_SVG}</button>
        </div>
      </div>

      ${renderCompatAndGithubRow(s)}
      ${renderItemTagsRow(s, { isAdvanced })}
      ${renderItemSummaryBlock(descId, s)}
      ${renderUsageSnippet(s)}

      <div class="card-footer">
        <div class="card-actions">
          ${renderReadmeControl(s, skillWalkthrough)}
          ${renderOpenFolderControl(s.path)}
          ${
            scope === 'global'
              ? alreadyCopiedSkill
                ? renderDisabledActionButton(
                    tr('cards.inProjectBtn', 'In Project ✓'),
                    tr('cards.inProjectSkillTooltip', 'Already copied into This Project — edit the project copy directly or remove it first.')
                  )
                : `<button class="secondary-btn copy-to-project-btn" type="button" data-source-path="${escapeHtml(s.path)}" data-kind="skill" data-item-id="${escapeHtml(s.id)}" data-tooltip="${escapeHtml(tr('cards.copyGlobalSkillToProjectTooltip', "Copy this global skill into your active project's .agents/skills folder."))}">${escapeHtml(tr('cards.installToActiveProject', 'Install to Active Project'))}</button>`
              : ''
          }
          ${
            moveConflict
              ? renderDisabledActionButton(
                  targetLabel,
                  scope === 'project'
                    ? tr('cards.moveConflictProject', 'Already exists in Global — moving it would create a conflict or overwrite your global copy.')
                    : tr('cards.moveConflictGlobal', 'Already exists in This Project — moving it would conflict with your local copy.')
                )
              : `<button class="secondary-btn move-skill-btn" type="button" data-from-scope="${scope}" data-to-scope="${toScope}" data-skill-id="${escapeHtml(s.id)}" data-enabled="${s.enabled}" data-tooltip="${escapeHtml(tr('cards.moveSkillTooltip', 'Move this skill between your Global folder and this Project.'))}">${escapeHtml(targetLabel)}</button>`
          }
          ${
            isAdvanced && (state.agentsData?.detected?.length || 0) > 1
              ? `<button class="secondary-btn btn-subtle sync-to-agent-btn" type="button" data-source-path="${escapeHtml(s.path)}" data-skill-id="${escapeHtml(s.id)}" data-tooltip="${escapeHtml(tr('cards.syncToAgentTooltip', 'Copy this skill safely into another detected AI coding agent.'))}">${escapeHtml(tr('cards.syncToAgent', 'Sync to Agent'))}</button>`
              : ''
          }
          ${s.hasScripts ? `<span class="badge badge-off" data-tooltip="${escapeHtml(tr('cards.scriptsTooltip', 'This skill includes helper scripts.'))}">${escapeHtml(tr('cards.scriptsBadge', 'Scripts'))}</span>` : ''}
        </div>
      </div>
    </article>
  `;
}

export function renderSkillsSection(title, scope, skills, emptyTip, ctx = {}) {
  const hideProjectDupes = scope === 'global' && Boolean(ctx.hideInstalledInProject);
  const filtered = skills.filter(
    (s) => !(hideProjectDupes && ctx.projectSkillIds?.has(s.id)) && matchesItemFilters(s) && matchesManageItem(s)
  );

  const body =
    skills.length === 0
      ? `<div class="empty-state"><strong>${escapeHtml(tr('manage.emptyFolderTitle', 'Nothing in this folder yet'))}</strong>${escapeHtml(emptyTip)}</div>`
      : filtered.length === 0
        ? `<div class="empty-state"><strong>${escapeHtml(tr('manage.emptyMatchingSkillsTitle', 'No matching skills'))}</strong>${escapeHtml(tr('manage.emptyMatchingSkillsBody', 'Try clearing the current search or filters.'))}</div>`
        : `<div class="cards-grid">${filtered.map((s) => renderSkillCard(s, scope, ctx)).join('')}</div>`;

  const bulkButtons =
    scope === 'project'
      ? `<div class="bulk-actions-row">
          <button id="bulkProjectSkillsOnBtn" class="secondary-btn mini-btn" type="button" data-tooltip="${escapeHtml(tr('manage.toggleAllOnTooltip', 'Turn On all project skills and plugin sub-skills for this project.'))}">${escapeHtml(tr('manage.toggleAllOn', 'Toggle All On'))}</button>
          <button id="bulkProjectSkillsOffBtn" class="secondary-btn mini-btn" type="button" data-tooltip="${escapeHtml(tr('manage.toggleAllOffTooltip', 'Pause all project skills and plugin sub-skills for this project.'))}">${escapeHtml(tr('manage.toggleAllOff', 'Toggle All Off'))}</button>
        </div>`
      : '';

  return `
    <section class="section-drop-target" data-drop-scope="${scope}">
      <div class="section-header">
        <div>
          <h2>${escapeHtml(title)}</h2>
          <span class="section-count">${escapeHtml(tr('manage.dragSkillsHint', '{count} (drag skills here to move)', { count: filtered.length }))}</span>
        </div>
        ${bulkButtons}
      </div>
      ${body}
    </section>
  `;
}
