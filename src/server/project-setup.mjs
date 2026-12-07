import fs from 'node:fs/promises';
import path from 'node:path';
import {
  PROJECT_DOMAIN_LIST,
  detectOtherIdes,
  detectProjectDomain,
  getProjectDomainList,
  recommendSkillsForProject,
} from './analyzer.mjs';
import { createBackup } from './backups.mjs';
import { normalizeComparePath } from './environment.mjs';
import { saveRuleDocument } from './rules-editor.mjs';
import { ts, normalizeLang } from './i18n-server.mjs';

export const RECOMMENDED_DENY_RULES = [
  { pattern: 'rm -rf, del /s /q, Remove-Item -Recurse -Force', why: 'Blocks accidental permanent folder deletion.' },
  { pattern: '.env, *.pem, *.key, *credentials*', why: 'Keeps passwords, API keys, and certificates private.' },
  { pattern: 'git push --force, git reset --hard', why: 'Protects Git history and unsaved work from being wiped.' },
];

export const LEAN_STARTER_TEMPLATE_IDS = ['gemini', 'rule-ui', 'rule-safety', 'geminiignore'];
export const NON_CODING_LEAN_STARTER_IDS = ['gemini', 'rule-writing-tone', 'rule-privacy', 'geminiignore'];

export const PROJECT_PLAYBOOK_STEPS = [
  {
    id: 'tools-git',
    title: '1. Check your tools & start Git safety net',
    detail: 'Confirm Git, Node.js, or Python are installed and initialize Git so every change can be undone.',
  },
  {
    id: 'gitignore-rules',
    title: '2. Add .gitignore & project rule files',
    detail: 'Protect junk/secret files with .gitignore and create GEMINI.md + .agents/rules/*.md to guide Antigravity.',
  },
  {
    id: 'plan-grill',
    title: '3. Design first with /plan and /grill-me',
    detail: 'Answer design questions in plain English and save a milestone plan before writing code.',
  },
  {
    id: 'milestone-goal',
    title: '4. Build one milestone at a time with /goal',
    detail: 'Keep each milestone focused so automated tests verify everything cleanly.',
  },
  {
    id: 'browser-commit',
    title: '5. Visual check with /browser & save a Git commit',
    detail: 'Preview the app visually on narrow and wide screens, then make a clear Git checkpoint commit.',
  },
];

export const SETUP_TEMPLATES = [
  {
    id: 'gemini',
    name: 'GEMINI.md',
    relativePath: 'GEMINI.md',
    kind: 'instruction',
    domains: ['all'],
    category: 'Core Mission',
    bestFor: 'Every Antigravity project—the #1 brief Antigravity reads first for your goals and boundaries.',
    whyImportant: 'Tells Antigravity your project’s main goal, tone, and non-negotiable rules in plain Markdown.',
    template: `# Project Mission

## Core Goal
Describe in 2–3 plain sentences what this project builds and who it helps.

## Stack & Layout Map
- \`src/web/\` — Frontend UI components and styles
- \`src/server/\` — Local backend logic and file safety helpers
- \`tests/\` — Automated verification tests

## Targeted Test Workflow
- While coding, run only the relevant test file for fast feedback.
- Before finishing a milestone, run the full test suite and verify UI changes visually.

## Critical Gotchas
- Keep this file lean (<150 lines) and move domain details into \`.agents/rules/*.md\`.
- Never add \`---\` YAML frontmatter to \`GEMINI.md\`, \`AGENTS.md\`, or \`CLAUDE.md\`.
- Never permanently delete user items—use Trash or \`.bak\` backups.

## Recommended Antigravity Deny Rules
- \`rm -rf\`, \`del /s /q\`, \`Remove-Item -Recurse -Force\`
- \`.env\`, \`*.pem\`, \`*.key\`, \`*credentials*\`
- \`git push --force\`, \`git reset --hard\`
`,
  },
  {
    id: 'agents',
    name: 'AGENTS.md',
    relativePath: 'AGENTS.md',
    kind: 'instruction',
    domains: ['all'],
    category: 'Agent Guide',
    bestFor: 'Projects where teammates or multiple AI assistants share goals, folders, and working rules.',
    whyImportant: 'Shared plain-English instructions for AI assistants working in this folder (where files live and how you like work done).',
    template: `# Agent Working Guide\n\n## How We Work Here\n- Keep changes organized and preserve existing notes or backups.\n- Ask before deleting or overwriting important files.\n`,
  },
  {
    id: 'claude',
    name: 'CLAUDE.md',
    relativePath: 'CLAUDE.md',
    kind: 'instruction',
    domains: ['all'],
    otherAgent: 'claude',
    category: 'Cross-Tool Guide',
    bestFor: 'Teams or users who also open this project in Claude Code (optional if you only use Antigravity).',
    whyImportant: 'Shares your plain-English project rules and test commands with Claude Code without counting against Antigravity’s 20k Rules Budget.',
    template: `# Claude Code Project Guide\n\n## Overview\nDescribe what this project builds and where key folders live.\n\n## Testing & Safety\n- Run the project test suite before finishing changes.\n- Never overwrite config files without backing them up first.\n`,
  },
  {
    id: 'rule-ui',
    name: '.agents/rules/ui-design.md',
    relativePath: '.agents/rules/ui-design.md',
    kind: 'rule',
    domains: ['coding'],
    trigger: 'glob',
    globs: 'src/web/**',
    description: 'Clean dark-mode colors, readable fonts, and responsive layout rules.',
    category: 'Design Rule',
    bestFor: 'Apps, websites, or UI tools where consistent dark/light styling and mobile/side-panel layout matter.',
    whyImportant: 'Loads only when editing UI files (`src/web/**`) so it saves context on non-UI tasks.',
    template: `# UI Design Standards\n\n- Use high-contrast colors with generous card padding.\n- Make sure layouts work cleanly on narrow screens without horizontal scrolling.\n- Always display friendly empty states and clear feedback when buttons are clicked.\n`,
  },
  {
    id: 'rule-safety',
    name: '.agents/rules/safety-and-files.md',
    relativePath: '.agents/rules/safety-and-files.md',
    kind: 'rule',
    domains: ['coding'],
    trigger: 'glob',
    globs: 'src/server/**',
    description: 'Non-destructive file handling and automatic backups before edits.',
    category: 'Safety Rule',
    bestFor: 'Any workspace where you want extra guardrails against permanent deletions or lost configs.',
    whyImportant: 'Loads only when editing server/file modules (`src/server/**`) to protect backups and Trash safety.',
    template: `# File Safety Rules\n\n- Never permanently delete user files—move them to Trash or a backup folder.\n- Save a timestamped .bak copy before overwriting important configuration files.\n`,
  },
  {
    id: 'rule-style',
    name: '.agents/rules/coding-style.md',
    relativePath: '.agents/rules/coding-style.md',
    kind: 'rule',
    domains: ['coding'],
    trigger: 'model_decision',
    description: 'Clean, modular, easy-to-read code practices when writing features.',
    category: 'Coding Rule',
    bestFor: 'Growing codebases where Antigravity should write tidy functions without loading style rules into unrelated chats.',
    whyImportant: 'Keeps functions small and readable without loading into every unrelated chat unless coding.',
    template: `# Coding Style\n\n- Keep functions focused on one job with clear names.\n- Reuse shared helpers instead of copying and pasting code.\n`,
  },
  {
    id: 'rule-writing-tone',
    name: '.agents/rules/writing-tone.md',
    relativePath: '.agents/rules/writing-tone.md',
    kind: 'rule',
    domains: ['career', 'marketing', 'ops', 'general'],
    trigger: 'always_on',
    description: 'Clear, human voice and formatting preferences for documents, resumes, and drafts.',
    category: 'Writing Rule',
    bestFor: 'Career, marketing, ops, and writing workspaces where you want natural, clear prose without robotic AI clichés.',
    whyImportant: 'Keeps Antigravity aligned with your preferred tone, audience, and concise writing style.',
    template: `# Writing & Tone Standards\n\n- Write in a clear, direct, natural human voice.\n- Avoid generic buzzwords, filler phrases, and exaggerated claims.\n- Preserve my real facts, dates, metrics, and personal voice.\n`,
  },
  {
    id: 'rule-project-context',
    name: '.agents/rules/project-context.md',
    relativePath: '.agents/rules/project-context.md',
    kind: 'rule',
    domains: ['career', 'marketing', 'ops', 'general'],
    trigger: 'model_decision',
    description: 'Background context, target audience, and key folders for this workspace.',
    category: 'Context Rule',
    bestFor: 'Non-coding projects where you want Antigravity to remember your goals, audience, or job-search criteria only when relevant.',
    whyImportant: 'Loads automatically when relevant to your task while keeping unrelated chats lean.',
    template: `# Workspace Context\n\n## Audience & Goal\n- Describe who this work is for and what a great outcome looks like.\n\n## Folder Guide\n- List where drafts, final documents, and reference notes are saved.\n`,
  },
  {
    id: 'rule-privacy',
    name: '.agents/rules/privacy-rules.md',
    relativePath: '.agents/rules/privacy-rules.md',
    kind: 'rule',
    domains: ['career', 'marketing', 'ops', 'general'],
    trigger: 'always_on',
    description: 'Protects personal details, financial figures, and client files from accidental edits or deletion.',
    category: 'Privacy & Safety',
    bestFor: 'Resumes, personal notes, marketing assets, or business folders containing sensitive records.',
    whyImportant: 'Reminds Antigravity to protect sensitive personal or client documents and never overwrite originals without permission.',
    template: `# Privacy & Document Safety\n\n- Never invent personal experience, credentials, metrics, or client quotes.\n- Never delete or overwrite finalized documents—create a new version or backup copy instead.\n- Treat personal contact info, compensation details, and private notes as confidential.\n`,
  },
  {
    id: 'readme',
    name: 'README.md',
    relativePath: 'README.md',
    kind: 'doc',
    domains: ['all'],
    category: 'Documentation',
    bestFor: 'Every project—gives anyone opening the folder a clear welcome guide and overview.',
    whyImportant: 'The front door of your folder—explains what is inside and how files are organized.',
    template: `# Project Name\n\nA brief, plain-English description of what this project folder holds and how to use it.\n`,
  },
  {
    id: 'plan',
    name: 'PLAN.md',
    relativePath: 'PLAN.md',
    kind: 'doc',
    domains: ['all'],
    category: 'Roadmap',
    bestFor: 'Multi-step goals or projects so Antigravity helps one small milestone at a time.',
    whyImportant: 'Breaks big ideas into small, stress-free milestones so you always know what comes next.',
    template: `# Project Plan\n\n## Milestone 1: Setup & Goals\n- [ ] Define core goals and folder structure\n\n## Milestone 2: Next Steps\n- [ ] Complete key deliverables and review\n`,
  },
  {
    id: 'architecture',
    name: 'ARCHITECTURE.md',
    relativePath: 'ARCHITECTURE.md',
    kind: 'doc',
    domains: ['coding'],
    category: 'Map',
    bestFor: 'Projects with multiple folders (like server, frontend, and tests) so AI puts files in the right place.',
    whyImportant: 'A plain-English map of your folders so you and Antigravity know where frontend, backend, and tests live.',
    template: `# Architecture Overview\n\n- \`src/\` — Main application code\n- \`tests/\` — Automated safety checks\n- \`.agents/rules/\` — Antigravity guidelines for this project\n`,
  },
  {
    id: 'gitignore',
    name: '.gitignore',
    relativePath: '.gitignore',
    kind: 'doc',
    domains: ['coding'],
    showIfGit: true,
    category: 'Git Safety',
    bestFor: 'Every Git repo—stops secrets (.env), backups, and giant node_modules folders from entering Git history.',
    whyImportant: 'Stops giant dependency folders, secret keys (.env), and backup clutter from being saved into Git history.',
    template: `node_modules/\n__pycache__/\n.venv/\n*.log\n*.bak\n.env\n.DS_Store\nThumbs.db\n`,
  },
  {
    id: 'geminiignore',
    name: '.geminiignore',
    relativePath: '.geminiignore',
    kind: 'doc',
    domains: ['all'],
    category: 'AI Privacy',
    bestFor: 'Keeping Antigravity fast and focused by hiding giant build folders, logs, or private files from AI search.',
    whyImportant: 'Tells Gemini and Antigravity which noisy folders or secret files to skip when searching your project.',
    template: `node_modules/\n.local-data/backups/\ndist/\nbuild/\ncoverage/\npackage-lock.json\nyarn.lock\npnpm-lock.yaml\n*.log\n*.bak\n*.png\n*.jpg\ntmp/\n.superpowers/\n.env\n.env.*\n`,
  },
  {
    id: 'antigravityignore',
    name: '.antigravityignore',
    relativePath: '.antigravityignore',
    kind: 'doc',
    domains: ['all'],
    category: 'Workspace Shield',
    bestFor: 'Projects with private notes, credentials, or bulky vendor folders you never want Antigravity to read or edit.',
    whyImportant: 'Sets an explicit Antigravity-only boundary list so sensitive or bulky folders stay untouched even if tracked in Git.',
    template: `.env\n.env.*\nsecrets/\nprivate-notes/\ndist/\nbuild/\n`,
  },
];

const TREE_SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  '.venv',
  '__pycache__',
  'dist',
  'build',
  '.next',
  '.cache',
  '_disabled',
]);

async function fileExists(targetPath) {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function hasMatchingEntry(dirPath, wantDir, nameTest) {
  try {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      if (!nameTest(entry.name)) continue;
      const stat = await fs.stat(path.join(dirPath, entry.name)).catch(() => null);
      if (stat && (wantDir ? stat.isDirectory() : stat.isFile())) return true;
    }
    return false;
  } catch {
    return false;
  }
}

function formatScopeLabel({ globalPresent, projectPresent, supportsGlobal, supportsProject, optional = false, lang = 'en' }) {
  if (supportsGlobal && supportsProject) {
    if (globalPresent && projectPresent) return ts(lang, 'server.projectSetup.scopeGlobalProject', {}, 'Global + Project');
    if (projectPresent) return ts(lang, 'server.projectSetup.scopeProjectOnly', {}, 'Project only');
    if (globalPresent) return ts(lang, 'server.projectSetup.scopeGlobalOnly', {}, 'Global only');
    return ts(lang, 'server.projectSetup.scopeNotSet', {}, 'Not set up yet');
  }
  if (supportsGlobal) {
    return globalPresent
      ? ts(lang, 'server.projectSetup.scopeActiveGlobal', {}, 'Active Globally')
      : ts(lang, 'server.projectSetup.scopeNoneGlobal', {}, 'None Globally yet');
  }
  if (supportsProject) {
    if (optional) {
      return projectPresent
        ? ts(lang, 'server.projectSetup.scopePresentProject', {}, 'Present in Project')
        : ts(lang, 'server.projectSetup.scopeOptional', {}, 'Optional (not created)');
    }
    return projectPresent
      ? ts(lang, 'server.projectSetup.scopeActiveProject', {}, 'Active in Project')
      : ts(lang, 'server.projectSetup.scopeNotCreated', {}, 'Not created yet');
  }
  return ts(lang, 'server.projectSetup.scopeSkippedAuto', {}, 'Skipped Automatically');
}

function getLocalizedDenyRules(lang = 'en') {
  return RECOMMENDED_DENY_RULES.map((rule, idx) => ({
    ...rule,
    why: ts(lang, `server.projectSetup.deny${idx + 1}Why`, {}, rule.why),
  }));
}

function localizeTemplate(tpl, lang = 'en') {
  const prefix = `server.projectSetup.tpl.${tpl.id}`;
  return {
    ...tpl,
    category: ts(lang, `${prefix}.category`, {}, tpl.category),
    description: tpl.description ? ts(lang, `${prefix}.desc`, {}, tpl.description) : tpl.description,
    bestFor: ts(lang, `${prefix}.bestFor`, {}, tpl.bestFor),
    whyImportant: ts(lang, `${prefix}.why`, {}, tpl.whyImportant),
  };
}

async function buildVisibilityMap(projectDir, geminiDir = '', { lang = 'en' } = {}) {
  const hasGlobalFile = async (filename) => {
    if (!geminiDir) return false;
    return (
      (await fileExists(path.join(geminiDir, filename))) ||
      (await fileExists(path.join(geminiDir, 'config', filename)))
    );
  };

  const [
    globalGemini,
    projectGemini,
    globalAgents,
    projectAgents,
    projectRulesPresent,
    globalRulesPresent,
    globalSkillsPresent,
    projectSkillsPresent,
    projectClaude,
    geminiIgnorePresent,
    antigravityIgnorePresent,
    gitignorePresent,
    envPresent,
    nodeModulesPresent,
    gitPresent,
  ] = await Promise.all([
    hasGlobalFile('GEMINI.md'),
    fileExists(path.join(projectDir, 'GEMINI.md')),
    hasGlobalFile('AGENTS.md'),
    fileExists(path.join(projectDir, 'AGENTS.md')),
    hasMatchingEntry(path.join(projectDir, '.agents', 'rules'), false, (name) => name.endsWith('.md')),
    geminiDir
      ? hasMatchingEntry(path.join(geminiDir, 'config', 'rules'), false, (name) => name.endsWith('.md'))
      : Promise.resolve(false),
    geminiDir
      ? hasMatchingEntry(
          path.join(geminiDir, 'config', 'skills'),
          true,
          (name) => !name.startsWith('.') && name !== '_disabled'
        )
      : Promise.resolve(false),
    hasMatchingEntry(
      path.join(projectDir, '.agents', 'skills'),
      true,
      (name) => !name.startsWith('.') && name !== '_disabled'
    ),
    fileExists(path.join(projectDir, 'CLAUDE.md')),
    fileExists(path.join(projectDir, '.geminiignore')),
    fileExists(path.join(projectDir, '.antigravityignore')),
    fileExists(path.join(projectDir, '.gitignore')),
    fileExists(path.join(projectDir, '.env')),
    fileExists(path.join(projectDir, 'node_modules')),
    fileExists(path.join(projectDir, '.git')),
  ]);

  const canRead = [
    {
      name: 'GEMINI.md',
      location: ts(lang, 'server.projectSetup.visProjectRootAndGlobal', {}, 'Project root & ~/.gemini/'),
      supportsGlobal: true,
      supportsProject: true,
      globalPresent: globalGemini,
      projectPresent: projectGemini,
      present: globalGemini || projectGemini,
      statusLabel: formatScopeLabel({
        globalPresent: globalGemini,
        projectPresent: projectGemini,
        supportsGlobal: true,
        supportsProject: true,
        lang,
      }),
      why: ts(lang, 'server.projectSetup.visGeminiWhy', {}, 'Your main instruction file. Antigravity reads Global GEMINI.md for your personal defaults and Project GEMINI.md for this project’s goals and constraints.'),
    },
    {
      name: 'AGENTS.md',
      location: ts(lang, 'server.projectSetup.visProjectRootAndGlobal', {}, 'Project root & ~/.gemini/'),
      supportsGlobal: true,
      supportsProject: true,
      globalPresent: globalAgents,
      projectPresent: projectAgents,
      present: globalAgents || projectAgents,
      statusLabel: formatScopeLabel({
        globalPresent: globalAgents,
        projectPresent: projectAgents,
        supportsGlobal: true,
        supportsProject: true,
        lang,
      }),
      why: ts(lang, 'server.projectSetup.visAgentsWhy', {}, 'Shared agent working guide (build commands, test steps, folder notes) followed automatically by Antigravity and compatible coding agents.'),
    },
    {
      name: ts(lang, 'server.projectSetup.visProjRulesName', {}, 'Project Rules (.agents/rules/*.md)'),
      location: '.agents/rules/*.md',
      supportsGlobal: false,
      supportsProject: true,
      globalPresent: false,
      projectPresent: projectRulesPresent,
      present: projectRulesPresent,
      statusLabel: formatScopeLabel({
        globalPresent: false,
        projectPresent: projectRulesPresent,
        supportsGlobal: false,
        supportsProject: true,
        lang,
      }),
      why: ts(lang, 'server.projectSetup.visProjRulesWhy', {}, 'Focused project-only rule files (UI design, file safety, coding style). Always-on rules here count toward your 20,000-token Rules Budget.'),
    },
    {
      name: ts(lang, 'server.projectSetup.visGlobRulesName', {}, 'Global Rules (~/.gemini/config/rules/)'),
      location: '~/.gemini/config/rules/*.md',
      supportsGlobal: true,
      supportsProject: false,
      globalPresent: globalRulesPresent,
      projectPresent: false,
      present: globalRulesPresent,
      statusLabel: formatScopeLabel({
        globalPresent: globalRulesPresent,
        projectPresent: false,
        supportsGlobal: true,
        supportsProject: false,
        lang,
      }),
      why: ts(lang, 'server.projectSetup.visGlobRulesWhy', {}, 'Personal rule files that follow you into every project automatically unless Project-Only Mode is switched On.'),
    },
    {
      name: ts(lang, 'server.projectSetup.visSkillsName', {}, 'Skills (.agents/skills/)'),
      location: '.agents/skills/ & ~/.gemini/config/skills/',
      supportsGlobal: true,
      supportsProject: true,
      globalPresent: globalSkillsPresent,
      projectPresent: projectSkillsPresent,
      present: globalSkillsPresent || projectSkillsPresent,
      statusLabel: formatScopeLabel({
        globalPresent: globalSkillsPresent,
        projectPresent: projectSkillsPresent,
        supportsGlobal: true,
        supportsProject: true,
        lang,
      }),
      why: ts(lang, 'server.projectSetup.visSkillsWhy', {}, 'Standalone SKILL.md recipes Antigravity activates when a task matches their plain-English description.'),
    },
    {
      name: ts(lang, 'server.projectSetup.visClaudeName', {}, 'CLAUDE.md (Optional)'),
      location: ts(lang, 'server.projectSetup.visProjectRootFile', { file: 'CLAUDE.md' }, 'Project root (CLAUDE.md)'),
      supportsGlobal: false,
      supportsProject: true,
      globalPresent: false,
      projectPresent: projectClaude,
      present: projectClaude,
      statusLabel: formatScopeLabel({
        globalPresent: false,
        projectPresent: projectClaude,
        supportsGlobal: false,
        supportsProject: true,
        optional: true,
        lang,
      }),
      why: ts(lang, 'server.projectSetup.visClaudeWhy', {}, 'Optional guide for Claude Code users. Antigravity does not count it in its 20k Rules Budget, so multi-tool teams can keep both assistants aligned.'),
    },
  ];

  const cannotTouch = [
    {
      name: '.geminiignore',
      location: ts(lang, 'server.projectSetup.visProjectRootFile', { file: '.geminiignore' }, 'Project root (.geminiignore)'),
      supportsGlobal: false,
      supportsProject: true,
      globalPresent: false,
      projectPresent: geminiIgnorePresent,
      present: geminiIgnorePresent,
      statusLabel: geminiIgnorePresent
        ? ts(lang, 'server.projectSetup.visActiveShield', {}, 'Active Shield')
        : ts(lang, 'server.projectSetup.scopeNotCreated', {}, 'Not created yet'),
      why: ts(lang, 'server.projectSetup.visGeminiIgnoreWhy', {}, 'Hides listed folders, build outputs, and private files from Gemini and Antigravity workspace searches.'),
    },
    {
      name: '.antigravityignore',
      location: ts(lang, 'server.projectSetup.visProjectRootFile', { file: '.antigravityignore' }, 'Project root (.antigravityignore)'),
      supportsGlobal: false,
      supportsProject: true,
      globalPresent: false,
      projectPresent: antigravityIgnorePresent,
      present: antigravityIgnorePresent,
      statusLabel: antigravityIgnorePresent
        ? ts(lang, 'server.projectSetup.visActiveShield', {}, 'Active Shield')
        : ts(lang, 'server.projectSetup.scopeNotCreated', {}, 'Not created yet'),
      why: ts(lang, 'server.projectSetup.visAntigravityIgnoreWhy', {}, 'Antigravity-specific shield list—keeps private notes, credentials, or bulky folders off-limits even when kept in Git.'),
    },
    {
      name: '.gitignore',
      location: ts(lang, 'server.projectSetup.visProjectRootFile', { file: '.gitignore' }, 'Project root (.gitignore)'),
      supportsGlobal: false,
      supportsProject: true,
      globalPresent: false,
      projectPresent: gitignorePresent,
      present: gitignorePresent,
      statusLabel: gitignorePresent
        ? ts(lang, 'server.projectSetup.scopeActiveProject', {}, 'Active in Project')
        : ts(lang, 'server.projectSetup.visMissingRec', {}, 'Missing (Recommended)'),
      why: ts(lang, 'server.projectSetup.visGitignoreWhy', {}, 'Prevents secrets (.env), backups, and huge dependency folders from entering Git—and most AI tools skip ignored paths too.'),
    },
    {
      name: ts(lang, 'server.projectSetup.visEnvName', {}, '.env & Secret Credentials'),
      location: ts(lang, 'server.projectSetup.visEnvLoc', {}, '.env, .env.*, *.key, *.pem'),
      supportsGlobal: false,
      supportsProject: true,
      globalPresent: false,
      projectPresent: envPresent,
      present: envPresent,
      statusLabel: envPresent
        ? ts(lang, 'server.projectSetup.visEnvDetected', {}, 'Detected (.env) — Keep Ignored')
        : ts(lang, 'server.projectSetup.visEnvKeep', {}, 'Keep in ignore files'),
      why: ts(lang, 'server.projectSetup.visEnvWhy', {}, 'Holds passwords, API keys, and tokens. Always keep .env* listed in .gitignore, .geminiignore, and .antigravityignore so secrets stay private.'),
    },
    {
      name: 'node_modules/, .git/, & _disabled/',
      location: ts(lang, 'server.projectSetup.visJunkLoc', {}, 'Dependency, Git history & paused folders'),
      supportsGlobal: false,
      supportsProject: false,
      globalPresent: false,
      projectPresent: nodeModulesPresent || gitPresent,
      present: nodeModulesPresent || gitPresent,
      statusLabel: ts(lang, 'server.projectSetup.scopeSkippedAuto', {}, 'Skipped Automatically'),
      why: ts(lang, 'server.projectSetup.visJunkWhy', {}, 'Giant library caches, raw Git history, and items you turned Off (_disabled/) are skipped automatically so Antigravity stays fast and respects your toggles.'),
    },
  ];

  return { canRead, cannotTouch };
}

async function readShallowTree(projectDir) {
  const lines = [];
  let topEntries = [];
  try {
    topEntries = await fs.readdir(projectDir, { withFileTypes: true });
  } catch {
    return ['(Unable to list project folder entries)'];
  }

  const visibleTop = [...topEntries]
    .filter((e) => !(e.isDirectory() && TREE_SKIP_DIRS.has(e.name)))
    .sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

  const maxTop = 20;
  for (const entry of visibleTop.slice(0, maxTop)) {
    if (lines.length >= 55) break;
    const isDir = entry.isDirectory();
    lines.push(`- ${entry.name}${isDir ? '/' : ''}`);
    if (!isDir) continue;

    try {
      const children = await fs.readdir(path.join(projectDir, entry.name), { withFileTypes: true });
      const sortedChildren = [...children]
        .filter((c) => !(c.isDirectory() && TREE_SKIP_DIRS.has(c.name)))
        .sort((a, b) => {
          if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
          return a.name.localeCompare(b.name);
        });
      const maxChildren = 10;
      for (const child of sortedChildren.slice(0, maxChildren)) {
        if (lines.length >= 55) break;
        lines.push(`  - ${child.name}${child.isDirectory() ? '/' : ''}`);
      }
      if (sortedChildren.length > maxChildren && lines.length < 55) {
        lines.push(`  - ... (+${sortedChildren.length - maxChildren} more)`);
      }
    } catch {
      // Skip unreadable subdirectory
    }
  }

  if (visibleTop.length > maxTop) {
    lines.push(`- ... (+${visibleTop.length - maxTop} more top-level items)`);
  }
  return lines.length > 0 ? lines : ['- (Empty project folder)'];
}

function getGeminiTemplateForDomain(projectType) {
  if (projectType === 'career') {
    return `# Career Workspace Brief

## Core Goal
Organize resumes, cover letters, interview prep, and target role notes in this folder.

## Working Rules
- Keep all facts, job dates, titles, and metrics 100% accurate to my real background.
- Ask before overwriting finalized resumes or application files.
- Keep this file lean (<150 lines) and store detailed writing preferences in \`.agents/rules/*.md\`.
`;
  }
  if (projectType === 'marketing') {
    return `# Marketing & Content Workspace Brief

## Core Goal
Describe your brand, target audience, channels, and content goals in 2–3 plain sentences.

## Working Rules
- Keep tone consistent with \`.agents/rules/writing-tone.md\`.
- Save drafts separately before replacing approved copy.
- Keep this file lean (<150 lines) without \`---\` YAML frontmatter.
`;
  }
  if (projectType === 'ops') {
    return `# Operations & Business Workspace Brief

## Core Goal
Describe the recurring workflows, reports, or business documents managed in this folder.

## Working Rules
- Double-check dates, numbers, and names before finalizing documents.
- Never delete or overwrite important records without keeping a backup copy.
- Keep this file lean (<150 lines) without \`---\` YAML frontmatter.
`;
  }
  if (projectType === 'general') {
    return `# Workspace Brief

## Core Goal
Describe in 2–3 plain sentences what this folder is for and how Antigravity should help you here.

## Working Rules
- Keep important drafts and notes safe (prefer creating updated copies over overwriting).
- Keep this file lean (<150 lines) and move topic-specific rules into \`.agents/rules/*.md\`.
- Never add \`---\` YAML frontmatter to \`GEMINI.md\` or \`AGENTS.md\`.
`;
  }
  return SETUP_TEMPLATES.find((t) => t.id === 'gemini')?.template || '';
}

function templateMatchesProject(tpl, { projectType, hasGit, claudeDetected, exists }) {
  if (tpl.otherAgent === 'claude' && !claudeDetected && !exists) {
    return false;
  }
  const domains = Array.isArray(tpl.domains) ? tpl.domains : ['all'];
  if (domains.includes('all') || domains.includes(projectType)) {
    return true;
  }
  if (tpl.showIfGit && hasGit) {
    return true;
  }
  return Boolean(exists);
}

function buildAskAiSetupPrompt({ projectDir, stackInfo, domainInfo, treeLines, recommendations, lang = 'en' }) {
  const isVi = normalizeLang(lang) === 'vi';
  const presentList = recommendations.filter((r) => r.exists).map((r) => `- ${r.name}`);
  const missingList = recommendations.filter((r) => !r.exists).map((r) => `- ${r.name} — ${isVi ? 'Phù hợp nhất cho' : 'Best for'}: ${r.bestFor}`);
  const markersLine =
    stackInfo?.detectedMarkers?.length > 0
      ? stackInfo.detectedMarkers.join(', ')
      : isVi ? 'Chưa phát hiện tín hiệu cụ thể' : 'None detected yet';
  const domainLabel = domainInfo?.projectTypeLabel || ts(lang, 'server.projectType.general', {}, 'General / Writing');

  if (isVi) {
    return [
      'Tôi đang thiết lập không gian làm việc trong Google Antigravity và cần lời khuyên dễ hiểu cho người mới về những tệp thiết lập, Rule và Ignore nào nên tạo.',
      '',
      `Thư mục dự án: ${path.basename(projectDir) || projectDir}`,
      `Loại dự án: ${domainLabel}`,
      `Ngữ cảnh phát hiện: ${stackInfo?.stackSummary || domainLabel} (Tín hiệu: ${markersLine})`,
      '',
      'Cấu trúc thư mục cấp cao (tối đa 2 tầng):',
      ...treeLines,
      '',
      'Các tệp thiết lập ĐÃ CÓ:',
      ...(presentList.length > 0 ? presentList : ['- (Chưa tạo tệp nào)']),
      '',
      'Các tệp thiết lập ĐANG THIẾU:',
      ...(missingList.length > 0 ? missingList : ['- (Đã có đầy đủ các mẫu khởi đầu!)']),
      '',
      'Hãy tư vấn giúp tôi thật nhẹ nhàng, dễ hiểu bằng tiếng Việt:',
      '1. Nên tạo thêm những tệp .md và .ignore nào thật sự cần thiết cho dự án này (và những tệp nào có thể bỏ qua).',
      '2. Phác thảo nội dung khởi đầu phù hợp cho GEMINI.md và AGENTS.md (chỉ dùng Markdown thuần — TUYỆT ĐỐI không thêm phần đầu "---" YAML trong GEMINI.md hay AGENTS.md).',
      '3. Gợi ý các tệp .agents/rules/*.md chuyên biệt nếu cần (với YAML frontmatter hợp lệ như trigger: always_on hoặc model_decision) mà vẫn giữ tổng các Rule luôn bật nằm gọn dưới giới hạn 20.000 Token của Antigravity.',
      '4. Gợi ý các dòng an toàn cho .geminiignore và .antigravityignore phù hợp với thư mục này để bảo vệ tệp nhạy cảm.',
    ].join('\n');
  }

  return [
    'I am setting up a workspace in Google Antigravity and want beginner-friendly advice on which setup, rule, and ignore files to create.',
    '',
    `Project folder: ${path.basename(projectDir) || projectDir}`,
    `Workspace type: ${domainLabel}`,
    `Detected context: ${stackInfo?.stackSummary || domainLabel} (Signals: ${markersLine})`,
    '',
    'Top-level folder structure (up to 2 levels):',
    ...treeLines,
    '',
    'Setup files ALREADY present:',
    ...(presentList.length > 0 ? presentList : ['- (None created yet)']),
    '',
    'Setup files currently MISSING:',
    ...(missingList.length > 0 ? missingList : ['- (All starter templates are already present!)']),
    '',
    'Please help me like a calm advisor explaining things to a beginner:',
    '1. Tell me which missing .md and .ignore files actually make sense for this project (and which ones I can skip).',
    '2. Draft tailored starter contents for GEMINI.md and AGENTS.md (plain Markdown ONLY — never include a "---" YAML header in GEMINI.md or AGENTS.md).',
    '3. Suggest any focused .agents/rules/*.md files I need (with valid YAML frontmatter like trigger: always_on or model_decision) while keeping total always-on rules comfortably under Antigravity’s 20,000-token limit.',
    '4. Suggest safe entries for .geminiignore and .antigravityignore tailored to these folders so private files stay protected.',
  ].join('\n');
}

const OVERSIZED_LINE_LIMIT = 150;
const OVERSIZED_TOKEN_LIMIT = 4000;
const OVERSIZED_BYTE_LIMIT = 12000;
const JUNK_CHECK_PATTERNS = [
  'node_modules',
  '.local-data/backups',
  'dist',
  'build',
  'coverage',
  'package-lock.json',
  'tmp',
  '.superpowers',
];

/**
 * Builds a copy-paste prompt instructing Antigravity to split an oversized doc into modular glob/model_decision rules.
 */
export function buildSplitLargeDocPrompt(doc, lang = 'en') {
  const rel = doc?.relativePath || doc?.name || 'GEMINI.md';
  if (normalizeLang(lang) === 'vi') {
    return [
      `Hãy tinh gọn tệp "${rel}" (hiện có ${doc?.lineCount || '150+'} dòng, ~${doc?.estimatedTokens || 0} Token) để không gian làm việc chạy nhanh và nằm gọn dưới ngân sách 20.000 Token của Antigravity:`,
      '',
      '1. Chỉ giữ lại mục tiêu cốt lõi, sơ đồ thư mục, lệnh kiểm tra và các quy tắc an toàn quan trọng trong tệp chính (< 150 dòng).',
      '2. Tách các hướng dẫn theo từng chủ đề (như quy chuẩn giao diện, quy ước API/CSDL, hoặc quy trình triển khai) sang các tệp `.agents/rules/<chu-de>.md` riêng.',
      '3. Gắn YAML frontmatter hợp lệ cho mỗi tệp Rule mới bằng `trigger: glob` (kèm `globs: ...`) hoặc `trigger: model_decision` thay cho `always_on`.',
      '4. Giữ `GEMINI.md`, `AGENTS.md` và `CLAUDE.md` ở dạng Markdown thuần không có khối `---` YAML ở đầu.',
    ].join('\n');
  }
  return [
    `Please trim "${rel}" (currently ${doc?.lineCount || '150+'} lines, ~${doc?.estimatedTokens || 0} tokens) so our workspace stays fast and well below Antigravity's 20,000-token Rules Budget:`,
    '',
    '1. Keep only the core mission, stack map, test commands, and critical safety rules inside the main doc (< 150 lines).',
    '2. Move domain-specific guidelines (such as UI styling, API/database conventions, or deployment steps) into focused `.agents/rules/<topic>.md` files.',
    '3. Give each new rule file valid YAML frontmatter using `trigger: glob` (with `globs: ...`) or `trigger: model_decision` instead of `always_on`.',
    '4. Keep `GEMINI.md`, `AGENTS.md`, and `CLAUDE.md` as plain Markdown without any `---` YAML frontmatter.',
  ].join('\n');
}

/**
 * Detects `.md` instruction or rule files over 150 lines or threatening the 20k budget.
 */
export async function detectOversizedDocs(projectDir, scanResult = null, { lang = 'en' } = {}) {
  const candidateRelPaths = new Set(['GEMINI.md', 'AGENTS.md', 'CLAUDE.md', 'README.md', 'PLAN.md', 'ARCHITECTURE.md']);
  const rulesDir = path.join(projectDir, '.agents', 'rules');
  try {
    const ruleEntries = await fs.readdir(rulesDir, { withFileTypes: true });
    for (const entry of ruleEntries) {
      if (entry.isFile() && entry.name.endsWith('.md')) {
        candidateRelPaths.add(path.join('.agents', 'rules', entry.name));
      }
    }
  } catch {
    // Missing .agents/rules directory
  }

  const absSet = new Map();
  for (const rel of candidateRelPaths) {
    const fullPath = path.resolve(projectDir, rel);
    const key = normalizeComparePath(fullPath);
    if (key && !absSet.has(key)) {
      absSet.set(key, { fullPath, relPath: rel });
    }
  }
  for (const r of scanResult?.projectRules || []) {
    if (r?.path) {
      const resolved = path.resolve(r.path);
      const key = normalizeComparePath(resolved);
      if (key && !absSet.has(key)) {
        absSet.set(key, { fullPath: resolved, relPath: path.relative(projectDir, resolved) || r.name });
      }
    }
  }

  const flagged = [];
  for (const { fullPath, relPath } of absSet.values()) {
    let raw;
    try {
      raw = await fs.readFile(fullPath, 'utf8');
    } catch {
      continue;
    }
    const lineCount = raw ? raw.split(/\r?\n/).length : 0;
    const sizeBytes = Buffer.byteLength(raw, 'utf8');
    const estimatedTokens = Math.round(sizeBytes / 3.5);
    if (lineCount <= OVERSIZED_LINE_LIMIT && estimatedTokens < OVERSIZED_TOKEN_LIMIT && sizeBytes <= OVERSIZED_BYTE_LIMIT) {
      continue;
    }

    const docInfo = {
      name: path.basename(fullPath),
      relativePath: relPath.replaceAll('\\', '/'),
      fullPath,
      lineCount,
      sizeBytes,
      estimatedTokens,
      severity: estimatedTokens >= OVERSIZED_TOKEN_LIMIT || sizeBytes > 24000 ? 'danger' : 'warn',
      reason: ts(
        lang,
        'server.projectSetup.oversizedReason',
        { lines: lineCount, tokens: estimatedTokens.toLocaleString() },
        `${lineCount} lines (~${estimatedTokens.toLocaleString()} tokens) — trim under 150 lines or split into scoped .agents/rules/*.md files.`
      ),
    };
    flagged.push({
      ...docInfo,
      splitPrompt: buildSplitLargeDocPrompt(docInfo, lang),
    });
  }

  flagged.sort((a, b) => b.lineCount - a.lineCount || b.estimatedTokens - a.estimatedTokens);
  return flagged;
}

/**
 * Builds a pre-filled Context Diet audit prompt summarizing heavy .md files, always_on rules, and unignored junk folders.
 */
export async function buildTrimExistingProjectPrompt({ projectDir, scanResult = null, oversizedDocs = [], lang = 'en' } = {}) {
  const isVi = normalizeLang(lang) === 'vi';
  const allRules = [...(scanResult?.globalRules || []), ...(scanResult?.projectRules || [])];
  const alwaysOnRules = allRules.filter(
    (r) => !r.excludeFromBudget && (r.trigger === 'always_on' || r.trigger === 'directory_always_on')
  );

  let geminiIgnoreRaw = '';
  try {
    geminiIgnoreRaw = await fs.readFile(path.join(projectDir, '.geminiignore'), 'utf8');
  } catch {
    geminiIgnoreRaw = '';
  }

  const unignoredJunk = [];
  for (const item of JUNK_CHECK_PATTERNS) {
    const exists = await fileExists(path.join(projectDir, item));
    if (!exists) continue;
    const escaped = item.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!new RegExp(`(^|\\n)\\s*${escaped}/?(\\s|$)`, 'm').test(geminiIgnoreRaw)) {
      unignoredJunk.push(item);
    }
  }

  const heavySummary =
    oversizedDocs.length > 0
      ? oversizedDocs.map((d) => `- ${d.relativePath} (${d.lineCount} ${isVi ? 'dòng' : 'lines'}, ~${d.estimatedTokens} ${isVi ? 'Token' : 'tokens'})`).join('\n')
      : isVi ? '- (Hiện chưa phát hiện tệp nào >150 dòng)' : '- (No >150-line docs detected right now)';

  const alwaysOnSummary =
    alwaysOnRules.length > 0
      ? alwaysOnRules.map((r) => `- ${r.name} (${r.scope})`).join('\n')
      : isVi ? '- (Không có Rule always_on nào)' : '- (No always_on rules detected)';

  const junkSummary =
    unignoredJunk.length > 0
      ? unignoredJunk.map((j) => `- ${j} (${isVi ? 'chưa có trong .geminiignore' : 'missing from .geminiignore'})`).join('\n')
      : geminiIgnoreRaw
        ? (isVi ? '- (Các thư mục build/sao lưu phổ biến đã được che trong .geminiignore)' : '- (Common build/backup folders are already covered in .geminiignore)')
        : (isVi ? '- (Chưa có tệp .geminiignore)' : '- (.geminiignore does not exist yet)');

  if (isVi) {
    return [
      `Hãy kiểm tra và tinh gọn Context cho dự án "${path.basename(projectDir) || projectDir}" để mọi cuộc trò chuyện luôn nhẹ và nhanh:`,
      '',
      `Các Rule always_on phát hiện được (${alwaysOnRules.length}):`,
      alwaysOnSummary,
      '',
      'Các tệp Markdown nặng (>150 dòng hoặc tốn nhiều Token):',
      heavySummary,
      '',
      'Thư mục rác/Cache hoặc lockfile chưa được ẩn:',
      junkSummary,
      '',
      'Hãy giúp tôi tinh gọn dự án một cách an toàn:',
      '1. Chuyển các Rule `always_on` rộng trong `.agents/rules/*.md` sang `trigger: glob` hoặc `trigger: model_decision` khi phù hợp.',
      '2. Rút gọn `GEMINI.md` xuống dưới 150 dòng (giữ dạng Markdown thuần không có frontmatter `---`).',
      '3. Cập nhật `.geminiignore` để ẩn bộ nhớ đệm thư viện, bản sao lưu, lockfile và thư mục tạm khỏi tìm kiếm AI.',
    ].join('\n');
  }

  return [
    `Please run a Context Diet audit on project "${path.basename(projectDir) || projectDir}" so every chat stays lean and fast:`,
    '',
    `Detected always_on rules (${alwaysOnRules.length}):`,
    alwaysOnSummary,
    '',
    'Detected heavy Markdown files (>150 lines or high token weight):',
    heavySummary,
    '',
    'Unignored junk/cache folders or lockfiles:',
    junkSummary,
    '',
    'Please help me trim this project safely:',
    '1. Convert broad `always_on` rules in `.agents/rules/*.md` to `trigger: glob` or `trigger: model_decision` where appropriate.',
    '2. Trim `GEMINI.md` under 150 lines (keeping it plain Markdown without `---` frontmatter).',
    '3. Update `.geminiignore` to hide dependency caches, backups, lockfiles, and temporary folders from AI search.',
  ].join('\n');
}

export async function getProjectSetupStatus(
  projectDir,
  { geminiDir = '', scanResult = null, projectType = null, lang = 'en' } = {}
) {
  const [domainInfo, otherIdes, allTemplatesWithStatus, visibilityMap, stackInfo, treeLines, oversizedDocs] =
    await Promise.all([
      detectProjectDomain(projectDir, { overrideType: projectType, lang }),
      detectOtherIdes(projectDir),
      Promise.all(
        SETUP_TEMPLATES.map(async (tpl) => {
          const fullPath = path.join(projectDir, tpl.relativePath);
          const exists = await fileExists(fullPath);
          return {
            ...localizeTemplate(tpl, lang),
            fullPath,
            exists,
          };
        })
      ),
      buildVisibilityMap(projectDir, geminiDir, { lang }),
      recommendSkillsForProject({ projectDir, scanResult: null, projectType, lang }),
      readShallowTree(projectDir),
      detectOversizedDocs(projectDir, scanResult, { lang }),
    ]);

  const effectiveType = domainInfo.projectType;
  const recommendations = allTemplatesWithStatus.filter((tpl) =>
    templateMatchesProject(tpl, {
      projectType: effectiveType,
      hasGit: domainInfo.hasGit,
      claudeDetected: otherIdes.claudeDetected,
      exists: tpl.exists,
    })
  );
  const otherAgentTemplates = allTemplatesWithStatus.filter(
    (tpl) => tpl.otherAgent && !otherIdes.claudeDetected && !tpl.exists
  );

  const [askAiSetupPrompt, trimProjectPrompt] = await Promise.all([
    Promise.resolve(
      buildAskAiSetupPrompt({
        projectDir,
        stackInfo,
        domainInfo,
        treeLines,
        recommendations,
        lang,
      })
    ),
    buildTrimExistingProjectPrompt({
      projectDir,
      scanResult,
      oversizedDocs,
      lang,
    }),
  ]);

  const leanIds = effectiveType === 'coding' ? LEAN_STARTER_TEMPLATE_IDS : NON_CODING_LEAN_STARTER_IDS;
  const leanStarterPack = leanIds.map((id) => {
    const found = allTemplatesWithStatus.find((r) => r.id === id);
    return {
      id,
      name: found?.name || id,
      relativePath: found?.relativePath || id,
      exists: Boolean(found?.exists),
      trigger: found?.trigger || null,
      globs: found?.globs || null,
      description: found?.description || '',
    };
  });

  return {
    projectDir,
    projectType: effectiveType,
    detectedProjectType: domainInfo.detectedType,
    projectTypeLabel: domainInfo.projectTypeLabel,
    detectedProjectTypeLabel: domainInfo.detectedTypeLabel,
    isTypeOverridden: domainInfo.isTypeOverridden,
    availableProjectTypes: getProjectDomainList(lang),
    claudeDetected: otherIdes.claudeDetected,
    recommendations,
    otherAgentTemplates,
    playbook: PROJECT_PLAYBOOK_STEPS,
    visibilityMap,
    askAiSetupPrompt,
    oversizedDocs,
    trimProjectPrompt,
    leanStarterPack,
    recommendedDenyRules: getLocalizedDenyRules(lang),
  };
}

export async function applyProjectSetupTemplate({
  projectDir,
  templateId,
  customBody,
  trigger,
  description,
  globs,
  backupDir,
  projectType = null,
  lang = 'en',
}) {
  const tpl = SETUP_TEMPLATES.find((t) => t.id === templateId);
  if (!tpl) {
    throw new Error(ts(lang, 'server.projectSetup.errUnknownTemplate', {}, 'Unknown project template selected.'));
  }

  const targetPath = path.join(projectDir, tpl.relativePath);
  const defaultTemplateBody =
    templateId === 'gemini' && projectType && projectType !== 'coding'
      ? getGeminiTemplateForDomain(projectType)
      : tpl.template;
  const body = typeof customBody === 'string' && customBody.trim() ? customBody : defaultTemplateBody;

  if (tpl.kind === 'instruction' || tpl.kind === 'rule') {
    return saveRuleDocument({
      filePath: targetPath,
      kind: tpl.kind,
      trigger: trigger || tpl.trigger || 'always_on',
      description: description ?? tpl.description ?? '',
      globs: globs ?? tpl.globs ?? '',
      body,
      backupDir,
    });
  }

  const backupPath = await createBackup(targetPath, backupDir);
  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  const text = body.endsWith('\n') ? body : `${body}\n`;
  await fs.writeFile(targetPath, text, 'utf8');
  return {
    filePath: targetPath,
    backupPath,
    sizeBytes: Buffer.byteLength(text, 'utf8'),
  };
}

/**
 * Scaffolds the token-efficient "Lean From Day 1" starter pack without overwriting existing files unless confirmed.
 */
export async function applyLeanStarterPack({
  projectDir,
  backupDir,
  overwriteExisting = false,
  projectType = null,
  lang = 'en',
} = {}) {
  const created = [];
  const skipped = [];
  const backedUp = [];
  const starterIds =
    projectType && projectType !== 'coding' ? NON_CODING_LEAN_STARTER_IDS : LEAN_STARTER_TEMPLATE_IDS;

  for (const templateId of starterIds) {
    const tpl = SETUP_TEMPLATES.find((t) => t.id === templateId);
    if (!tpl) continue;
    const fullPath = path.join(projectDir, tpl.relativePath);
    const exists = await fileExists(fullPath);

    if (exists && !overwriteExisting) {
      skipped.push(tpl.relativePath);
      continue;
    }

    const res = await applyProjectSetupTemplate({
      projectDir,
      templateId,
      backupDir,
      projectType,
      lang,
    });
    created.push(tpl.relativePath);
    if (res.backupPath) {
      backedUp.push(res.backupPath);
    }
  }

  return {
    ok: true,
    created,
    skipped,
    backedUp,
    denyRules: getLocalizedDenyRules(lang),
  };
}
