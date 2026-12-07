import fs from 'node:fs/promises';
import { watch } from 'node:fs';
import path from 'node:path';

/**
 * Tracks seen item keys on disk so newly added skills/plugins get a "New" badge
 * until the user opens them or clicks "Mark all seen".
 */
export class WatcherTracker {
  constructor(stateFile) {
    this.stateFile = stateFile;
    this.seen = null;
  }

  async #load() {
    if (this.seen) return this.seen;
    try {
      const raw = JSON.parse(await fs.readFile(this.stateFile, 'utf8'));
      if (Array.isArray(raw.seen)) {
        this.seen = new Set(raw.seen);
        return this.seen;
      }
    } catch {
      // First run
    }
    this.seen = null;
    return null;
  }

  async #save() {
    await fs.mkdir(path.dirname(this.stateFile), { recursive: true });
    await fs.writeFile(this.stateFile, JSON.stringify({ seen: Array.from(this.seen || []) }, null, 2), 'utf8');
  }

  async init(initialKeys) {
    const loaded = await this.#load();
    if (!loaded) {
      this.seen = new Set(initialKeys);
      await this.#save();
    }
  }

  async evaluate(currentKeys) {
    const loaded = await this.#load();
    if (!loaded) {
      await this.init(currentKeys);
      return new Set();
    }
    const newKeys = new Set();
    for (const key of currentKeys) {
      if (!this.seen.has(key)) newKeys.add(key);
    }
    return newKeys;
  }

  async markSeen(key) {
    await this.#load();
    if (!this.seen) this.seen = new Set();
    this.seen.add(key);
    await this.#save();
  }

  async markAllSeen(keys) {
    await this.#load();
    if (!this.seen) this.seen = new Set();
    for (const key of keys) this.seen.add(key);
    await this.#save();
  }
}

/**
 * Watches target customization directories and calls onChange (debounced) when files appear or move.
 */
export function startFolderWatcher(dirs, onChange) {
  const watchers = [];
  let timer = null;
  const trigger = () => {
    clearTimeout(timer);
    timer = setTimeout(() => onChange(), 350);
  };

  for (const dir of dirs) {
    try {
      const w = watch(dir, { persistent: false }, trigger);
      w.on('error', () => {
        // Ignore transient Windows/OS watcher errors (EPERM/ENOENT) so sidecar stays alive
      });
      watchers.push(w);
    } catch {
      // Directory may not exist yet
    }
  }

  return () => {
    clearTimeout(timer);
    for (const w of watchers) {
      try {
        w.close();
      } catch {
        // Ignore close error
      }
    }
  };
}
