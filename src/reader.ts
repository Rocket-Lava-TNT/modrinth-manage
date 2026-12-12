import AdmZip from 'adm-zip';
import { existsSync } from 'node:fs';
import { ModrinthIndexSchema } from './schema.js';
import { type ModpackData } from './types.js';

export class ModrinthReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ModrinthReadError';
  }
}

export function readModpack(filePath: string): ModpackData {
  if (!existsSync(filePath)) {
    throw new ModrinthReadError(`File not found: ${filePath}`);
  }

  let zip: AdmZip;
  try {
    zip = new AdmZip(filePath);
  } catch {
    throw new ModrinthReadError(`Not a valid .mrpack file (corrupt ZIP): ${filePath}`);
  }

  // Extract modrinth.index.json
  const indexEntry = zip.getEntry('modrinth.index.json');
  if (!indexEntry) {
    throw new ModrinthReadError('Missing modrinth.index.json in archive');
  }

  let rawJson: unknown;
  try {
    rawJson = JSON.parse(indexEntry.getData().toString('utf-8'));
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new ModrinthReadError(`Failed to parse modrinth.index.json: ${msg}`);
  }

  // Validate with Zod
  const result = ModrinthIndexSchema.safeParse(rawJson);
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `  - ${i.path.join('.') || '<root>'}: ${i.message}`)
      .join('\n');
    throw new ModrinthReadError(`Invalid modrinth.index.json:\n${issues}`);
  }

  // Collect overrides
  const overrides = new Map<string, Buffer>();
  const entries = zip.getEntries();
  for (const entry of entries) {
    if (entry.isDirectory) continue;
    if (entry.entryName.startsWith('overrides/') && entry.entryName !== 'overrides/') {
      const relativePath = entry.entryName.substring('overrides/'.length);
      overrides.set(relativePath, entry.getData());
    }
  }

  return {
    index: result.data,
    overrides,
  };
}
