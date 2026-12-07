#!/usr/bin/env node
import os from 'node:os';
import path from 'node:path';
import { resolveManagerPaths } from '../server/config.mjs';
import { detectEnvironment, isDirectEntrypoint, normalizeUserPath } from '../server/environment.mjs';
import { scanEnvironment } from '../server/scanner.mjs';
import {
  togglePluginEnabled,
  toggleProjectPluginEnabled,
  toggleStandaloneSkill,
} from '../server/toggles.mjs';
import { PresetsStore, applyPreset } from '../server/tags-presets.mjs';
import { analyzeHealth } from '../server/health.mjs';
import { detectConflictsAndDuplicates } from '../server/duplicates.mjs';
import { detectStaleConfigs } from '../server/dashboard-advisor.mjs';
import { installRegistryRepo } from '../server/leaderboard.mjs';
import { parseGithubUrl } from '../server/github-meta.mjs';
import { detectInstalledAgents, loadAgentsRegistry } from '../server/agents-registry.mjs';

const VALUE_FLAGS = new Set([
  'scope',
  'project',
  'kind',
  'gemini-dir',
  'data-dir',
  'branch',
]);

/**
 * Parses CLI flags and positional arguments without third-party dependencies.
 */
export function parseCliArgs(argv = []) {
  const positionals = [];
  const flags = {
    json: false,
    yes: false,
    help: false,
    scope: '',
    project: '',
    kind: '',
    geminiDir: '',
    dataDir: '',
    branch: '',
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = String(argv[i] ?? '');
    if (token === '--') {
      positionals.push(...argv.slice(i + 1).map(String));
      break;
    }
    if (token === '-h' || token === '--help') {
      flags.help = true;
      continue;
    }
    if (token === '--json') {
      flags.json = true;
      continue;
    }
    if (token === '--yes' || token === '-y') {
      flags.yes = true;
      continue;
    }
    if (token.startsWith('--')) {
      const eqIdx = token.indexOf('=');
      const rawKey = eqIdx >= 0 ? token.slice(2, eqIdx) : token.slice(2);
      const val = eqIdx >= 0 ? token.slice(eqIdx + 1) : String(argv[i + 1] ?? '');
      if (VALUE_FLAGS.has(rawKey)) {
        if (eqIdx < 0) i += 1;
        if (rawKey === 'scope') flags.scope = val;
        else if (rawKey === 'project') flags.project = val;
        else if (rawKey === 'kind') flags.kind = val;
        else if (rawKey === 'gemini-dir') flags.geminiDir = val;
        else if (rawKey === 'data-dir') flags.dataDir = val;
        else if (rawKey === 'branch') flags.branch = val;
        continue;
      }
      throw new Error(`Unknown option "--${rawKey}". Run "agy-manager --help" to see supported options.`);
    }
    positionals.push(token);
  }

  return { positionals, flags };
}

function formatHelpText() {
  return [
    'agy-manager — 100% local CLI for Antigravity skills, plugins, rules & agents',
    '',
    'Usage:',
    '  agy-manager list [--scope global|project|all] [--project <dir>] [--json]',
    '  agy-manager enable <id> [--kind plugin|skill] [--scope global|project] [--project <dir>] [--json]',
    '  agy-manager disable <id> [--kind plugin|skill] [--scope global|project] [--project <dir>] [--json]',
    '  agy-manager preset list [--json]',
    '  agy-manager preset apply <name-or-id> [--project <dir>] [--json]',
    '  agy-manager install <github-url-or-slug> [--scope global|project] [--project <dir>] [--yes] [--json]',
    '  agy-manager doctor [--project <dir>] [--json]',
    '',
    'Safety:',
    '  - Config and skill edits automatically create timestamped .bak backups.',
    '  - "install" previews changes first unless "--yes" is passed.',
    '',
  ].join('\n');
}

function resolveRuntimeContext(flags, io) {
  const env = io.env || process.env;
  const homeDir = io.homeDir || os.homedir();
  const envInfo = io.envInfo || detectEnvironment();

  const resolveOptPath = (raw) => {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return '';
    return path.resolve(normalizeUserPath(trimmed, envInfo, { homedir: homeDir }));
  };

  const projectDir = resolveOptPath(flags.project || env.AGY_MANAGER_PROJECT_DIR || '');
  const geminiDir = resolveOptPath(flags.geminiDir || env.AGY_MANAGER_GEMINI_DIR || '');
  const dataDir = resolveOptPath(flags.dataDir || env.AGY_MANAGER_DATA_DIR || '');

  const paths = resolveManagerPaths({
    ...(geminiDir ? { geminiDir } : {}),
    ...(dataDir ? { dataDir } : {}),
    ...(projectDir ? { defaultProjectDir: projectDir } : {}),
  });

  return {
    envInfo,
    homeDir,
    projectDir: projectDir || paths.defaultProjectDir,
    paths,
  };
}

function filterByScope(items = [], scope = 'all') {
  if (scope === 'global') return items.filter((item) => (item.scope || 'global') === 'global');
  if (scope === 'project') return items.filter((item) => item.scope === 'project');
  return items;
}

async function handleList(flags, ctx) {
  const scope = flags.scope || 'all';
  if (!['all', 'global', 'project'].includes(scope)) {
    throw new Error('Scope must be "global", "project", or "all".');
  }

  const scan = await scanEnvironment({
    environment: ctx.envInfo,
    geminiDir: ctx.paths.geminiDir,
    dataDir: ctx.paths.dataDir,
    defaultProjectDir: ctx.paths.defaultProjectDir,
    projectDir: ctx.projectDir,
  });

  const plugins = filterByScope(scan.plugins || [], scope);
  const skills = [
    ...(scope === 'project' ? [] : (scan.globalSkills || []).map((s) => ({ ...s, scope: 'global' }))),
    ...(scope === 'global' ? [] : (scan.projectSkills || []).map((s) => ({ ...s, scope: 'project' }))),
  ];
  const rules = [
    ...(scope === 'project' ? [] : scan.globalRules || []),
    ...(scope === 'global' ? [] : scan.projectRules || []),
  ];

  const payload = {
    ok: true,
    scope,
    activeProjectDir: scan.activePaths.activeProjectDir,
    plugins: plugins.map((p) => ({
      id: p.id,
      name: p.name,
      scope: p.scope || 'global',
      enabled: Boolean(p.enabled),
      bundledSkills: (p.skills || []).length,
    })),
    skills: skills.map((s) => ({
      id: s.id,
      name: s.name,
      scope: s.scope || 'global',
      enabled: Boolean(s.enabled),
    })),
    rules: rules.map((r) => ({
      id: r.id,
      name: r.name,
      scope: r.scope || 'project',
      trigger: r.trigger || 'manual',
    })),
    summary: {
      plugins: plugins.length,
      skills: skills.length,
      rules: rules.length,
    },
  };

  if (flags.json) return { code: 0, text: `${JSON.stringify(payload, null, 2)}\n` };

  const lines = [
    `Active project: ${payload.activeProjectDir}`,
    `Scope filter: ${scope}`,
    '',
    `Plugins (${payload.plugins.length}):`,
    ...(payload.plugins.length > 0
      ? payload.plugins.map(
          (p) =>
            `  [${p.enabled ? 'ON' : 'PAUSED'}] ${p.id} (${p.scope}, ${p.bundledSkills} bundled skill${p.bundledSkills === 1 ? '' : 's'})`
        )
      : ['  (none)']),
    '',
    `Standalone Skills (${payload.skills.length}):`,
    ...(payload.skills.length > 0
      ? payload.skills.map((s) => `  [${s.enabled ? 'ON' : 'PAUSED'}] ${s.id} (${s.scope})`)
      : ['  (none)']),
    '',
    `Rules (${payload.rules.length}):`,
    ...(payload.rules.length > 0
      ? payload.rules.map((r) => `  - ${r.name} (${r.scope}, trigger: ${r.trigger})`)
      : ['  (none)']),
    '',
  ];
  return { code: 0, text: lines.join('\n') };
}

async function handleToggle(targetId, desiredEnabled, flags, ctx) {
  const id = String(targetId || '').trim();
  if (!id) {
    throw new Error(`Please provide an item id, e.g. "agy-manager ${desiredEnabled ? 'enable' : 'disable'} <id>".`);
  }
  if (flags.kind && flags.kind !== 'plugin' && flags.kind !== 'skill') {
    throw new Error('Option "--kind" must be "plugin" or "skill".');
  }
  if (flags.scope && flags.scope !== 'global' && flags.scope !== 'project') {
    throw new Error('Option "--scope" must be "global" or "project".');
  }

  const scan = await scanEnvironment({
    environment: ctx.envInfo,
    geminiDir: ctx.paths.geminiDir,
    dataDir: ctx.paths.dataDir,
    defaultProjectDir: ctx.paths.defaultProjectDir,
    projectDir: ctx.projectDir,
  });

  const candidates = [];
  for (const p of scan.plugins || []) {
    if (p.id === id) {
      candidates.push({ kind: 'plugin', scope: p.scope || 'global', item: p });
    }
  }
  for (const s of scan.globalSkills || []) {
    if (s.id === id) {
      candidates.push({ kind: 'skill', scope: 'global', item: s });
    }
  }
  for (const s of scan.projectSkills || []) {
    if (s.id === id) {
      candidates.push({ kind: 'skill', scope: 'project', item: s });
    }
  }

  const filtered = candidates.filter((c) => {
    if (flags.kind && c.kind !== flags.kind) return false;
    if (flags.scope && c.scope !== flags.scope) return false;
    return true;
  });

  if (filtered.length === 0) {
    throw new Error(
      `Could not find "${id}"${flags.kind ? ` (${flags.kind})` : ''}${flags.scope ? ` in ${flags.scope} scope` : ''}. Run "agy-manager list" to see installed IDs.`
    );
  }
  if (filtered.length > 1) {
    const hints = filtered.map((c) => `--kind ${c.kind} --scope ${c.scope}`).join(' or ');
    throw new Error(`Multiple items matched "${id}". Please specify ${hints}.`);
  }

  const target = filtered[0];
  const alreadyMatches = Boolean(target.item.enabled) === desiredEnabled;
  if (!alreadyMatches) {
    if (target.kind === 'plugin' && target.scope === 'global') {
      await togglePluginEnabled({
        configJsonPath: ctx.paths.configJsonPath,
        backupDir: ctx.paths.backupDir,
        pluginId: id,
        enabled: desiredEnabled,
      });
    } else if (target.kind === 'plugin' && target.scope === 'project') {
      await toggleProjectPluginEnabled({
        projectDir: ctx.projectDir,
        pluginId: id,
        enabled: desiredEnabled,
      });
    } else {
      const skillsDir =
        target.scope === 'project'
          ? path.join(ctx.projectDir, '.agents', 'skills')
          : ctx.paths.globalSkillsDir;
      await toggleStandaloneSkill({
        skillsDir,
        skillId: id,
        enabled: desiredEnabled,
      });
    }
  }

  const payload = {
    ok: true,
    id,
    kind: target.kind,
    scope: target.scope,
    enabled: desiredEnabled,
    unchanged: alreadyMatches,
    message: alreadyMatches
      ? `"${id}" (${target.scope} ${target.kind}) is already ${desiredEnabled ? 'enabled' : 'paused'}.`
      : `${desiredEnabled ? 'Enabled' : 'Paused'} ${target.scope} ${target.kind} "${id}".`,
  };

  if (flags.json) return { code: 0, text: `${JSON.stringify(payload, null, 2)}\n` };
  return { code: 0, text: `${payload.message}\n` };
}

async function handlePreset(subcommand, target, flags, ctx) {
  const store = new PresetsStore(ctx.paths.presetsFile);
  const presets = await store.list();

  if (!subcommand || subcommand === 'list') {
    const payload = {
      ok: true,
      presets: presets.map((p) => ({
        id: p.id,
        name: p.name,
        scope: p.scope,
        projectDir: p.projectDir || null,
        createdAt: p.createdAt || null,
      })),
    };
    if (flags.json) return { code: 0, text: `${JSON.stringify(payload, null, 2)}\n` };
    const lines = [
      `Saved Presets (${presets.length}):`,
      ...(presets.length > 0
        ? presets.map((p) => `  - ${p.name} [${p.id}] (${p.scope})`)
        : ['  (none saved yet)']),
      '',
    ];
    return { code: 0, text: lines.join('\n') };
  }

  if (subcommand === 'apply') {
    const query = String(target || '').trim();
    if (!query) {
      throw new Error('Please specify a preset name or ID, e.g. "agy-manager preset apply <name-or-id>".');
    }
    const lower = query.toLowerCase();
    const matched =
      presets.find((p) => p.id === query) ||
      presets.find((p) => String(p.name || '').toLowerCase() === lower);
    if (!matched) {
      throw new Error(`Preset "${query}" was not found. Run "agy-manager preset list" to see available presets.`);
    }

    const result = await applyPreset({
      preset: matched,
      paths: ctx.paths,
      projectDir: ctx.projectDir,
    });
    const payload = {
      ok: true,
      presetId: matched.id,
      presetName: matched.name,
      scope: matched.scope,
      appliedCount: result.appliedCount,
      message: `Applied preset "${matched.name}" (${result.appliedCount} change${result.appliedCount === 1 ? '' : 's'}).`,
    };
    if (flags.json) return { code: 0, text: `${JSON.stringify(payload, null, 2)}\n` };
    return { code: 0, text: `${payload.message}\n` };
  }

  throw new Error(`Unknown preset action "${subcommand}". Use "preset list" or "preset apply <name-or-id>".`);
}

async function handleInstall(rawTarget, flags, ctx, io) {
  const input = String(rawTarget || '').trim();
  if (!input) {
    throw new Error('Please provide a GitHub repository URL or owner/repo slug, e.g. "agy-manager install owner/repo".');
  }

  const scope = flags.scope || 'global';
  if (scope !== 'global' && scope !== 'project') {
    throw new Error('Install "--scope" must be "global" or "project".');
  }

  const parsed = parseGithubUrl(input, { allowShorthand: true });
  if (
    !parsed ||
    !parsed.owner ||
    !parsed.repo ||
    parsed.owner === '.' ||
    parsed.owner === '..' ||
    parsed.repo === '.' ||
    parsed.repo === '..' ||
    parsed.owner.includes('..') ||
    parsed.repo.includes('..')
  ) {
    throw new Error('Please enter a valid GitHub repository URL or owner/repo slug.');
  }

  const destBase =
    scope === 'project'
      ? path.join(path.resolve(ctx.projectDir), '.agents', 'skills')
      : ctx.paths.pluginsDir;
  const destPreview = path.join(destBase, parsed.repo);

  if (!flags.yes) {
    const preview = {
      ok: true,
      preview: true,
      slug: `${parsed.owner}/${parsed.repo}`,
      repoUrl: parsed.repoUrl,
      targetScope: scope,
      destinationPreview: destPreview,
      telemetry: 'zero-telemetry direct GitHub download',
      message: `Preview: would install "${parsed.owner}/${parsed.repo}" into ${scope} (${destPreview}). Re-run with --yes to install.`,
    };
    if (flags.json) return { code: 0, text: `${JSON.stringify(preview, null, 2)}\n` };
    return {
      code: 0,
      text: [
        `Install Preview (no files changed):`,
        `  Repository : ${preview.slug} (${preview.repoUrl})`,
        `  Scope      : ${scope}`,
        `  Destination: ${destPreview}`,
        `  Privacy    : Direct GitHub download (zero third-party telemetry)`,
        '',
        'Re-run with "--yes" to proceed with installation.',
        '',
      ].join('\n'),
    };
  }

  const installed = await installRegistryRepo({
    owner: parsed.owner,
    repo: parsed.repo,
    defaultBranch: flags.branch || 'main',
    targetScope: scope,
    projectDir: ctx.projectDir,
    paths: ctx.paths,
    execFileImpl: io.execFileImpl,
    fetchImpl: io.fetchImpl,
  });

  if (flags.json) return { code: 0, text: `${JSON.stringify(installed, null, 2)}\n` };
  return { code: 0, text: `${installed.message}\n` };
}

async function handleDoctor(flags, ctx) {
  const [scan, registry] = await Promise.all([
    scanEnvironment({
      environment: ctx.envInfo,
      geminiDir: ctx.paths.geminiDir,
      dataDir: ctx.paths.dataDir,
      defaultProjectDir: ctx.paths.defaultProjectDir,
      projectDir: ctx.projectDir,
    }),
    loadAgentsRegistry({
      registryFile: ctx.paths.agentsRegistryFile,
      customAgentsFile: ctx.paths.customAgentsFile,
    }),
  ]);

  const { duplicates, conflicts } = detectConflictsAndDuplicates(scan);
  const health = analyzeHealth(scan, conflicts);
  const stale = detectStaleConfigs(scan);
  const agents = await detectInstalledAgents({
    registry,
    homeDir: ctx.homeDir,
    projectDir: ctx.projectDir,
    envInfo: ctx.envInfo,
  });

  const payload = {
    ok: true,
    activeProjectDir: scan.activePaths.activeProjectDir,
    rulesBudget: health.rulesBudget,
    customizationsBudget: health.customizationsBudget,
    duplicatesCount: duplicates.length,
    conflictsCount: conflicts.length,
    staleCount: stale.length,
    detectedAgentsCount: agents.detectedCount,
    totalSupportedAgents: agents.totalSupported,
    duplicates: duplicates.map((d) => ({ id: d.id, title: d.title, count: d.items?.length || 0 })),
    conflicts: conflicts.map((c) => ({ id: c.id, kind: c.kind, title: c.title })),
    stale: stale.map((s) => ({ key: s.key, name: s.name, kind: s.kind, scope: s.scope, ageDays: s.ageDays })),
    detectedAgents: agents.detected.map((a) => ({ id: a.id, name: a.name, custom: Boolean(a.custom) })),
  };

  if (flags.json) return { code: 0, text: `${JSON.stringify(payload, null, 2)}\n` };

  const lines = [
    `Antigravity Doctor Report (${payload.activeProjectDir})`,
    `  Rules Budget         : ${payload.rulesBudget.tokens} / ${payload.rulesBudget.limit} tokens (${payload.rulesBudget.percent}%)`,
    `  Customizations Budget: ${payload.customizationsBudget.tokens} / ${payload.customizationsBudget.limit} tokens (${payload.customizationsBudget.percent}%)`,
    `  Duplicates / Conflicts: ${payload.duplicatesCount} duplicate group(s), ${payload.conflictsCount} overlap/conflict(s)`,
    `  Stale Configs (>90d) : ${payload.staleCount} item(s)`,
    `  Detected AI Agents   : ${payload.detectedAgentsCount} of ${payload.totalSupportedAgents} supported (${payload.detectedAgents.map((a) => a.name).join(', ') || 'none'})`,
    '',
  ];
  return { code: 0, text: lines.join('\n') };
}

/**
 * Runs the `agy-manager` companion CLI and returns an exit code.
 */
export async function runCli(argv = [], io = {}) {
  const stdout = io.stdout || ((text) => process.stdout.write(text));
  const stderr = io.stderr || ((text) => process.stderr.write(text));

  try {
    const { positionals, flags } = parseCliArgs(argv);
    const command = positionals[0] || 'help';

    if (flags.help || command === 'help') {
      stdout(formatHelpText());
      return 0;
    }

    const ctx = resolveRuntimeContext(flags, io);
    let result;

    if (command === 'list') {
      result = await handleList(flags, ctx);
    } else if (command === 'enable') {
      result = await handleToggle(positionals[1], true, flags, ctx);
    } else if (command === 'disable') {
      result = await handleToggle(positionals[1], false, flags, ctx);
    } else if (command === 'preset') {
      result = await handlePreset(positionals[1], positionals[2], flags, ctx);
    } else if (command === 'install') {
      result = await handleInstall(positionals[1], flags, ctx, io);
    } else if (command === 'doctor') {
      result = await handleDoctor(flags, ctx);
    } else {
      throw new Error(`Unknown command "${command}". Run "agy-manager --help" for usage.`);
    }

    stdout(result.text);
    return result.code;
  } catch (err) {
    stderr(`Error: ${err?.message || 'Unexpected command failure.'}\n`);
    return 1;
  }
}

const isMain = isDirectEntrypoint(process.argv[1], import.meta.url);
if (isMain) {
  process.exitCode = await runCli(process.argv.slice(2));
}
