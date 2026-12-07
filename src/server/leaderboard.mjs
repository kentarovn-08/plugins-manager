import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isPathInside } from './environment.mjs';
import { parseGithubUrl } from './github-meta.mjs';
import { extractZipEntries, sanitizeArchivePath, stripCommonRootPrefix } from './installer.mjs';
import { moveDirSafe } from './toggles.mjs';
import { ts } from './i18n-server.mjs';

const execFileAsync = promisify(execFile);

export const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const SAFE_GH_SEGMENT = /^[A-Za-z0-9_.-]+$/;

function assertSafeRepoSlug(owner, repo) {
  const o = String(owner || '').trim();
  const r = String(repo || '').trim();
  if (
    !o ||
    !r ||
    !SAFE_GH_SEGMENT.test(o) ||
    !SAFE_GH_SEGMENT.test(r) ||
    o === '.' ||
    o === '..' ||
    r === '.' ||
    r === '..' ||
    o.includes('..') ||
    r.includes('..')
  ) {
    throw new Error('Invalid GitHub repository owner or name.');
  }
  return { owner: o, repo: r };
}

async function readJsonArraySafe(filePath) {
  if (!filePath) return [];
  try {
    const raw = JSON.parse(await fs.readFile(filePath, 'utf8'));
    if (Array.isArray(raw)) return raw;
    if (Array.isArray(raw?.sources)) return raw.sources;
    return [];
  } catch {
    return [];
  }
}

function normalizeSourceEntry(raw, { custom = false } = {}) {
  const parsed = raw?.owner && raw?.repo
    ? { owner: String(raw.owner).trim(), repo: String(raw.repo).trim(), repoUrl: raw.repoUrl || `https://github.com/${raw.owner}/${raw.repo}` }
    : parseGithubUrl(raw?.repoUrl || raw?.slug || '', { allowShorthand: true });
  if (!parsed) return null;
  const slug = `${parsed.owner}/${parsed.repo}`.toLowerCase();
  const id = String(raw?.id || `${parsed.owner}-${parsed.repo}`)
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'registry-item';

  return {
    id,
    name: String(raw?.name || parsed.repo).trim(),
    owner: parsed.owner,
    repo: parsed.repo,
    slug: `${parsed.owner}/${parsed.repo}`,
    slugKey: slug,
    repoUrl: parsed.repoUrl,
    category: String(raw?.category || 'Skills & Plugins').trim(),
    kind: raw?.kind === 'plugin' ? 'plugin' : 'skill-pack',
    badge: custom ? String(raw?.badge || 'Custom') : String(raw?.badge || 'Community'),
    summary: String(raw?.summary || 'Community-shared GitHub skill or plugin repository.').trim(),
    defaultBranch: String(raw?.defaultBranch || 'main').trim() || 'main',
    fallbackStars: Number.isFinite(Number(raw?.fallbackStars)) ? Number(raw.fallbackStars) : 0,
    tags: Array.isArray(raw?.tags) ? raw.tags.map((t) => String(t).trim()).filter(Boolean) : [],
    custom,
  };
}

/**
 * Loads built-in and user-added registry repository sources, deduplicated by owner/repo.
 */
export async function loadRegistrySources({ registriesFile, customRegistriesFile } = {}) {
  const [builtinRaw, customRaw] = await Promise.all([
    readJsonArraySafe(registriesFile),
    readJsonArraySafe(customRegistriesFile),
  ]);

  const bySlug = new Map();
  for (const item of builtinRaw) {
    const normalized = normalizeSourceEntry(item, { custom: false });
    if (normalized && !bySlug.has(normalized.slugKey)) {
      bySlug.set(normalized.slugKey, normalized);
    }
  }
  for (const item of customRaw) {
    const normalized = normalizeSourceEntry(item, { custom: true });
    if (normalized && !bySlug.has(normalized.slugKey)) {
      bySlug.set(normalized.slugKey, normalized);
    }
  }
  return Array.from(bySlug.values());
}

/**
 * Adds a custom GitHub repository source to `.local-data/custom-registries.json`.
 */
export async function addCustomRegistrySource({
  customRegistriesFile,
  registriesFile = null,
  repoInput,
  name = '',
  category = 'Custom',
  summary = '',
  kind = 'skill-pack',
}) {
  const parsed = parseGithubUrl(repoInput, { allowShorthand: true });
  if (!parsed) {
    throw new Error('Please enter a valid GitHub repository URL or owner/repo shorthand.');
  }
  assertSafeRepoSlug(parsed.owner, parsed.repo);

  const existingCustom = await readJsonArraySafe(customRegistriesFile);
  const entry = normalizeSourceEntry(
    {
      name: String(name || parsed.repo).trim(),
      owner: parsed.owner,
      repo: parsed.repo,
      repoUrl: parsed.repoUrl,
      category: String(category || 'Custom').trim(),
      kind: kind === 'plugin' ? 'plugin' : 'skill-pack',
      badge: 'Custom',
      summary: String(summary || `Custom GitHub repository (${parsed.owner}/${parsed.repo}).`).trim(),
      defaultBranch: 'main',
      fallbackStars: 0,
    },
    { custom: true }
  );

  const nextCustom = existingCustom
    .map((item) => normalizeSourceEntry(item, { custom: true }))
    .filter((item) => item && item.slugKey !== entry.slugKey);
  nextCustom.push(entry);

  await fs.mkdir(path.dirname(customRegistriesFile), { recursive: true });
  await fs.writeFile(customRegistriesFile, JSON.stringify(nextCustom, null, 2), 'utf8');

  const sources = await loadRegistrySources({ registriesFile, customRegistriesFile });
  return { entry, sources };
}

/**
 * Removes a custom GitHub repository source by id or owner/repo slug.
 */
export async function removeCustomRegistrySource({ customRegistriesFile, registriesFile = null, idOrSlug }) {
  const needle = String(idOrSlug || '').trim().toLowerCase();
  if (!needle) {
    throw new Error('Missing custom source identifier.');
  }
  const existingCustom = await readJsonArraySafe(customRegistriesFile);
  const normalized = existingCustom
    .map((item) => normalizeSourceEntry(item, { custom: true }))
    .filter(Boolean);

  const filtered = normalized.filter(
    (item) => item.id.toLowerCase() !== needle && item.slugKey !== needle
  );
  const removed = filtered.length !== normalized.length;

  await fs.mkdir(path.dirname(customRegistriesFile), { recursive: true });
  await fs.writeFile(customRegistriesFile, JSON.stringify(filtered, null, 2), 'utf8');

  const sources = await loadRegistrySources({ registriesFile, customRegistriesFile });
  return { removed, sources };
}

function getEffectiveStars(item) {
  if (typeof item?.stars === 'number' && Number.isFinite(item.stars)) return item.stars;
  return Number(item?.fallbackStars || 0);
}

function getDaysSincePush(pushedAt, nowMs) {
  if (!pushedAt) return null;
  const ts = Date.parse(pushedAt);
  if (!Number.isFinite(ts)) return null;
  return Math.max(0, (nowMs - ts) / ONE_DAY_MS);
}

/**
 * Deterministically ranks leaderboard repositories across 'all-time', 'trending', or 'hot' views.
 */
export function rankLeaderboardItems(items = [], view = 'all-time', { nowMs = Date.now() } = {}) {
  const normalizedView = view === 'trending' || view === 'hot' ? view : 'all-time';
  const scored = items.map((item) => {
    const starsCount = getEffectiveStars(item);
    const days = getDaysSincePush(item.pushedAt, nowMs);
    const starsDelta = Math.max(0, Number(item.starsDelta || 0));

    let score = starsCount;
    let isRecent14 = 0;

    if (normalizedView === 'trending') {
      const recencyBoost = days !== null && days <= 30 ? 1 + (30 - days) / 30 : 1;
      score = Math.log10(starsCount + 10) * recencyBoost + starsDelta * 0.25;
    } else if (normalizedView === 'hot') {
      isRecent14 = days !== null && days <= 14 ? 1 : 0;
      const freshness = days !== null ? Math.max(0, 30 - Math.min(30, days)) : 0;
      score = freshness * 2 + starsDelta * 0.5 + Math.log10(starsCount + 10);
    }

    return {
      ...item,
      effectiveStars: starsCount,
      _score: score,
      _isRecent14: isRecent14,
      _pushedMs: item.pushedAt ? Date.parse(item.pushedAt) || 0 : 0,
    };
  });

  scored.sort((a, b) => {
    if (normalizedView === 'hot' && b._isRecent14 !== a._isRecent14) {
      return b._isRecent14 - a._isRecent14;
    }
    if (b._score !== a._score) return b._score - a._score;
    if (normalizedView === 'hot' && b._pushedMs !== a._pushedMs) {
      return b._pushedMs - a._pushedMs;
    }
    if (b.effectiveStars !== a.effectiveStars) return b.effectiveStars - a.effectiveStars;
    return String(a.name || '').localeCompare(String(b.name || ''));
  });

  return scored.map((entry, idx) => {
    const { _score, _isRecent14, _pushedMs, ...clean } = entry;
    return { ...clean, rank: idx + 1 };
  });
}

/**
 * Attaches local installed status, scopes, and active state badges to leaderboard entries.
 */
export function attachLocalInstallStatus(entries = [], scanResult = null, { lang = 'en' } = {}) {
  if (!scanResult) {
    return entries.map((entry) => ({
      ...entry,
      installedStatus: {
        installed: false,
        scopes: [],
        active: false,
        localIds: [],
        badgeText: null,
      },
    }));
  }

  const localItems = [];
  for (const p of scanResult.plugins || []) {
    localItems.push({ ...p, scope: p.scope || 'global' });
  }
  for (const s of scanResult.globalSkills || []) {
    localItems.push({ ...s, scope: 'global' });
  }
  for (const s of scanResult.projectSkills || []) {
    localItems.push({ ...s, scope: 'project' });
  }
  if (!scanResult.globalSkills && !scanResult.projectSkills && Array.isArray(scanResult.skills)) {
    for (const s of scanResult.skills) {
      localItems.push({ ...s, scope: s.scope || 'global' });
    }
  }

  return entries.map((entry) => {
    const entrySlug = `${entry.owner}/${entry.repo}`.toLowerCase();
    const entryRepoLower = String(entry.repo || '').toLowerCase();
    const entryIdLower = String(entry.id || '').toLowerCase();

    const matches = localItems.filter((item) => {
      const ghSlug = item.github?.owner && item.github?.repo
        ? `${item.github.owner}/${item.github.repo}`.toLowerCase()
        : '';
      if (ghSlug && ghSlug === entrySlug) return true;
      const itemId = String(item.id || '').toLowerCase();
      return itemId === entryRepoLower || itemId === entryIdLower;
    });

    if (matches.length === 0) {
      return {
        ...entry,
        installedStatus: {
          installed: false,
          scopes: [],
          active: false,
          localIds: [],
          badgeText: null,
        },
      };
    }

    const scopes = Array.from(new Set(matches.map((m) => (m.scope === 'project' ? 'project' : 'global'))));
    const active = matches.some((m) => Boolean(m.enabled));
    const localIds = Array.from(new Set(matches.map((m) => m.id).filter(Boolean)));
    const scopeText = scopes
      .map((s) => (s === 'project' ? ts(lang, 'common.project', {}, 'Project') : ts(lang, 'common.global', {}, 'Global')))
      .join(' + ');
    const stateText = active
      ? ts(lang, 'server.leaderboard.stateActive', {}, 'Active')
      : ts(lang, 'server.leaderboard.statePaused', {}, 'Paused');
    const badgeText = ts(
      lang,
      'server.leaderboard.installedBadge',
      { scope: scopeText, state: stateText },
      `Installed (${scopeText} · ${stateText})`
    );

    return {
      ...entry,
      installedStatus: {
        installed: true,
        scopes,
        active,
        localIds,
        badgeText,
      },
    };
  });
}

/**
 * 24-hour local cache and rate-limit-guarded GitHub metadata service for the Leaderboard tab.
 */
export class LeaderboardService {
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
        remaining: typeof parsed.remaining === 'number' ? parsed.remaining : null,
        repos: parsed.repos && typeof parsed.repos === 'object' ? parsed.repos : {},
      };
    } catch {
      return { updatedAt: null, rateLimitedUntil: null, remaining: null, repos: {} };
    }
  }

  async writeCache(state) {
    await fs.mkdir(path.dirname(this.cacheFile), { recursive: true });
    await fs.writeFile(this.cacheFile, JSON.stringify(state, null, 2), 'utf8');
  }

  async refresh(sources = [], { force = false, nowMs = Date.now(), lang = 'en' } = {}) {
    const state = await this.readCache();
    const rateLimitMs = state.rateLimitedUntil ? Date.parse(state.rateLimitedUntil) : NaN;
    if (!force && Number.isFinite(rateLimitMs) && rateLimitMs > nowMs) {
      return {
        ok: true,
        fetchedCount: 0,
        rateLimited: true,
        remaining: 0,
        rateLimitedUntil: state.rateLimitedUntil,
        updatedAt: state.updatedAt,
        notice: ts(lang, 'server.leaderboard.noticeRateEarlier', {}, 'GitHub’s free hourly rate limit was reached earlier. Showing your cached leaderboard rankings safely.'),
        repos: state.repos,
      };
    }

    const unique = new Map();
    for (const s of sources) {
      if (!s?.owner || !s?.repo) continue;
      const key = `${s.owner}/${s.repo}`.toLowerCase();
      if (!unique.has(key)) unique.set(key, s);
    }

    let fetchedCount = 0;
    let rateLimited = false;
    let offlineError = false;
    let remaining = state.remaining;
    let rateLimitedUntil = null;

    for (const [slugKey, source] of unique.entries()) {
      const existing = state.repos[slugKey];
      if (!force && existing?.fetchedAt && nowMs - Date.parse(existing.fetchedAt) < ONE_DAY_MS) {
        continue;
      }
      if (typeof this.fetchImpl !== 'function') break;

      try {
        const res = await this.fetchImpl(
          `https://api.github.com/repos/${encodeURIComponent(source.owner)}/${encodeURIComponent(source.repo)}`,
          {
            headers: {
              Accept: 'application/vnd.github+json',
              'User-Agent': 'antigravity-visual-manager',
            },
          }
        );

        const remHeader = res.headers?.get?.('x-ratelimit-remaining');
        if (remHeader !== null && remHeader !== undefined && remHeader !== '') {
          const parsedRem = Number(remHeader);
          if (Number.isFinite(parsedRem)) remaining = parsedRem;
        }

        const resetHeader = res.headers?.get?.('x-ratelimit-reset');
        const resetSec = resetHeader ? Number(resetHeader) : NaN;

        if (res.status === 403 || res.status === 429 || remaining === 0) {
          rateLimited = true;
          rateLimitedUntil =
            Number.isFinite(resetSec) && resetSec * 1000 > nowMs
              ? new Date(resetSec * 1000).toISOString()
              : new Date(nowMs + 60 * 60 * 1000).toISOString();
          if (!res.ok) break;
        }

        if (res.ok) {
          const data = await res.json();
          const newStars = typeof data.stargazers_count === 'number' ? data.stargazers_count : existing?.stars ?? null;
          const prevStars = typeof existing?.stars === 'number' ? existing.stars : null;
          const starsDelta =
            prevStars !== null && typeof newStars === 'number'
              ? newStars - prevStars
              : existing?.starsDelta ?? 0;

          state.repos[slugKey] = {
            owner: data.owner?.login || source.owner,
            repo: data.name || source.repo,
            stars: newStars,
            starsDelta,
            forks: typeof data.forks_count === 'number' ? data.forks_count : existing?.forks ?? null,
            pushedAt: data.pushed_at || existing?.pushedAt || null,
            updatedAt: data.updated_at || existing?.updatedAt || null,
            defaultBranch: data.default_branch || source.defaultBranch || 'main',
            description:
              typeof data.description === 'string' && data.description.trim()
                ? data.description.trim()
                : existing?.description || null,
            fetchedAt: new Date(nowMs).toISOString(),
          };
          fetchedCount += 1;
        }

        if (rateLimited) break;
      } catch {
        offlineError = true;
        break;
      }
    }

    if (fetchedCount > 0 || (!rateLimited && !offlineError)) {
      state.updatedAt = new Date(nowMs).toISOString();
    }
    state.remaining = remaining;
    state.rateLimitedUntil = rateLimited ? rateLimitedUntil : null;
    await this.writeCache(state);

    let notice = null;
    if (rateLimited) {
      notice = ts(lang, 'server.leaderboard.noticeRateNow', {}, 'GitHub’s free hourly rate limit was reached. Cached rankings were kept safely—try Refresh again later.');
    } else if (offlineError) {
      notice = ts(lang, 'server.leaderboard.noticeOffline', {}, 'Could not reach GitHub right now. Showing offline/cached leaderboard rankings.');
    }

    return {
      ok: true,
      fetchedCount,
      rateLimited,
      offlineError,
      remaining,
      rateLimitedUntil: state.rateLimitedUntil,
      updatedAt: state.updatedAt,
      notice,
      repos: state.repos,
    };
  }

  async getLeaderboard({ sources = [], view = 'all-time', scanResult = null, nowMs = Date.now(), notice = null, lang = 'en' } = {}) {
    const cache = await this.readCache();
    const merged = sources.map((source) => {
      const cached = cache.repos?.[source.slugKey];
      const hasLiveStars = typeof cached?.stars === 'number';
      return {
        ...source,
        stars: hasLiveStars ? cached.stars : null,
        starsDelta: cached?.starsDelta ?? 0,
        forks: cached?.forks ?? null,
        pushedAt: cached?.pushedAt || null,
        defaultBranch: cached?.defaultBranch || source.defaultBranch || 'main',
        summary: source.summary || cached?.description || '',
        githubDescription: cached?.description || null,
        fetchedAt: cached?.fetchedAt || null,
        starsSource: hasLiveStars ? 'github' : 'catalog',
      };
    });

    const ranked = rankLeaderboardItems(merged, view, { nowMs });
    const items = attachLocalInstallStatus(ranked, scanResult, { lang });
    const rateLimitMs = cache.rateLimitedUntil ? Date.parse(cache.rateLimitedUntil) : NaN;
    const isRateLimited = Boolean(
      (Number.isFinite(rateLimitMs) && rateLimitMs > nowMs) || cache.remaining === 0
    );
    const cacheAgeMs = cache.updatedAt ? Math.max(0, nowMs - Date.parse(cache.updatedAt)) : null;

    return {
      view: view === 'trending' || view === 'hot' ? view : 'all-time',
      items,
      cacheMeta: {
        updatedAt: cache.updatedAt,
        rateLimitedUntil: cache.rateLimitedUntil,
        remaining: cache.remaining,
        isRateLimited,
        cacheAgeMs,
        ttlMs: ONE_DAY_MS,
        notice:
          notice ||
          (isRateLimited
            ? ts(lang, 'server.leaderboard.noticeRateEarlier', {}, 'GitHub rate limit active. Showing cached leaderboard rankings.')
            : null),
      },
    };
  }
}

async function hasPluginManifest(dir) {
  const candidates = [
    'plugin.json',
    path.join('.antigravity-plugin', 'plugin.json'),
    path.join('.gemini-plugin', 'plugin.json'),
    path.join('.claude-plugin', 'plugin.json'),
    'gemini-extension.json',
  ];
  for (const rel of candidates) {
    try {
      await fs.access(path.join(dir, rel));
      return true;
    } catch {
      // Optional
    }
  }
  return false;
}

/**
 * Installs a GitHub repository directly into Global or Project scope without any third-party telemetry.
 * Prefers `git clone --depth 1` and falls back to GitHub's zipball archive if git is unavailable.
 */
export async function installRegistryRepo({
  owner,
  repo,
  defaultBranch = 'main',
  targetScope = 'global',
  projectDir = '',
  paths,
  execFileImpl = execFileAsync,
  fetchImpl = globalThis.fetch,
  lang = 'en',
}) {
  const safe = assertSafeRepoSlug(owner, repo);
  if (targetScope !== 'global' && targetScope !== 'project') {
    throw new Error(ts(lang, 'server.errors.scopeGlobalOrProject', {}, 'Please choose either "global" or "project" scope.'));
  }

  const repoUrl = `https://github.com/${safe.owner}/${safe.repo}.git`;
  const destBase =
    targetScope === 'project'
      ? path.join(path.resolve(projectDir || paths.defaultProjectDir), '.agents', 'skills')
      : paths.pluginsDir;
  const destDir = path.join(destBase, safe.repo);

  const checkPaths = [destDir];
  if (targetScope === 'global' && paths.globalSkillsDir) {
    checkPaths.push(path.join(paths.globalSkillsDir, safe.repo));
  }
  for (const p of checkPaths) {
    const exists = await fs.access(p).then(() => true).catch(() => false);
    if (exists) {
      throw new Error(`"${safe.repo}" is already installed at ${p}.`);
    }
  }

  await fs.mkdir(path.dirname(destDir), { recursive: true });
  let method = 'git-clone';

  try {
    await execFileImpl('git', ['clone', '--depth', '1', repoUrl, destDir], { timeout: 60000 });
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      await fs.rm(destDir, { recursive: true, force: true }).catch(() => {});
      throw new Error(`Could not download "${safe.owner}/${safe.repo}" from GitHub (${err?.message || 'git clone failed'}).`);
    }

    if (typeof fetchImpl !== 'function') {
      throw new Error('Git is not installed and archive download is unavailable.');
    }

    method = 'zipball';
    const branch = String(defaultBranch || 'main').trim() || 'main';
    const zipUrl = `https://codeload.github.com/${encodeURIComponent(safe.owner)}/${encodeURIComponent(safe.repo)}/zip/refs/heads/${encodeURIComponent(branch)}`;
    const res = await fetchImpl(zipUrl, {
      headers: { 'User-Agent': 'antigravity-visual-manager' },
    });
    if (!res.ok) {
      throw new Error(`Could not download archive for "${safe.owner}/${safe.repo}" (HTTP ${res.status}).`);
    }
    const zipBuf = Buffer.from(await res.arrayBuffer());
    const extracted = extractZipEntries(zipBuf);
    const stripped = stripCommonRootPrefix(extracted);

    await fs.mkdir(destDir, { recursive: true });
    try {
      for (const entry of stripped.files) {
        const cleanRel = sanitizeArchivePath(entry.path);
        if (!cleanRel) continue;
        const outPath = path.resolve(destDir, cleanRel);
        if (!isPathInside(outPath, destDir)) {
          throw new Error('Archive contains an unsafe file path.');
        }
        await fs.mkdir(path.dirname(outPath), { recursive: true });
        await fs.writeFile(outPath, entry.data);
      }
    } catch (writeErr) {
      await fs.rm(destDir, { recursive: true, force: true }).catch(() => {});
      throw writeErr;
    }
  }

  let finalDest = destDir;
  if (targetScope === 'global' && paths.globalSkillsDir) {
    const isPlugin = await hasPluginManifest(destDir);
    const hasRootSkill = await fs.access(path.join(destDir, 'SKILL.md')).then(() => true).catch(() => false);
    if (!isPlugin && hasRootSkill) {
      const skillDest = path.join(paths.globalSkillsDir, safe.repo);
      await moveDirSafe(destDir, skillDest);
      finalDest = skillDest;
    }
  }

  const scopeText = targetScope === 'project'
    ? ts(lang, 'common.thisProject', {}, 'This Project')
    : ts(lang, 'common.global', {}, 'Global');
  return {
    ok: true,
    installedId: safe.repo,
    slug: `${safe.owner}/${safe.repo}`,
    installedTo: finalDest,
    method,
    targetScope,
    message: ts(
      lang,
      'server.leaderboard.installedMsg',
      { owner: safe.owner, repo: safe.repo, scope: scopeText, dest: finalDest },
      `Installed "${safe.owner}/${safe.repo}" directly into ${scopeText} (${finalDest}).`
    ),
  };
}
