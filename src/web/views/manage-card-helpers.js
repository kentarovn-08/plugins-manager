import { getTagsById, registerDocsTarget, state } from '../core/state.js';
import { escapeHtml, FOLDER_ICON_SVG, tr } from '../core/ui-utils.js';
import { matchesFeatureQuery } from '../components/manage-search.js';

export function friendlyTriggerInfo(trigger) {
  switch (trigger) {
    case 'directory_always_on':
      return {
        label: tr('triggers.dirAlwaysOnLabel', 'Folder instructions'),
        tip: tr('triggers.dirAlwaysOnTip', 'Plain Markdown guide that applies automatically inside this folder.'),
      };
    case 'always_on':
      return {
        label: tr('triggers.alwaysOnLabel', 'Always active'),
        tip: tr('triggers.alwaysOnTip', 'trigger: always_on — Antigravity reads this rule in every chat.'),
      };
    case 'model_decision':
      return {
        label: tr('triggers.modelDecisionLabel', 'Loads when helpful'),
        tip: tr('triggers.modelDecisionTip', 'trigger: model_decision — Loaded only when relevant to your request.'),
      };
    case 'glob':
      return {
        label: tr('triggers.globLabel', 'Specific file types'),
        tip: tr('triggers.globTip', 'trigger: glob — Loaded only when editing matching file types.'),
      };
    case 'manual':
      return {
        label: tr('triggers.manualLabel', 'Manual only'),
        tip: tr('triggers.manualTip', 'trigger: manual — Only active when you @mention it.'),
      };
    case 'cross_tool':
      return {
        label: tr('triggers.crossToolLabel', 'Claude Code guide'),
        tip: tr('triggers.crossToolTip', 'Shared Markdown instructions for Claude Code (excluded from Antigravity Rules budget).'),
      };
    default:
      return {
        label: tr('triggers.unknownLabel', 'Needs trigger check'),
        tip: tr('triggers.unknownTip', 'Rule files in rules/*.md should define a trigger: header.'),
      };
  }
}

export function matchesQuery(text) {
  if (!state.query) return true;
  return String(text || '').toLowerCase().includes(state.query);
}

export function matchesManageItem(item) {
  return matchesFeatureQuery(item, state.query, getTagsById());
}

export function matchesItemFilters(item) {
  if (state.filterGroup !== 'all' && item.functionGroup?.id !== state.filterGroup) return false;
  if (state.filterTier !== 'all' && item.publisherTier?.id !== state.filterTier) return false;
  if (state.filterTag !== 'all' && !(Array.isArray(item.tags) && item.tags.includes(state.filterTag))) return false;
  return true;
}

export function renderItemHealthBadges(key) {
  const flags = state.scan?.health?.itemFlags?.[key];
  if (!Array.isArray(flags) || flags.length === 0) return '';
  return flags
    .map((flag) => {
      if (flag === 'conflict') {
        return `<span class="badge badge-danger" data-tooltip="${escapeHtml(tr('cards.badgeConflictTooltip', 'Shares a command, folder link, or role with another active item. See the Conflict Advisor above.'))}">${escapeHtml(tr('cards.badgeConflict', 'Conflict'))}</span>`;
      }
      if (flag === 'mega-bundle') {
        return `<span class="badge badge-warn" data-tooltip="${escapeHtml(tr('cards.badgeMegaBundleTooltip', 'Mega-Bundle: loads 10+ active skills at once. Open Customize below and keep only the 1–2 you need.'))}">${escapeHtml(tr('cards.badgeMegaBundle', 'Mega-Bundle'))}</span>`;
      }
      if (flag === 'hijacky') {
        return `<span class="badge badge-warn" data-tooltip="${escapeHtml(tr('cards.badgeAggressiveTooltip', 'Aggressive Trigger wording (e.g. MUST ALWAYS use) can override Antigravity unexpectedly.'))}">${escapeHtml(tr('cards.badgeAggressive', 'Aggressive Trigger'))}</span>`;
      }
      return `<span class="badge badge-warn" data-tooltip="${escapeHtml(tr('cards.badgeBloatTooltip', 'Uses a large share of your 20,000-token customization budget. Turn off unused items to keep Antigravity snappy.'))}">${escapeHtml(tr('cards.badgeBloat', 'Context Bloat'))}</span>`;
    })
    .join('');
}

export function renderTokenBadge(key) {
  const tok = state.scan?.health?.skillTokensByKey?.[key];
  if (typeof tok !== 'number' || tok <= 0) return '';
  return `<span class="badge badge-off" data-tooltip="${escapeHtml(tr('cards.tokenBadgeTooltip', 'Estimated context tokens this skill adds when active (~3.5 chars/token + Antigravity prompt wrapper).'))}">${escapeHtml(tr('cards.tokensShort', '~{tokens} tok', { tokens: tok }))}</span>`;
}

export function renderUsageSnippet(item) {
  const howToUse = escapeHtml(tr('cards.howToUse', 'How to use:'));
  const cmds = Array.isArray(item.slashCommands) ? item.slashCommands.slice(0, 2) : [];
  if (cmds.length > 0) {
    const orWord = escapeHtml(tr('cards.usageOr', ' or '));
    const formattedCmds = cmds.map((c) => `<code>${escapeHtml(c)}</code>`).join(orWord);
    const body = tr('cards.usageTypeCmds', 'Type {cmds} in chat', { cmds: '__CMDS__' }).replace(
      '__CMDS__',
      formattedCmds
    );
    return `<div class="usage-snippet"><strong>${howToUse}</strong> ${body}</div>`;
  }
  const mentionHtml = `<code>@${escapeHtml(item.name || item.id)}</code>`;
  const body = escapeHtml(
    tr('cards.usageMention', 'Mention {mention} or ask a matching task in chat', { mention: '__MENTION__' })
  ).replace('__MENTION__', mentionHtml);
  return `<div class="usage-snippet"><strong>${howToUse}</strong> ${body}</div>`;
}

export function renderReadmeControl(item, walkthroughItem = null) {
  const docPath = item.docPath || item.readmePath;
  if (docPath) {
    const docsKey = registerDocsTarget(`doc:${docPath}:${item.id || item.name}`, {
      docPath,
      title: item.name,
      githubUrl: item.github?.repoUrl || '',
      walkthroughItem,
    });
    return `<button class="secondary-btn btn-subtle mini-btn open-docs-btn" type="button" data-docs-key="${escapeHtml(docsKey)}" data-tooltip="${escapeHtml(tr('cards.docsTooltip', "Read this item's documentation inside the app."))}">${escapeHtml(tr('cards.docs', 'Docs'))}</button>`;
  }
  if (item.github?.repoUrl) {
    return `<a class="secondary-btn btn-subtle mini-btn repo-btn-link" href="${escapeHtml(item.github.repoUrl)}#readme" target="_blank" rel="noopener noreferrer" data-tooltip="${escapeHtml(tr('cards.docsExtTooltip', "Open this project's README on GitHub."))}">${escapeHtml(tr('cards.docsExt', 'Docs ↗'))}</a>`;
  }
  return '';
}

export function renderOpenFolderControl(targetPath) {
  if (!targetPath) return '';
  const label = tr('cards.openFolder', 'Open Folder');
  const tip = tr('cards.openFolderTooltip', 'Open this item’s folder on your computer.');
  return `<button class="icon-action-btn open-folder-btn" type="button" data-folder-path="${escapeHtml(targetPath)}" data-tooltip="${escapeHtml(tip)}" aria-label="${escapeHtml(label)}">${FOLDER_ICON_SVG}</button>`;
}

export function renderCardTitle(item, walkthroughItem = null) {
  const docPath = item.docPath || item.readmePath;
  if (!docPath) {
    return `<div class="item-title">${escapeHtml(item.name)}</div>`;
  }
  const docsKey = registerDocsTarget(`title:${item.watchKey || item.id || item.name}:${docPath}`, {
    docPath,
    title: item.name,
    githubUrl: item.github?.repoUrl || '',
    walkthroughItem,
  });
  return `<button class="item-title item-title-btn open-docs-btn" type="button" data-docs-key="${escapeHtml(docsKey)}" data-tooltip="${escapeHtml(tr('cards.openDocsTitleTooltip', 'Click to open documentation inside the app.'))}">${escapeHtml(item.name)}</button>`;
}

export function renderItemTagsRow(item, { isAdvanced = false } = {}) {
  if (!item.watchKey) return '';
  const allTags = state.scan?.tags || [];
  const tagsById = getTagsById();
  const assignedIds = Array.isArray(item.tags) ? item.tags : [];
  const badgesHtml = assignedIds
    .map((id) => tagsById.get(id))
    .filter(Boolean)
    .map(
      (tag) =>
        `<span class="badge tag-pill tag-color-${escapeHtml(tag.color || 'blue')}">${escapeHtml(tag.name)}</span>`
    )
    .join('');

  if (!isAdvanced) {
    return badgesHtml ? `<div class="badge-row">${badgesHtml}</div>` : '';
  }

  const isOpen = state.openTagAssignerKey === item.watchKey;
  const assignerHtml = isOpen
    ? `<div class="tag-assign-strip">
        ${
          allTags.length === 0
            ? `<span class="empty-note-muted">${escapeHtml(tr('tags.noneInAssigner', 'No tags yet. Open ⋯ → Manage Tags to create one.'))}</span>`
            : allTags
                .map((tag) => {
                  const has = assignedIds.includes(tag.id);
                  return `<button class="filter-pill assign-tag-chip ${has ? 'active' : ''}" type="button" data-watch-key="${escapeHtml(item.watchKey)}" data-tag-id="${escapeHtml(tag.id)}" data-assigned="${has ? 'true' : 'false'}">${has ? '✓ ' : '+ '}${escapeHtml(tag.name)}</button>`;
                })
                .join('')
        }
      </div>`
    : '';

  return `
    <div class="badge-row">
      ${badgesHtml}
      <button class="text-link-btn btn-subtle toggle-tag-assigner-btn" type="button" data-watch-key="${escapeHtml(item.watchKey)}">${escapeHtml(isOpen ? tr('tags.doneTagging', 'Done tagging') : tr('tags.addTag', '+ Tag'))}</button>
    </div>
    ${assignerHtml}
  `;
}

export function renderCompatAndGithubRow(item) {
  const compat = item.compatibility || {
    id: 'universal',
    label: tr('server.compat.universal', 'Universal'),
    tooltip: '',
  };
  const compatClass =
    compat.id === 'native' ? 'badge-on' : compat.id === 'universal' ? 'badge-accent' : 'badge-warn';
  const compatBadge = `<span class="badge ${compatClass}" data-tooltip="${escapeHtml(compat.tooltip || '')}">${escapeHtml(compat.label)}</span>`;
  const tier = item.publisherTier;
  const tierBadge =
    tier && tier.id !== 'local'
      ? `<span class="badge badge-off" data-tooltip="${escapeHtml(tier.tooltip || '')}">${escapeHtml(tier.label)}</span>`
      : '';
  const groupBadge = item.functionGroup?.label
    ? `<span class="badge badge-off">${escapeHtml(item.functionGroup.label)}</span>`
    : '';

  if (!item.github) {
    const linkerOpen = state.openRepoLinkers.has(item.watchKey);
    const searchUrl = `https://github.com/search?q=${encodeURIComponent(`${item.name} antigravity`)}&type=repositories`;
    return `
      <div class="badge-row">
        ${compatBadge}
        ${tierBadge}
        ${groupBadge}
        <span class="badge badge-off" data-tooltip="${escapeHtml(tr('cards.localNoRepoTooltip', 'No GitHub repository link was found in this folder.'))}">${escapeHtml(tr('cards.localNoRepo', 'Local / No Repo Linked'))}</span>
        <a class="repo-link" href="${searchUrl}" target="_blank" rel="noopener noreferrer" data-tooltip="${escapeHtml(tr('cards.searchOnGithubTooltip', 'Search GitHub for this repo.'))}">${escapeHtml(tr('cards.searchOnGithub', 'Search on GitHub'))}</a>
        ${
          item.watchKey
            ? `<button class="text-link-btn toggle-linker-btn" type="button" data-key="${escapeHtml(item.watchKey)}">${escapeHtml(tr('cards.linkRepo', 'Link Repo'))}</button>`
            : ''
        }
      </div>
      ${
        linkerOpen
          ? `<div class="repo-inline-linker" data-key="${escapeHtml(item.watchKey)}">
              <input class="text-input compact-input inline-repo-input" type="text" placeholder="${escapeHtml(tr('cards.repoInputPlaceholder', 'owner/repo or https://github.com/...'))}" aria-label="${escapeHtml(tr('cards.repoInputAria', 'GitHub repo URL'))}" />
              <button class="primary-btn mini-btn save-inline-repo-btn" type="button" data-key="${escapeHtml(item.watchKey)}">${escapeHtml(tr('common.save', 'Save'))}</button>
            </div>`
          : ''
      }
    `;
  }

  const starsPart =
    typeof item.github.stars === 'number'
      ? ` <span class="badge badge-accent" data-tooltip="${escapeHtml(tr('cards.cachedStarsTooltip', 'Cached GitHub stars (click Refresh GitHub Data in Health tab to update).'))}">★ ${item.github.stars.toLocaleString()}</span>`
      : '';

  return `
    <div class="badge-row">
      ${compatBadge}
      ${tierBadge}
      ${groupBadge}
      <a class="repo-link" href="${escapeHtml(item.github.repoUrl)}" target="_blank" rel="noopener noreferrer" data-tooltip="${escapeHtml(tr('cards.openRepoTooltip', 'Open {owner}/{repo} on GitHub.', { owner: item.github.owner, repo: item.github.repo }))}">
        ${escapeHtml(item.github.owner)}/${escapeHtml(item.github.repo)}
      </a>
      ${starsPart}
    </div>
  `;
}

export function renderDescriptionBlock(id, description, clampLen = 115, extraClass = '') {
  const text = String(description || '');
  const isLong = text.length > clampLen;
  const expanded = state.expandedDescs.has(id);
  const clampClass = isLong && !expanded ? 'clamped' : '';
  const toggleBtn = isLong
    ? `<button class="text-link-btn toggle-desc-btn" type="button" data-desc-id="${escapeHtml(id)}">${escapeHtml(expanded ? tr('cards.showLess', 'Show less') : tr('cards.showMore', 'Show more'))}</button>`
    : '';
  return `<p class="item-desc ${extraClass} ${clampClass}">${escapeHtml(text)}</p>${toggleBtn}`;
}

export function renderItemSummaryBlock(id, item, clampLen = 115, extraClass = '') {
  if (item.summarySource === 'auto' && item.autoInfo) {
    return `
      <div class="badge-row"><span class="badge badge-accent" data-tooltip="${escapeHtml(tr('cards.autoDetectedInfoTooltip', "Detected automatically from this folder's README, commands, or script files."))}">${escapeHtml(tr('cards.autoDetectedInfo', 'Auto-detected info'))}</span></div>
      ${renderDescriptionBlock(id, item.autoInfo, clampLen, extraClass)}
    `;
  }
  if (item.summarySource === 'missing' || /^No (short )?summary/i.test(String(item.description || ''))) {
    const descText =
      item.summarySource === 'missing' || /^No (short )?summary/i.test(String(item.description || ''))
        ? tr('cards.noSummaryYet', item.description || 'No short summary written yet.')
        : item.description;
    return `<p class="item-desc empty-note-muted ${extraClass}">${escapeHtml(descText)}</p>`;
  }
  return renderDescriptionBlock(id, item.description, clampLen, extraClass);
}

export function renderSubagentCard(agent, { isAdvanced = false } = {}) {
  const tokKey = agent.readOnly
    ? `plugin-agent:${agent.sourcePlugin}:${agent.id}`
    : `agent:${agent.scope}:${agent.id}`;
  const tok = state.scan?.health?.subagentTokensByKey?.[tokKey] || 0;
  const scopeLabel = agent.readOnly
    ? tr('cards.subagentPluginScope', 'Plugin: {name}', { name: agent.pluginName || agent.sourcePlugin })
    : agent.scope === 'project'
      ? tr('common.thisProject', 'This Project')
      : tr('common.global', 'Global');

  const controlsHtml = agent.readOnly
    ? `<span class="badge badge-off" data-tooltip="${escapeHtml(tr('cards.subagentReadOnlyTooltip', 'Bundled inside a plugin. Turn the parent plugin On or Off to manage it.'))}">${escapeHtml(tr('cards.subagentReadOnlyBadge', 'Managed with plugin (read-only)'))}</span>`
    : `<label class="switch" data-tooltip="${escapeHtml(tr('cards.subagentToggleTooltip', 'Pause this static subagent by moving its file into _disabled/.'))}">
        <input
          type="checkbox"
          role="switch"
          class="toggle-subagent-input"
          data-agent-id="${escapeHtml(agent.id)}"
          data-scope="${escapeHtml(agent.scope)}"
          aria-label="${escapeHtml(tr('cards.toggleAria', 'Toggle {name}', { name: agent.name }))}"
          ${agent.enabled ? 'checked' : ''}
        />
        <span class="switch-slider"></span>
        <span class="switch-label-text">${escapeHtml(agent.enabled ? tr('common.on', 'On') : tr('common.paused', 'Paused'))}</span>
      </label>`;

  const modelHtml = isAdvanced
    ? agent.readOnly
      ? `<span class="badge badge-off">${escapeHtml(tr('cards.subagentModelBadge', 'Model: {model}', { model: agent.model || 'inherit' }))}</span>`
      : `<label class="subagent-model-wrap">
          <span class="muted" style="font-size:11px;">${escapeHtml(tr('cards.subagentModelLabel', 'Model:'))}</span>
          <select class="select-input compact-select subagent-model-select" data-agent-path="${escapeHtml(agent.path)}" data-scope="${escapeHtml(agent.scope)}" aria-label="${escapeHtml(tr('cards.subagentModelAria', 'Model tier for {name}', { name: agent.name }))}">
            ${['inherit', 'flash', 'pro']
              .map(
                (m) =>
                  `<option value="${m}" ${(agent.model || 'inherit') === m ? 'selected' : ''}>${m}</option>`
              )
              .join('')}
          </select>
        </label>`
    : '';

  return `
    <article class="item-card">
      <div class="item-top">
        <div class="item-title">${escapeHtml(agent.name)}</div>
        <div class="badge-row">
          <span class="badge ${agent.scope === 'project' ? 'badge-on' : 'badge-accent'}">${escapeHtml(scopeLabel)}</span>
          ${tok > 0 ? `<span class="badge badge-off" data-tooltip="${escapeHtml(tr('cards.subagentTokenTooltip', 'Estimated context tokens added when active.'))}">${escapeHtml(tr('cards.tokensShort', '~{tokens} tok', { tokens: tok }))}</span>` : ''}
        </div>
      </div>
      <div class="card-controls-row">
        ${controlsHtml}
        ${modelHtml}
      </div>
      <p class="item-desc ${agent.description ? '' : 'empty-note-muted'}">${escapeHtml(agent.description || tr('cards.noSummaryYet', 'No short summary written yet.'))}</p>
    </article>
  `;
}

export function renderSubagentsSection(agents, { isAdvanced = false } = {}) {
  const filtered = agents.filter((a) => matchesManageItem(a));
  const countLabel =
    filtered.length === 1
      ? tr('manage.agentCountOne', '1 agent')
      : tr('manage.agentCountMany', '{count} agents', { count: filtered.length });
  return `
    <section>
      <div class="section-header">
        <h2>${escapeHtml(tr('manage.subagentsTitle', 'Custom Subagents'))}</h2>
        <span class="section-count">${escapeHtml(countLabel)}</span>
      </div>
      <div class="subagent-note-box">
        ${escapeHtml(tr('manage.subagentsNotePrefix', 'Static agent files ('))}<code>agents/*.md</code>${escapeHtml(tr('manage.subagentsNoteMid', ') are managed here. Live runtime subagents spawned during a chat are handled automatically by Antigravity via'))} <code>/agents</code>.
      </div>
      ${
        agents.length === 0
          ? `<div class="empty-state"><strong>${escapeHtml(tr('manage.subagentsEmptyTitle', 'No static subagents found'))}</strong>${escapeHtml(tr('manage.subagentsEmptyBodyBefore', 'Create a Markdown file inside'))} <code>~/.gemini/config/agents/</code> ${escapeHtml(tr('manage.subagentsEmptyBodyMid', 'or'))} <code>.agents/agents/</code> ${escapeHtml(tr('manage.subagentsEmptyBodyAfter', 'to configure a custom subagent.'))}</div>`
          : filtered.length === 0
            ? `<div class="empty-state"><strong>${escapeHtml(tr('manage.subagentsFilterEmptyTitle', 'No matching subagents'))}</strong>${escapeHtml(tr('manage.subagentsFilterEmptyBody', 'Clear search or filters to see your subagents.'))}</div>`
            : `<div class="cards-grid">${filtered.map((a) => renderSubagentCard(a, { isAdvanced })).join('')}</div>`
      }
    </section>
  `;
}

export function renderRuleCard(r) {
  const kb = (r.sizeBytes / 1024).toFixed(1);
  const tInfo = friendlyTriggerInfo(r.trigger);
  const warnHtml = r.warnings.length
    ? `<div class="warning-box">${escapeHtml(r.warnings.join(' '))}</div>`
    : '';
  return `
    <article class="item-card">
      <div class="item-top">
        <div class="item-title">${escapeHtml(r.name)}</div>
        <span class="badge badge-accent" data-tooltip="${escapeHtml(tInfo.tip)}">${escapeHtml(tInfo.label)}</span>
      </div>
      ${renderDescriptionBlock(`rule:${r.id}`, r.description || tr('cards.ruleDefaultDesc', 'Instructions that guide how Antigravity works here.'))}
      ${warnHtml}
      <div class="card-footer">
        <div class="card-controls-row">
          <span class="badge badge-off" data-tooltip="${escapeHtml(tr('cards.ruleCapTooltip', 'Antigravity caps each rule file at 24 KB.'))}">${kb} KB</span>
          <div class="card-actions">
            ${renderOpenFolderControl(r.path)}
            <button class="secondary-btn mini-btn edit-rule-link" type="button" data-rule-path="${escapeHtml(r.path)}">${escapeHtml(tr('cards.editInRuleEditor', 'Edit in Rule Editor'))}</button>
          </div>
        </div>
      </div>
    </article>
  `;
}

export function renderRulesSection(title, rules, emptyTip) {
  const filtered = rules.filter((r) => matchesQuery(r.name) || matchesQuery(r.description));

  if (rules.length === 0) {
    return `
      <section>
        <div class="section-header">
          <h2>${escapeHtml(title)}</h2>
          <span class="section-count">0</span>
        </div>
        <div class="empty-state">
          <strong>${escapeHtml(tr('manage.noRulesTitle', 'No rule files here yet'))}</strong>
          ${escapeHtml(emptyTip)}
        </div>
      </section>
    `;
  }

  const cards = filtered.map((r) => renderRuleCard(r)).join('');
  return `
    <section>
      <div class="section-header">
        <h2>${escapeHtml(title)}</h2>
        <span class="section-count">${filtered.length}</span>
      </div>
      <div class="cards-grid">${cards}</div>
    </section>
  `;
}
