import AdmZip from 'adm-zip';
import { renameSync, unlinkSync, existsSync, copyFileSync, readdirSync } from 'node:fs';
import { dirname, basename, extname, join } from 'node:path';
import { type ModpackData } from './types.js';

export class ModrinthWriteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ModrinthWriteError';
  }
}

/**
 * Find the next versioned output path.
 *
 * Given "pack.mrpack" → "pack-v1.mrpack"
 * Given "pack-v3.mrpack" → "pack-v4.mrpack" (if pack-v4 doesn't exist yet)
 */
export function nextVersionedPath(inputPath: string): string {
  const dir = dirname(inputPath);
  const name = basename(inputPath, extname(inputPath));
  const ext = extname(inputPath) || '.mrpack';

  // Strip existing -v<N> suffix to get base name
  const base = name.replace(/-v\d+$/, '');

  // Find existing versioned files in the same directory
  const versionRegex = new RegExp(`^${escapeRegex(base)}-v(\\d+)\\.mrpack$`, 'i');
  let maxVer = 0;
  try {
    for (const file of readdirSync(dir)) {
      const match = file.match(versionRegex);
      if (match) {
        const v = parseInt(match[1], 10);
        if (v > maxVer) maxVer = v;
      }
    }
  } catch { /* dir unreadable, use v1 */ }

  return join(dir, `${base}-v${maxVer + 1}${ext}`);
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Write a modpack to a versioned output file.
 * The original file is NEVER overwritten.
 * Returns the path of the newly created file.
 */
export function writeModpack(inputPath: string, data: ModpackData): string {
  const outputPath = nextVersionedPath(inputPath);

  const zip = new AdmZip();

  // Add modrinth.index.json
  const jsonString = JSON.stringify(data.index, null, 2);
  zip.addFile('modrinth.index.json', Buffer.from(jsonString, 'utf-8'));

  // Add all overrides
  for (const [relativePath, buffer] of data.overrides) {
    zip.addFile('overrides/' + relativePath, buffer);
  }

  // Atomic write: temp file then rename
  const tmpPath = outputPath + '.tmp';
  try {
    zip.writeZip(tmpPath);
    if (existsSync(outputPath)) {
      try { unlinkSync(outputPath); } catch { /* cross-device, handled below */ }
    }
    try {
      renameSync(tmpPath, outputPath);
    } catch {
      // Cross-device fallback: copy then delete
      copyFileSync(tmpPath, outputPath);
      try { unlinkSync(tmpPath); } catch { /* ok */ }
    }
  } catch (e) {
    try { unlinkSync(tmpPath); } catch { /* ok */ }
    const msg = e instanceof Error ? e.message : String(e);
    throw new ModrinthWriteError(`Failed to write modpack: ${msg}`);
  }

  return outputPath;
}
