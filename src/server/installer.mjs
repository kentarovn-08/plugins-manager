import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { isPathInside } from './environment.mjs';
import { parseFrontmatter } from './yaml-lite.mjs';

function slugify(input) {
  return String(input || 'new-skill')
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'new-skill';
}

export function sanitizeArchivePath(entryName) {
  const normalized = entryName.replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = normalized.split('/').filter((p) => p && p !== '.');
  if (parts.some((p) => p === '..')) {
    throw new Error('Archive contains an unsafe folder path.');
  }
  return parts.join('/');
}

/**
 * Pure Node.js ZIP reader supporting stored (0) and deflate (8) entries.
 */
export function extractZipEntries(zipBuffer) {
  let eocdOffset = -1;
  for (let i = zipBuffer.length - 22; i >= Math.max(0, zipBuffer.length - 65558); i--) {
    if (zipBuffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('That .zip file appears incomplete or damaged.');
  }

  const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
  let offset = zipBuffer.readUInt32LE(eocdOffset + 16);
  const entries = [];

  for (let i = 0; i < totalEntries; i++) {
    if (zipBuffer.readUInt32LE(offset) !== 0x02014b50) break;
    const method = zipBuffer.readUInt16LE(offset + 10);
    const compSize = zipBuffer.readUInt32LE(offset + 20);
    const nameLen = zipBuffer.readUInt16LE(offset + 28);
    const extraLen = zipBuffer.readUInt16LE(offset + 30);
    const commentLen = zipBuffer.readUInt16LE(offset + 32);
    const localHeaderOffset = zipBuffer.readUInt32LE(offset + 42);
    const rawName = zipBuffer.subarray(offset + 46, offset + 46 + nameLen).toString('utf8');
    offset += 46 + nameLen + extraLen + commentLen;

    if (rawName.endsWith('/')) continue;

    const lfhNameLen = zipBuffer.readUInt16LE(localHeaderOffset + 26);
    const lfhExtraLen = zipBuffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
    const compressed = zipBuffer.subarray(dataStart, dataStart + compSize);

    let data;
    if (method === 0) {
      data = Buffer.from(compressed);
    } else if (method === 8) {
      data = zlib.inflateRawSync(compressed);
    } else {
      throw new Error('This .zip file uses an unsupported compression format.');
    }

    const cleanPath = sanitizeArchivePath(rawName);
    if (cleanPath) {
      entries.push({ path: cleanPath, data });
    }
  }

  return entries;
}

export function stripCommonRootPrefix(entries) {
  if (entries.length === 0) return { rootName: null, files: [] };
  const firstParts = entries.map((e) => e.path.split('/'));
  const topSegments = new Set(firstParts.map((p) => p[0]));
  if (topSegments.size === 1 && firstParts.every((p) => p.length > 1)) {
    const rootName = firstParts[0][0];
    return {
      rootName,
      files: entries.map((e) => ({
        path: e.path.split('/').slice(1).join('/'),
        data: e.data,
      })),
    };
  }
  return { rootName: null, files: entries };
}

/**
 * Installs dropped/selected files (single SKILL.md, folder files, or .zip archive)
 * into the target skills or plugins directory.
 */
export async function installUploadedFiles({ targetSkillsDir, targetPluginsDir = null, files = [] }) {
  if (!Array.isArray(files) || files.length === 0) {
    throw new Error('No files were selected to install.');
  }

  let normalized = [];
  let suggestedName = null;

  if (files.length === 1 && files[0].relativePath.toLowerCase().endsWith('.zip')) {
    const zipBuf = Buffer.from(files[0].contentBase64, 'base64');
    const extracted = extractZipEntries(zipBuf);
    const stripped = stripCommonRootPrefix(extracted);
    suggestedName = stripped.rootName || path.basename(files[0].relativePath, '.zip');
    normalized = stripped.files;
  } else {
    const rawEntries = files.map((f) => ({
      path: sanitizeArchivePath(f.relativePath),
      data: Buffer.from(f.contentBase64, 'base64'),
    }));
    const stripped = stripCommonRootPrefix(rawEntries);
    suggestedName = stripped.rootName;
    normalized = stripped.files;
  }

  const hasPluginJson = normalized.some((f) => f.path.toLowerCase() === 'plugin.json');
  const skillMdEntry = normalized.find((f) => f.path.toLowerCase() === 'skill.md');

  if (!hasPluginJson && !skillMdEntry) {
    throw new Error('Could not find a SKILL.md or plugin.json file inside what you dropped.');
  }

  let baseDir = targetSkillsDir;
  let itemKind = 'skill';
  if (hasPluginJson && targetPluginsDir) {
    baseDir = targetPluginsDir;
    itemKind = 'plugin';
    try {
      const manifest = JSON.parse(normalized.find((f) => f.path.toLowerCase() === 'plugin.json').data.toString('utf8'));
      if (manifest?.name) suggestedName = manifest.name;
    } catch {
      // Keep suggestedName
    }
  } else if (skillMdEntry) {
    const parsed = parseFrontmatter(skillMdEntry.data.toString('utf8'));
    if (parsed.frontmatter?.name) suggestedName = parsed.frontmatter.name;
  }

  const installedId = slugify(suggestedName);
  const destDir = path.join(baseDir, installedId);

  try {
    await fs.access(destDir);
    throw new Error(`"${installedId}" is already installed in this folder.`);
  } catch (err) {
    if (err.message.includes('already installed')) throw err;
  }

  await fs.mkdir(destDir, { recursive: true });
  for (const entry of normalized) {
    const outPath = path.resolve(destDir, entry.path);
    if (!isPathInside(outPath, destDir)) {
      throw new Error('Unsafe file path detected.');
    }
    await fs.mkdir(path.dirname(outPath), { recursive: true });
    await fs.writeFile(outPath, entry.data);
  }

  return { installedId, itemKind, destDir };
}
