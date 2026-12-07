import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Simple persistent string-key collection stored as JSON (used for pinned & learned items).
 */
export class JsonCollectionStore {
  constructor(filePath) {
    this.filePath = filePath;
  }

  async list() {
    try {
      const raw = JSON.parse(await fs.readFile(this.filePath, 'utf8'));
      return Array.isArray(raw.items) ? raw.items : [];
    } catch {
      return [];
    }
  }

  async set(key, enabled) {
    const current = new Set(await this.list());
    if (enabled) {
      current.add(String(key));
    } else {
      current.delete(String(key));
    }
    const items = Array.from(current);
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    await fs.writeFile(this.filePath, JSON.stringify({ items }, null, 2), 'utf8');
    return items;
  }
}

const VALID_UI_MODES = new Set(['simple', 'advanced']);
const VALID_THEMES = new Set(['system', 'light', 'dark']);
const VALID_PROJECT_TYPES = new Set(['coding', 'career', 'marketing', 'ops', 'general']);

export const DEFAULT_SERVER_PORT = 4318;
export const MIN_CONFIGURABLE_PORT = 1024;
export const MAX_CONFIGURABLE_PORT = 65535;

/**
 * Validates an optional user-configured fixed server port (1024..65535 or null for default).
 * Returns null for blank/empty, integer for valid, or undefined for invalid input.
 */
export function parseFixedPortPreference(raw) {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim();
  if (!text) return null;
  if (!/^\d+$/.test(text)) return undefined;
  const num = Number(text);
  if (!Number.isInteger(num) || num < MIN_CONFIGURABLE_PORT || num > MAX_CONFIGURABLE_PORT) {
    return undefined;
  }
  return num;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Persists novice-friendly UI preferences (like delayed hover tooltips) and playbook progress.
 */
export class PreferencesStore {
  constructor(filePath) {
    this.filePath = filePath;
  }

  async get() {
    const defaults = {
      tooltipsEnabled: true,
      uiMode: 'simple',
      theme: 'dark',
      welcomeDismissed: false,
      language: 'en',
      autoBackupEnabled: false,
      playbookByProject: {},
      hiddenByProject: {},
      reviewedStale: {},
      ignoredDuplicates: [],
      ignoredMissingRepos: [],
      collapsedCards: {},
      pathOverrides: {},
      projectOnlyExemptions: {},
      projectTypeByProject: {},
      fixedPort: null,
    };
    try {
      const raw = JSON.parse(await fs.readFile(this.filePath, 'utf8'));
      const cleanExemptions = {};
      if (isPlainObject(raw.projectOnlyExemptions)) {
        for (const [k, v] of Object.entries(raw.projectOnlyExemptions)) {
          if (typeof v === 'boolean') cleanExemptions[k] = v;
        }
      }
      const cleanProjectTypes = {};
      if (isPlainObject(raw.projectTypeByProject)) {
        for (const [k, v] of Object.entries(raw.projectTypeByProject)) {
          if (typeof v === 'string' && VALID_PROJECT_TYPES.has(v)) cleanProjectTypes[k] = v;
        }
      }
      const parsedPort = parseFixedPortPreference(raw.fixedPort);
      return {
        tooltipsEnabled: typeof raw.tooltipsEnabled === 'boolean' ? raw.tooltipsEnabled : true,
        uiMode: VALID_UI_MODES.has(raw.uiMode) ? raw.uiMode : 'simple',
        theme: VALID_THEMES.has(raw.theme) ? raw.theme : 'dark',
        welcomeDismissed: typeof raw.welcomeDismissed === 'boolean' ? raw.welcomeDismissed : false,
        language: typeof raw.language === 'string' && raw.language.trim() ? raw.language.trim() : 'en',
        autoBackupEnabled: typeof raw.autoBackupEnabled === 'boolean' ? raw.autoBackupEnabled : false,
        playbookByProject: isPlainObject(raw.playbookByProject) ? raw.playbookByProject : {},
        hiddenByProject: isPlainObject(raw.hiddenByProject) ? raw.hiddenByProject : {},
        reviewedStale: isPlainObject(raw.reviewedStale) ? raw.reviewedStale : {},
        ignoredDuplicates: Array.isArray(raw.ignoredDuplicates) ? raw.ignoredDuplicates : [],
        ignoredMissingRepos: Array.isArray(raw.ignoredMissingRepos) ? raw.ignoredMissingRepos : [],
        collapsedCards: isPlainObject(raw.collapsedCards) ? raw.collapsedCards : {},
        pathOverrides: isPlainObject(raw.pathOverrides) ? raw.pathOverrides : {},
        projectOnlyExemptions: cleanExemptions,
        projectTypeByProject: cleanProjectTypes,
        fixedPort: parsedPort === undefined ? null : parsedPort,
      };
    } catch {
      return defaults;
    }
  }

  async update(patch = {}) {
    const current = await this.get();
    const mergedOverrides = isPlainObject(patch.pathOverrides)
      ? { ...current.pathOverrides, ...patch.pathOverrides }
      : current.pathOverrides;
    const cleanOverrides = {};
    for (const [k, v] of Object.entries(mergedOverrides || {})) {
      if (v) cleanOverrides[k] = v;
    }

    const mergedReviewedStale = isPlainObject(patch.reviewedStale)
      ? { ...current.reviewedStale, ...patch.reviewedStale }
      : current.reviewedStale;
    const cleanReviewedStale = {};
    for (const [k, v] of Object.entries(mergedReviewedStale || {})) {
      if (v) cleanReviewedStale[k] = v;
    }

    const mergedExemptions = isPlainObject(patch.projectOnlyExemptions)
      ? { ...current.projectOnlyExemptions, ...patch.projectOnlyExemptions }
      : current.projectOnlyExemptions;
    const cleanExemptions = {};
    for (const [k, v] of Object.entries(mergedExemptions || {})) {
      if (typeof v === 'boolean') cleanExemptions[k] = v;
    }

    const mergedProjectTypes = isPlainObject(patch.projectTypeByProject)
      ? { ...current.projectTypeByProject, ...patch.projectTypeByProject }
      : current.projectTypeByProject;
    const cleanProjectTypes = {};
    for (const [k, v] of Object.entries(mergedProjectTypes || {})) {
      if (typeof v === 'string' && VALID_PROJECT_TYPES.has(v)) cleanProjectTypes[k] = v;
    }

    let nextFixedPort = current.fixedPort ?? null;
    if (Object.prototype.hasOwnProperty.call(patch, 'fixedPort')) {
      const parsedPort = parseFixedPortPreference(patch.fixedPort);
      if (parsedPort === undefined) {
        throw new Error(
          `Invalid fixed port. Choose a number between ${MIN_CONFIGURABLE_PORT} and ${MAX_CONFIGURABLE_PORT}, or leave blank for default ${DEFAULT_SERVER_PORT}.`
        );
      }
      nextFixedPort = parsedPort;
    }

    const next = {
      tooltipsEnabled: typeof patch.tooltipsEnabled === 'boolean' ? patch.tooltipsEnabled : current.tooltipsEnabled,
      uiMode: VALID_UI_MODES.has(patch.uiMode) ? patch.uiMode : current.uiMode,
      theme: VALID_THEMES.has(patch.theme) ? patch.theme : current.theme,
      welcomeDismissed:
        typeof patch.welcomeDismissed === 'boolean' ? patch.welcomeDismissed : current.welcomeDismissed,
      language: typeof patch.language === 'string' && patch.language.trim() ? patch.language.trim() : current.language,
      autoBackupEnabled:
        typeof patch.autoBackupEnabled === 'boolean' ? patch.autoBackupEnabled : current.autoBackupEnabled,
      playbookByProject: isPlainObject(patch.playbookByProject)
        ? { ...current.playbookByProject, ...patch.playbookByProject }
        : current.playbookByProject,
      hiddenByProject: isPlainObject(patch.hiddenByProject)
        ? { ...current.hiddenByProject, ...patch.hiddenByProject }
        : current.hiddenByProject,
      reviewedStale: cleanReviewedStale,
      ignoredDuplicates: Array.isArray(patch.ignoredDuplicates) ? patch.ignoredDuplicates : current.ignoredDuplicates,
      ignoredMissingRepos: Array.isArray(patch.ignoredMissingRepos)
        ? patch.ignoredMissingRepos
        : current.ignoredMissingRepos,
      collapsedCards: isPlainObject(patch.collapsedCards)
        ? { ...current.collapsedCards, ...patch.collapsedCards }
        : current.collapsedCards,
      pathOverrides: cleanOverrides,
      projectOnlyExemptions: cleanExemptions,
      projectTypeByProject: cleanProjectTypes,
      fixedPort: nextFixedPort,
    };
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    await fs.writeFile(this.filePath, JSON.stringify(next, null, 2), 'utf8');
    return next;
  }
}
