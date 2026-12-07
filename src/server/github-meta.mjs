import fs from 'node:fs/promises';
import path from 'node:path';
import { isPathInside, normalizeComparePath, pathsEqual } from './environment.mjs';

const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const IGNORED_GH_OWNERS = new Set([
  'topics', 'search', 'marketplace', 'orgs', 'settings', 'sponsors',
  'features', 'about', 'blog', 'pricing', 'login', 'signup', 'join', 'explore',
]);

/**
 * Normalizes any GitHub HTTPS, SSH, or optional owner/repo shorthand to { owner, repo, repoUrl }.
 */
export function parseGithubUrl(rawUrl, { allowShorthand = false } = {}) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  const cleaned = rawUrl
    .trim()
    .replace(/^git\+/, '')
    .replace(/[.,;:!?)\]}'"]+$/, '')
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '');

  const sshMatch = cleaned.match(/^git@github\.com:([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/i);
  if (sshMatch && !IGNORED_GH_OWNERS.has(sshMatch[1].toLowerCase())) {
    return {
      owner: sshMatch[1],
      repo: sshMatch[2],
      repoUrl: `https://github.com/${sshMatch[1]}/${sshMatch[2]}`,
    };
  }

  const httpsMatch = cleaned.match(/https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/i);
  if (httpsMatch && !IGNORED_GH_OWNERS.has(httpsMatch[1].toLowerCase())) {
    return {
      owner: httpsMatch[1],
      repo: httpsMatch[2],
      repoUrl: `https://github.com/${httpsMatch[1]}/${httpsMatch[2]}`,
    };
  }

  if (allowShorthand) {
    const shortMatch = cleaned.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
    if (shortMatch && !IGNORED_GH_OWNERS.has(shortMatch[1].toLowerCase())) {
      return {
        owner: shortMatch[1],
        repo: shortMatch[2],
        repoUrl: `https://github.com/${shortMatch[1]}/${shortMatch[2]}`,
      };
    }
  }

  return null;
}

async function readTextSafe(filePath) {
  try {
    return await fs.readFile(filePath, 'utf8');
  } catch {
    return null;
  }
}

async function readJsonSafe(filePath) {
  const raw = await readTextSafe(filePath);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function realpathSafe(targetPath) {
  try {
    return await fs.realpath(targetPath);
  } catch {
    return null;
  }
}

function extractRepoField(jsonObj) {
  if (!jsonObj || typeof jsonObj !== 'object') return null;
  const candidates = [
    jsonObj.githubUrl,
    typeof jsonObj.repository === 'string' ? jsonObj.repository : jsonObj.repository?.url,
    jsonObj.homepage,
    typeof jsonObj.bugs === 'string' ? jsonObj.bugs : jsonObj.bugs?.url,
    jsonObj.author?.url,
    jsonObj.url,
  ];
  for (const c of candidates) {
    const parsed = parseGithubUrl(c);
    if (parsed) return parsed;
  }
  return null;
}

function extractLockfileRepo(obj, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 4) return null;
  const direct = parseGithubUrl(obj.sourceUrl || obj.repoUrl || obj.repository?.url || obj.repository || obj.source || obj.url);
  if (direct) return direct;
  for (const val of Object.values(obj)) {
    if (val && typeof val === 'object') {
      const nested = extractLockfileRepo(val, depth + 1);
      if (nested) return nested;
    }
  }
  return null;
}

function findBestGithubInText(text, itemId = '') {
  if (!text) return null;
  const matches = [];
  const re = /(?:git@github\.com:|https?:\/\/github\.com\/)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/gi;
  let m;
  while ((m = re.exec(text)) !== null) {
    const parsed = parseGithubUrl(m[0]);
    if (parsed) matches.push(parsed);
  }
  if (matches.length === 0) return null;

  const normId = String(itemId || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  if (normId) {
    const preferred = matches.find((c) => {
      const normRepo = c.repo.toLowerCase().replace(/[^a-z0-9]+/g, '');
      return normRepo === normId || normRepo.includes(normId) || normId.includes(normRepo);
    });
    if (preferred) return preferred;
  }
  return matches[0];
}

async function collectRepoSearchDirs(itemDir, { itemId = '', agentsReposDir = '' } = {}) {
  const seen = new Set();
  const dirs = [];
  const addDir = (d) => {
    if (!d) return;
    const resolved = path.resolve(d);
    const key = normalizeComparePath(resolved);
    if (key && !seen.has(key)) {
      seen.add(key);
      dirs.push(resolved);
    }
  };

  addDir(itemDir);
  const realItem = await realpathSafe(itemDir);
  addDir(realItem);

  const skillsPath = path.join(itemDir, 'skills');
  const skillsLstat = await fs.lstat(skillsPath).catch(() => null);
  const realSkills = skillsLstat ? await realpathSafe(skillsPath) : null;
  const parentContainer = path.dirname(path.resolve(itemDir));
  const reposBase = agentsReposDir ? path.resolve(agentsReposDir) : '';
  if (skillsLstat?.isSymbolicLink() && realSkills) {
    for (const up of [path.dirname(realSkills), path.dirname(path.dirname(realSkills))]) {
      const resolvedUp = path.resolve(up);
      if (pathsEqual(resolvedUp, parentContainer) || (reposBase && pathsEqual(resolvedUp, reposBase))) continue;
      addDir(resolvedUp);
    }
  }

  if (reposBase) {
    for (const candidate of [realItem, realSkills && skillsLstat?.isSymbolicLink() ? path.dirname(realSkills) : null]) {
      if (candidate && isPathInside(candidate, reposBase)) {
        const rel = path.relative(reposBase, candidate).split(/[\\/]/)[0];
        if (rel) addDir(path.join(reposBase, rel));
      }
    }
    if (itemId) addDir(path.join(reposBase, itemId));
  }

  return dirs;
}

/**
 * Deep-scans local metadata (.git/config, manifests, symlinks, ~/.agents-repos, lockfiles, READMEs, SKILL.md)
 * to recover GitHub repository URLs deterministically.
 */
export async function detectGithubRepo(itemDir, options = {}) {
  if (!itemDir) return null;
  const { itemId = path.basename(itemDir), agentsReposDir = '', installedFrom = null } = options;
  const dirs = await collectRepoSearchDirs(itemDir, { itemId, agentsReposDir });

  // 1. .git/config remotes (highest authority)
  for (const dir of dirs) {
    const gitConfig = await readTextSafe(path.join(dir, '.git', 'config'));
    if (!gitConfig) continue;
    for (const line of gitConfig.split(/\r?\n/)) {
      const m = line.match(/^\s*url\s*=\s*(.+)$/i);
      if (m) {
        const parsed = parseGithubUrl(m[1]);
        if (parsed) return { ...parsed, source: 'git-config' };
      }
    }
  }

  // 2. Structured manifests
  const manifestRelPaths = [
    'project.json',
    'plugin.json',
    path.join('.antigravity-plugin', 'plugin.json'),
    path.join('.gemini-plugin', 'plugin.json'),
    'gemini-extension.json',
    path.join('.claude-plugin', 'plugin.json'),
    'package.json',
  ];
  for (const dir of dirs) {
    for (const rel of manifestRelPaths) {
      const parsedJson = await readJsonSafe(path.join(dir, rel));
      const repo = extractRepoField(parsedJson);
      if (repo) return { ...repo, source: 'manifest' };
    }
  }

  // 3. Lockfiles and Antigravity install metadata
  for (const dir of dirs) {
    for (const lockName of ['skills-lock.json', '.skill-lock.json']) {
      const lockJson = await readJsonSafe(path.join(dir, lockName));
      const repo = extractLockfileRepo(lockJson);
      if (repo) return { ...repo, source: 'lockfile' };
    }
    const pkgLock = await readJsonSafe(path.join(dir, 'package-lock.json'));
    const rootPkg = pkgLock?.packages?.[''];
    const rootRepo = extractRepoField(rootPkg);
    if (rootRepo) return { ...rootRepo, source: 'lockfile' };
  }
  const fromMeta = extractRepoField(installedFrom);
  if (fromMeta) return { ...fromMeta, source: 'lockfile' };

  // 4. README files and SKILL.md links
  for (const dir of dirs) {
    for (const docName of ['README_EN.md', 'README.md']) {
      const txt = await readTextSafe(path.join(dir, docName));
      const found = findBestGithubInText(txt, itemId);
      if (found) return { ...found, source: 'readme' };
    }
  }

  for (const dir of dirs) {
    const skillMd = await readTextSafe(path.join(dir, 'SKILL.md'));
    const found = findBestGithubInText(skillMd, itemId);
    if (found) return { ...found, source: 'skill-md' };
  }

  return null;
}

/**
 * Stores user-linked GitHub repository URLs locally for items that had no repo metadata on disk.
 */
export class LinkedReposStore {
  constructor(filePath) {
    this.filePath = filePath;
  }

  async getAll() {
    try {
      const raw = JSON.parse(await fs.readFile(this.filePath, 'utf8'));
      return raw?.links && typeof raw.links === 'object' ? raw.links : {};
    } catch {
      return {};
    }
  }

  async #write(links) {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    await fs.writeFile(this.filePath, JSON.stringify({ links }, null, 2), 'utf8');
  }

  async set(key, rawRepoInput) {
    const parsed = parseGithubUrl(rawRepoInput, { allowShorthand: true });
    if (!parsed) {
      throw new Error('Please enter a valid GitHub link like https://github.com/owner/repo or owner/repo.');
    }
    const links = await this.getAll();
    const entry = {
      ...parsed,
      source: 'manual',
      linkedAt: new Date().toISOString(),
    };
    links[String(key)] = entry;
    await this.#write(links);
    return entry;
  }

  async remove(key) {
    const links = await this.getAll();
    delete links[String(key)];
    await this.#write(links);
    return links;
  }
}

/**
 * 24-hour local cache & manual refresh client for public unauthenticated GitHub repo metadata.
 */
export class GithubMetaService {
  constructor(cacheFile, { fetchImpl = globalThis.fetch } = {}) {
    this.cacheFile = cacheFile;
    this.fetchImpl = fetchImpl;
  }

  async readCache() {
    try {
      const parsed = JSON.parse(await fs.readFile(this.cacheFile, 'utf8'));
      return {
        updatedAt: parsed.updatedAt || null,
        rateLimitedUntil: parsed.rateLimitedUntil || null,
        repos: parsed.repos && typeof parsed.repos === 'object' ? parsed.repos : {},
      };
    } catch {
      return { updatedAt: null, rateLimitedUntil: null, repos: {} };
    }
  }

  async writeCache(state) {
    await fs.mkdir(path.dirname(this.cacheFile), { recursive: true });
    await fs.writeFile(this.cacheFile, JSON.stringify(state, null, 2), 'utf8');
  }

  async refreshRepos(repoList, { force = false } = {}) {
    const state = await this.readCache();
    const now = Date.now();
    const unique = new Map();

    for (const r of repoList) {
      if (!r?.owner || !r?.repo) continue;
      const slug = `${r.owner}/${r.repo}`;
      if (!unique.has(slug)) unique.set(slug, r);
    }

    let fetchedCount = 0;
    let rateLimited = false;
    let remaining = null;

    for (const [slug, { owner, repo }] of unique.entries()) {
      const existing = state.repos[slug];
      if (!force && existing?.fetchedAt && now - Date.parse(existing.fetchedAt) < ONE_DAY_MS) {
        continue;
      }

      if (typeof this.fetchImpl !== 'function') break;

      try {
        const res = await this.fetchImpl(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, {
          headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': 'antigravity-visual-manager',
          },
        });

        const remHeader = res.headers?.get?.('x-ratelimit-remaining');
        if (remHeader !== null && remHeader !== undefined) {
          remaining = Number(remHeader);
        }

        if (res.status === 403 || res.status === 429 || remaining === 0) {
          rateLimited = true;
          if (!res.ok) break;
        }

        if (res.ok) {
          const data = await res.json();
          state.repos[slug] = {
            owner: data.owner?.login || owner,
            stars: typeof data.stargazers_count === 'number' ? data.stargazers_count : null,
            description:
              typeof data.description === 'string' && data.description.trim()
                ? data.description.trim()
                : existing?.description || null,
            fetchedAt: new Date(now).toISOString(),
          };
          fetchedCount += 1;
        }

        if (rateLimited) break;
      } catch {
        // Offline or network hiccup — keep existing cache untouched
        break;
      }
    }

    state.updatedAt = new Date(now).toISOString();
    await this.writeCache(state);

    return {
      ok: true,
      fetchedCount,
      rateLimited,
      remaining,
      cache: state.repos,
      updatedAt: state.updatedAt,
    };
  }
}
