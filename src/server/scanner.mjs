import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveManagerPaths } from './config.mjs';
import { parseFrontmatter } from './yaml-lite.mjs';
import { classifyCompatibility } from './analyzer.mjs';
import { detectEnvironment, isPathInsideOrEqual, normalizeComparePath, pathsEqual } from './environment.mjs';
import { detectGithubRepo } from './github-meta.mjs';
import { listFilesSafe, listSubdirs, readJsonSafe, scanMcpConfig } from './mcp-manager.mjs';
import { ts } from './i18n-server.mjs';

export function isSandboxPath(dirPath) {
  if (!dirPath) return false;
  const tmpRoots = Array.from(new Set([path.resolve(os.tmpdir()), '/tmp']));
  return tmpRoots.some((t) => isPathInsideOrEqual(dirPath, t));
}

const VALID_RULE_TRIGGERS = new Set(['always_on', 'model_decision', 'glob', 'manual']);
const MAX_RULE_BYTES = 24000;
const IGNORED_PATH_TOKENS = new Set([
  '/api', '/bin', '/dev', '/docs', '/etc', '/home', '/lib', '/mnt', '/opt', '/src', '/tmp', '/usr', '/var',
]);

async function pathExists(targetPath) {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function readTextSafe(filePath) {
  try {
    return await fs.readFile(filePath, 'utf8');
  } catch {
    return '';
  }
}

function extractSlashCommands(text, { isFrontmatter = false } = {}) {
  const found = new Set();
  const source = String(text || '');
  const re = isFrontmatter
    ? /(?:^|[\s(`"'*])(\/[a-z][a-z0-9-]{1,28})(?=$|[\s.,:;)`'"*])/gm
    : /(?:trigger:|commands?:|\b(?:use|run|invoke|type|with)\b)\s+[`"']?(\/[a-z][a-z0-9-]{1,28})(?=$|[\s.,:;)`'"*])/gim;
  let m;
  while ((m = re.exec(source)) !== null) {
    const cmd = m[1].toLowerCase();
    if (!IGNORED_PATH_TOKENS.has(cmd)) found.add(cmd);
    if (found.size >= 8) break;
  }
  return Array.from(found);
}

function extractFirstParagraph(markdown) {
  const withoutFm = String(markdown || '')
    .replace(/^---\r?\n[\s\S]*?\r?\n---/, '')
    .replace(/<!--[\s\S]*?-->/g, ' ');
  const lines = withoutFm.split(/\r?\n/);
  const buf = [];
  let inCode = false;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.startsWith('```')) {
      inCode = !inCode;
      continue;
    }
    if (inCode) continue;
    if (!line) {
      if (buf.length > 0) break;
      continue;
    }
    if (
      line.startsWith('#') ||
      line.startsWith('[![') ||
      line.startsWith('![') ||
      /^[-=*_]{3,}$/.test(line) ||
      line.startsWith('>') ||
      /^\|[\s:-]+\|/.test(line)
    ) {
      continue;
    }
    const clean = line
      .replace(/<[^>]+>/g, ' ')
      .replace(/!\[[^\]]*\]\([^)]+\)/g, ' ')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();
    if (
      !clean ||
      clean.length < 18 ||
      /^(sponsored by|proudly sponsored|backed by|support us|translations?:)/i.test(clean) ||
      /\b(sponsored by|proudly sponsored by)\b/i.test(clean) ||
      (clean.includes('|') && /(english|中文|日本語|español|français|deutsch|한국어)/i.test(clean))
    ) {
      continue;
    }
    buf.push(clean);
    if (buf.join(' ').length >= 140) break;
  }
  const combined = buf.join(' ').trim();
  if (!combined) return '';
  return combined.length > 180 ? `${combined.slice(0, 177).trimEnd()}...` : combined;
}

async function buildAutoFallbackSummary({
  searchDirs = [],
  rawMarkdown = '',
  frontmatterText = '',
  hasDescription = false,
  scriptNames = [],
  extraNotes = [],
}) {
  let readmeText = '';
  let readmePath = null;
  for (const dir of searchDirs) {
    if (!dir) continue;
    for (const candidate of ['README_EN.md', 'README.md', 'readme.md']) {
      const candidatePath = path.join(dir, candidate);
      const txt = await readTextSafe(candidatePath);
      if (txt) {
        readmeText = txt;
        readmePath = candidatePath;
        break;
      }
    }
    if (readmeText) break;
  }

  const slashCommands = Array.from(
    new Set([
      ...extractSlashCommands(frontmatterText, { isFrontmatter: true }),
      ...extractSlashCommands(`${rawMarkdown}\n${readmeText}`),
    ])
  ).slice(0, 8);
  if (hasDescription) {
    return { summarySource: 'manifest', autoInfo: null, slashCommands, readmePath };
  }

  const parts = [];
  const snippet = extractFirstParagraph(readmeText) || extractFirstParagraph(rawMarkdown);
  if (snippet) parts.push(snippet);
  if (slashCommands.length > 0) parts.push(`Commands: ${slashCommands.join(', ')}`);
  if (scriptNames.length > 0) parts.push(`Scripts: ${scriptNames.slice(0, 3).join(', ')}`);
  for (const note of extraNotes) {
    if (note) parts.push(note);
  }

  if (parts.length === 0) {
    return { summarySource: 'missing', autoInfo: null, slashCommands, readmePath };
  }
  return { summarySource: 'auto', autoInfo: parts.join(' • '), slashCommands, readmePath };
}

async function readSingleAgentFile(fullPath, file, { scope, sourcePlugin, readOnly, enabled }) {
  const [stat, raw] = await Promise.all([fs.stat(fullPath), fs.readFile(fullPath, 'utf8')]);
  const parsed = parseFrontmatter(raw);
  const id = file.replace(/\.md$/, '');
  const name = String(parsed.frontmatter.name || id);
  const description = String(parsed.frontmatter.description || '').trim();
  const model = String(parsed.frontmatter.model || 'inherit').trim() || 'inherit';
  const metaBytes = Buffer.byteLength(`${name}: ${description}\n`, 'utf8');
  return {
    id,
    name,
    description,
    model,
    scope,
    sourcePlugin,
    readOnly: Boolean(readOnly),
    enabled: Boolean(enabled),
    path: fullPath,
    metaBytes: Math.max(metaBytes, 120),
    sizeBytes: stat.size,
    mtimeMs: stat.mtimeMs,
  };
}

async function scanAgentFiles(
  agentsDir,
  { scope = 'global', sourcePlugin = null, readOnly = false, parentEnabled = true } = {}
) {
  const agents = [];
  const activeFiles = await listFilesSafe(agentsDir);
  for (const file of activeFiles.sort()) {
    if (!file.endsWith('.md')) continue;
    try {
      agents.push(
        await readSingleAgentFile(path.join(agentsDir, file), file, {
          scope,
          sourcePlugin,
          readOnly,
          enabled: readOnly ? Boolean(parentEnabled) : true,
        })
      );
    } catch {
      // Ignore unreadable subagent definition
    }
  }

  if (!readOnly) {
    const disabledDir = path.join(agentsDir, '_disabled');
    const disabledFiles = await listFilesSafe(disabledDir);
    for (const file of disabledFiles.sort()) {
      if (!file.endsWith('.md')) continue;
      try {
        agents.push(
          await readSingleAgentFile(path.join(disabledDir, file), file, {
            scope,
            sourcePlugin,
            readOnly: false,
            enabled: false,
          })
        );
      } catch {
        // Ignore unreadable disabled subagent definition
      }
    }
  }
  return agents;
}

async function scanPluginRulesBytes(rulesDir) {
  const files = await listFilesSafe(rulesDir);
  let total = 0;
  for (const file of files) {
    if (!file.endsWith('.md')) continue;
    const fullPath = path.join(rulesDir, file);
    try {
      const [stat, raw] = await Promise.all([fs.stat(fullPath), fs.readFile(fullPath, 'utf8')]);
      const isInstruction = file === 'GEMINI.md' || file === 'AGENTS.md';
      const parsed = parseFrontmatter(raw);
      const trigger = isInstruction ? 'directory_always_on' : parsed.frontmatter.trigger || 'always_on';
      if (trigger === 'always_on' || trigger === 'directory_always_on') {
        total += stat.size;
      }
    } catch {
      // Ignore unreadable rule file
    }
  }
  return total;
}

function uriToPath(folderUri) {
  if (typeof folderUri !== 'string' || !folderUri.trim()) return null;
  if (folderUri.startsWith('file://')) {
    try {
      const fsPath = fileURLToPath(folderUri);
      if (/^[a-z]:[\\/]/.test(fsPath)) {
        return fsPath.charAt(0).toUpperCase() + fsPath.slice(1);
      }
      return fsPath;
    } catch {
      return null;
    }
  }
  return folderUri;
}

/**
 * Discovers Antigravity projects from ~/.gemini/config/projects/*.json plus custom saved projects.
 */
export async function discoverProjects({ projectsRegistryDir, customProjectsFile, fallbackProjectDir }) {
  const byPath = new Map();

  const registerProject = (projectPath, name, source, id = null) => {
    if (!projectPath) return;
    const raw = String(projectPath).trim();
    const normalized = /^[A-Za-z]:(?:[\\/]|$)/.test(raw)
      ? path.win32.resolve(raw).replace(/^[a-z]:/, (m) => m.toUpperCase())
      : path.resolve(raw);
    const compareKey = normalizeComparePath(normalized);
    if (!compareKey || byPath.has(compareKey)) return;
    const baseName = /^[A-Za-z]:(?:[\\/]|$)/.test(normalized)
      ? path.win32.basename(normalized)
      : path.basename(normalized);
    byPath.set(compareKey, {
      id: id || normalized,
      name: name || baseName || normalized,
      path: normalized,
      source,
    });
  };

  try {
    const files = await fs.readdir(projectsRegistryDir);
    for (const file of files.sort()) {
      if (!file.endsWith('.json')) continue;
      const data = await readJsonSafe(path.join(projectsRegistryDir, file));
      const resources = data?.projectResources?.resources;
      if (!Array.isArray(resources)) continue;
      for (const res of resources) {
        const uri = res?.folderUri || res?.gitFolder?.folderUri;
        const folderPath = uriToPath(uri);
        if (folderPath) {
          registerProject(folderPath, data?.name, 'antigravity', data?.id);
        }
      }
    }
  } catch {
    // Registry directory missing or unreadable — continue gracefully
  }

  const customList = await readJsonSafe(customProjectsFile, []);
  if (Array.isArray(customList)) {
    for (const item of customList) {
      if (item?.path) registerProject(item.path, item.name, 'custom');
    }
  }

  if (fallbackProjectDir) {
    registerProject(fallbackProjectDir, path.basename(fallbackProjectDir), 'workspace');
  }

  const projects = [];
  for (const proj of byPath.values()) {
    const exists = await pathExists(proj.path);
    projects.push({ ...proj, exists });
  }
  return projects.sort((a, b) => a.name.localeCompare(b.name));
}

async function resolveRealPathSafe(targetPath) {
  try {
    return await fs.realpath(targetPath);
  } catch {
    return targetPath;
  }
}

async function readSkillFolder(
  skillDir,
  folderName,
  { enabled, scope, pluginId = null, excludedInProject = false, agentsReposDir = '', lang = 'en' }
) {
  const skillMdPath = path.join(skillDir, 'SKILL.md');
  let raw = '';
  let hasSkillMd = false;
  try {
    raw = await fs.readFile(skillMdPath, 'utf8');
    hasSkillMd = true;
  } catch {
    // Missing SKILL.md
  }

  const parsed = parseFrontmatter(raw);
  const name = parsed.frontmatter.name || folderName;
  const manifestDesc = parsed.frontmatter.description ? String(parsed.frontmatter.description).trim() : '';
  const description = manifestDesc || ts(lang, 'server.scanner.noSkillSummary', {}, 'No short summary written yet.');
  const [hasScripts, hasReferences, scriptFiles, realPath, github, stat] = await Promise.all([
    pathExists(path.join(skillDir, 'scripts')),
    pathExists(path.join(skillDir, 'references')),
    listFilesSafe(path.join(skillDir, 'scripts')),
    resolveRealPathSafe(skillDir),
    scope === 'plugin'
      ? Promise.resolve(null)
      : detectGithubRepo(skillDir, { itemId: folderName, agentsReposDir }),
    fs.stat(hasSkillMd ? skillMdPath : skillDir).catch(() => null),
  ]);

  const { summarySource, autoInfo, slashCommands, readmePath } = await buildAutoFallbackSummary({
    searchDirs: [skillDir, !pathsEqual(realPath, skillDir) ? realPath : null],
    rawMarkdown: raw,
    frontmatterText: `${manifestDesc}\n${parsed.frontmatter['argument-hint'] || ''}`,
    hasDescription: Boolean(manifestDesc),
    scriptNames: scriptFiles,
    extraNotes: [hasReferences ? 'Includes reference docs' : null],
  });

  const bodyBytes = Buffer.byteLength(raw, 'utf8');
  const metaBytes = Buffer.byteLength(`${name} (${skillDir}/SKILL.md): ${description}\n`, 'utf8');

  const compatibility = classifyCompatibility(
    { hasSkillMd, hasScripts, hasReferences, rawText: raw },
    'skill',
    lang
  );

  return {
    id: folderName,
    name: String(name),
    description,
    summarySource,
    autoInfo,
    readmePath,
    skillMdPath: hasSkillMd ? skillMdPath : null,
    docPath: hasSkillMd ? skillMdPath : readmePath,
    slashCommands,
    metaBytes,
    bodyBytes,
    enabled,
    excludedInProject,
    scope,
    pluginId,
    path: skillDir,
    realPath,
    hasSkillMd,
    hasScripts,
    hasReferences,
    compatibility,
    github,
    mtimeMs: stat?.mtimeMs ?? null,
  };
}

/**
 * Scans standalone skills in a skills/ folder (active + _disabled/).
 */
export async function scanStandaloneSkills(skillsDir, scope, opts = {}) {
  const { agentsReposDir = '', lang = 'en' } = opts;
  const results = [];
  const activeDirs = await listSubdirs(skillsDir);
  for (const name of activeDirs.sort()) {
    if (name === '_disabled' || name.startsWith('.')) continue;
    results.push(await readSkillFolder(path.join(skillsDir, name), name, { enabled: true, scope, agentsReposDir, lang }));
  }

  const disabledDirs = await listSubdirs(path.join(skillsDir, '_disabled'));
  for (const name of disabledDirs.sort()) {
    if (name.startsWith('.')) continue;
    results.push(
      await readSkillFolder(path.join(skillsDir, '_disabled', name), name, {
        enabled: false,
        scope,
        agentsReposDir,
        lang,
      })
    );
  }
  return results;
}

async function readPluginFolder({
  pluginRoot,
  dirName,
  scope,
  forcedDisabled = false,
  configPlugins = {},
  excludedIds = new Set(),
  antigravityMcpDir = '',
  agentsReposDir = '',
  lang = 'en',
}) {
  const manifest =
    (await readJsonSafe(path.join(pluginRoot, 'plugin.json'), null)) ||
    (await readJsonSafe(path.join(pluginRoot, '.antigravity-plugin', 'plugin.json'), null)) ||
    (await readJsonSafe(path.join(pluginRoot, '.gemini-plugin', 'plugin.json'), null));
  if (!manifest) return null;

  const configEntry = scope === 'global' ? configPlugins[dirName] : null;
  const enabled = forcedDisabled
    ? false
    : typeof configEntry?.enabled === 'boolean'
      ? configEntry.enabled
      : manifest.disabled !== true;

  const skillsDir = path.join(pluginRoot, 'skills');
  const [realPath, realSkillsDir, bundledSkillDirs] = await Promise.all([
    resolveRealPathSafe(pluginRoot),
    resolveRealPathSafe(skillsDir),
    listSubdirs(skillsDir),
  ]);

  const skills = [];
  for (const skillName of bundledSkillDirs.sort()) {
    if (skillName.startsWith('.')) continue;
    const excluded = excludedIds.has(skillName) || excludedIds.has(`${dirName}:${skillName}`);
    skills.push(
      await readSkillFolder(path.join(skillsDir, skillName), skillName, {
        enabled,
        excludedInProject: excluded,
        scope: 'plugin',
        pluginId: dirName,
        lang,
      })
    );
  }

  const installedFrom = configEntry?.installProvenance || configEntry?.installedFrom || null;
  const [hasMcp, hasHooks, hasSidecars, hasRules, subagents, mcpServers, rulesBytes, github] = await Promise.all([
    pathExists(path.join(pluginRoot, 'mcp_config.json')),
    pathExists(path.join(pluginRoot, 'hooks.json')),
    pathExists(path.join(pluginRoot, 'sidecars')),
    pathExists(path.join(pluginRoot, 'rules')),
    scanAgentFiles(path.join(pluginRoot, 'agents'), {
      scope: 'plugin',
      sourcePlugin: dirName,
      readOnly: true,
      parentEnabled: enabled,
    }),
    scanMcpConfig(path.join(pluginRoot, 'mcp_config.json'), {
      scope: 'plugin',
      pluginId: dirName,
      pluginName: manifest.displayName || manifest.name || dirName,
      antigravityMcpDir,
    }),
    scanPluginRulesBytes(path.join(pluginRoot, 'rules')),
    detectGithubRepo(pluginRoot, { itemId: dirName, agentsReposDir, installedFrom }),
  ]);

  const manifestDesc = manifest.description ? String(manifest.description).trim() : '';
  const extraSearchDirs = [
    !pathsEqual(realPath, pluginRoot) ? realPath : null,
    !pathsEqual(realSkillsDir, skillsDir) ? path.dirname(realSkillsDir) : null,
    agentsReposDir ? path.join(agentsReposDir, dirName) : null,
  ];
  const extraNotes = [];
  if (skills.length > 0) extraNotes.push(`${skills.length} skill${skills.length === 1 ? '' : 's'}`);
  if (subagents.length > 0) extraNotes.push(`${subagents.length} subagent${subagents.length === 1 ? '' : 's'}`);
  if (mcpServers.length > 0) extraNotes.push(`${mcpServers.length} MCP server${mcpServers.length === 1 ? '' : 's'}`);
  if (hasHooks) extraNotes.push('Lifecycle hooks');
  if (hasSidecars) extraNotes.push('Side Panel UI');

  const commandFiles = await listFilesSafe(path.join(pluginRoot, 'commands'));
  const explicitCommands = commandFiles
    .filter((f) => f.endsWith('.md'))
    .map((f) => `/${f.replace(/\.md$/, '').toLowerCase()}`);

  const activeSkills = skills.filter((s) => !s.excludedInProject);
  const { summarySource, autoInfo, slashCommands, readmePath } = await buildAutoFallbackSummary({
    searchDirs: [pluginRoot, ...extraSearchDirs],
    rawMarkdown: [
      ...explicitCommands.map((c) => `command: ${c}`),
      ...(Array.isArray(manifest.suggestedPrompts) ? manifest.suggestedPrompts : []),
      ...activeSkills.map((s) => s.slashCommands.map((c) => `command: ${c}`).join(' ')),
    ].join('\n'),
    frontmatterText: `${manifestDesc}\n${explicitCommands.join(' ')}`,
    hasDescription: Boolean(manifestDesc),
    extraNotes,
  });

  const compatibility = classifyCompatibility(
    {
      hasMcp,
      hasHooks,
      hasSidecars,
      suggestedPrompts: manifest.suggestedPrompts,
      rawText: JSON.stringify(manifest),
    },
    'plugin',
    lang
  );

  return {
    id: dirName,
    name: manifest.displayName || manifest.name || dirName,
    description: manifestDesc || ts(lang, 'server.scanner.noPluginSummary', {}, 'No summary provided by this plugin.'),
    summarySource,
    autoInfo,
    readmePath,
    docPath: readmePath || skills.find((s) => s.skillMdPath)?.skillMdPath || null,
    slashCommands,
    version: manifest.version || null,
    author: manifest.author || null,
    homepage: manifest.homepage || null,
    repository: manifest.repository || null,
    installedFrom: configEntry?.installProvenance || configEntry?.installedFrom || null,
    suggestedPrompts: Array.isArray(manifest.suggestedPrompts) ? manifest.suggestedPrompts : [],
    enabled,
    scope,
    path: pluginRoot,
    realPath,
    skills,
    subagents,
    mcpServers,
    rulesBytes,
    hasMcp,
    hasHooks,
    hasSidecars,
    hasRules,
    compatibility,
    github,
  };
}

/**
 * Scans installed plugins in a plugins/ directory and their bundled skills, subagents, MCP servers, and rules.
 */
export async function scanPlugins(pluginsDir, configJson, projectSkillsConfig, opts = {}) {
  const { scope = 'global', antigravityMcpDir = '', agentsReposDir = '', lang = 'en' } = opts;
  const configPlugins = configJson?.plugins || {};
  const excludedIds = new Set(Array.isArray(projectSkillsConfig?.exclude) ? projectSkillsConfig.exclude : []);

  const dirs = await listSubdirs(pluginsDir);
  const plugins = [];

  for (const dirName of dirs.sort()) {
    if (dirName === '_disabled' || dirName.startsWith('.')) continue;
    const item = await readPluginFolder({
      pluginRoot: path.join(pluginsDir, dirName),
      dirName,
      scope,
      forcedDisabled: false,
      configPlugins,
      excludedIds,
      antigravityMcpDir,
      agentsReposDir,
      lang,
    });
    if (item) plugins.push(item);
  }

  if (scope === 'project') {
    const disabledDirs = await listSubdirs(path.join(pluginsDir, '_disabled'));
    for (const dirName of disabledDirs.sort()) {
      if (dirName.startsWith('.')) continue;
      const item = await readPluginFolder({
        pluginRoot: path.join(pluginsDir, '_disabled', dirName),
        dirName,
        scope,
        forcedDisabled: true,
        configPlugins,
        excludedIds,
        antigravityMcpDir,
        agentsReposDir,
        lang,
      });
      if (item) plugins.push(item);
    }
  }

  return plugins;
}

async function inspectRuleFile(filePath, name, scope, isInstructionDoc, { lang = 'en' } = {}) {
  const stat = await fs.stat(filePath);
  const raw = await fs.readFile(filePath, 'utf8');
  const parsed = parseFrontmatter(raw);
  const warnings = [];
  const isCrossTool = isInstructionDoc && name === 'CLAUDE.md';

  if (!isCrossTool && stat.size > MAX_RULE_BYTES) {
    warnings.push(ts(lang, 'server.scanner.ruleOver24kb', {}, 'This rule file is over 24 KB, so Antigravity may trim the end of it.'));
  }

  let trigger = isCrossTool ? 'cross_tool' : 'directory_always_on';
  if (isInstructionDoc) {
    if (parsed.hasFrontmatter) {
      warnings.push(ts(lang, 'server.scanner.plainMarkdownRule', { name }, `${name} should be plain text without a "---" header block.`));
    }
  } else {
    trigger = parsed.frontmatter.trigger || 'missing';
    if (!VALID_RULE_TRIGGERS.has(trigger)) {
      warnings.push(ts(lang, 'server.scanner.missingTrigger', {}, 'Missing a valid "trigger:" setting (like always_on or manual).'));
    }
  }

  return {
    id: `${scope}:${name}`,
    name,
    scope,
    path: filePath,
    trigger,
    excludeFromBudget: isCrossTool,
    description: parsed.frontmatter.description || '',
    sizeBytes: stat.size,
    mtimeMs: stat.mtimeMs,
    warnings,
  };
}

/**
 * Scans GEMINI.md, AGENTS.md, optional project CLAUDE.md, and rules/*.md for a given root directory.
 */
export async function scanRules({ instructionDirs, rulesDir, scope, lang = 'en' }) {
  const rules = [];
  const instructionNames = scope === 'project' ? ['GEMINI.md', 'AGENTS.md', 'CLAUDE.md'] : ['GEMINI.md', 'AGENTS.md'];
  for (const baseDir of instructionDirs) {
    for (const filename of instructionNames) {
      const candidate = path.join(baseDir, filename);
      if (await pathExists(candidate)) {
        rules.push(await inspectRuleFile(candidate, filename, scope, true, { lang }));
      }
    }
  }

  const ruleFiles = await listFilesSafe(rulesDir);
  for (const name of ruleFiles.sort()) {
    if (!name.endsWith('.md')) continue;
    rules.push(await inspectRuleFile(path.join(rulesDir, name), name, scope, false, { lang }));
  }
  return rules;
}

/**
 * Runs a full deterministic scan of Antigravity Global config and the active Project.
 */
export async function scanEnvironment(options = {}) {
  const lang = options.lang || 'en';
  const paths = resolveManagerPaths(options);
  const environment = options.environment || detectEnvironment({ lang });
  const activeProjectDir = path.resolve(options.projectDir || paths.defaultProjectDir);

  const [projects, configJson, projectSkillsConfig] = await Promise.all([
    discoverProjects({
      projectsRegistryDir: paths.projectsRegistryDir,
      customProjectsFile: paths.customProjectsFile,
      fallbackProjectDir: activeProjectDir,
    }),
    readJsonSafe(paths.configJsonPath, {}),
    readJsonSafe(path.join(activeProjectDir, '.agents', 'skills.json'), {}),
  ]);

  const [
    globalPlugins,
    projectPlugins,
    globalSkills,
    projectSkills,
    globalRules,
    projectRules,
    globalAgents,
    projectAgents,
    globalMcpServers,
    projectMcpServers,
  ] = await Promise.all([
    scanPlugins(paths.pluginsDir, configJson, projectSkillsConfig, {
      scope: 'global',
      antigravityMcpDir: paths.antigravityMcpDir,
      agentsReposDir: paths.agentsReposDir,
      lang,
    }),
    scanPlugins(path.join(activeProjectDir, '.agents', 'plugins'), {}, projectSkillsConfig, {
      scope: 'project',
      antigravityMcpDir: paths.antigravityMcpDir,
      agentsReposDir: paths.agentsReposDir,
      lang,
    }),
    scanStandaloneSkills(paths.globalSkillsDir, 'global', { agentsReposDir: paths.agentsReposDir, lang }),
    scanStandaloneSkills(path.join(activeProjectDir, '.agents', 'skills'), 'project', {
      agentsReposDir: paths.agentsReposDir,
      lang,
    }),
    scanRules({
      instructionDirs: [paths.geminiDir, paths.configDir],
      rulesDir: paths.globalRulesDir,
      scope: 'global',
      lang,
    }),
    scanRules({
      instructionDirs: [activeProjectDir],
      rulesDir: path.join(activeProjectDir, '.agents', 'rules'),
      scope: 'project',
      lang,
    }),
    scanAgentFiles(paths.globalAgentsDir, { scope: 'global', readOnly: false }),
    scanAgentFiles(path.join(activeProjectDir, '.agents', 'agents'), { scope: 'project', readOnly: false }),
    scanMcpConfig(paths.globalMcpConfigPath, { scope: 'global', antigravityMcpDir: paths.antigravityMcpDir }),
    scanMcpConfig(path.join(activeProjectDir, '.agents', 'mcp_config.json'), {
      scope: 'project',
      antigravityMcpDir: paths.antigravityMcpDir,
    }),
  ]);

  const plugins = [...globalPlugins, ...projectPlugins];
  const enabledPluginsCount = plugins.filter((p) => p.enabled).length;
  const bundledSkillsCount = plugins.reduce((sum, p) => sum + p.skills.length, 0);

  return {
    environment,
    isSandboxMode: isSandboxPath(paths.geminiDir) || isSandboxPath(activeProjectDir),
    activePaths: {
      geminiDir: paths.geminiDir,
      configDir: paths.configDir,
      activeProjectDir,
    },
    projectOnly: projectSkillsConfig?.projectOnly === true,
    projects,
    plugins,
    globalSkills,
    projectSkills,
    globalRules,
    projectRules,
    globalAgents,
    projectAgents,
    globalMcpServers,
    projectMcpServers,
    summary: {
      totalPlugins: plugins.length,
      enabledPlugins: enabledPluginsCount,
      bundledSkills: bundledSkillsCount,
      globalSkills: globalSkills.length,
      projectSkills: projectSkills.length,
      totalRules: globalRules.length + projectRules.length,
    },
  };
}

/**
 * Scans another discovered project's `.agents/skills` and `.agents/plugins` read-only for copying.
 */
export async function scanProjectCustomizations(projectDir, options = {}) {
  const lang = options.lang || 'en';
  const paths = resolveManagerPaths(options);
  const resolved = path.resolve(projectDir);
  const projectSkillsConfig = await readJsonSafe(path.join(resolved, '.agents', 'skills.json'), {});
  const [skills, plugins] = await Promise.all([
    scanStandaloneSkills(path.join(resolved, '.agents', 'skills'), 'project', {
      agentsReposDir: paths.agentsReposDir,
      lang,
    }),
    scanPlugins(path.join(resolved, '.agents', 'plugins'), {}, projectSkillsConfig, {
      scope: 'project',
      antigravityMcpDir: paths.antigravityMcpDir,
      agentsReposDir: paths.agentsReposDir,
      lang,
    }),
  ]);
  return { projectDir: resolved, skills, plugins };
}
