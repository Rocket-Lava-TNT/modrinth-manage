import { createInterface } from 'node:readline';
import { readModpack } from '../reader.js';
import { writeModpack } from '../writer.js';
import { parseDownloadUrl, getProject } from '../api.js';
import { printError, printSuccess, printWarning } from '../output.js';
import { type FileEntry } from '../types.js';

/**
 * Remove a mod from a modpack.
 *
 * Matching priority:
 *   1. Exact project ID match (8-char base62 from download URL)
 *   2. Exact slug match (resolves via API to project ID)
 *   3. Filename/path substring match (fallback)
 */
export async function removeCommand(
  filePath: string,
  idOrName: string,
  options?: { yes?: boolean },
): Promise<void> {
  const { index, overrides } = readModpack(filePath);

  // ── Try project ID matching first ──────────────────────────────────
  let matches: FileEntry[] = [];

  // 1. Exact project ID match from download URLs
  matches = index.files.filter((f) => {
    if (f.downloads.length > 0) {
      const parsed = parseDownloadUrl(f.downloads[0]);
      return parsed?.projectId === idOrName;
    }
    return false;
  });

  // 2. Try resolving as slug via API, then match by project ID
  if (matches.length === 0 && idOrName.length > 1) {
    try {
      const project = await getProject(idOrName);
      matches = index.files.filter((f) => {
        if (f.downloads.length > 0) {
          const parsed = parseDownloadUrl(f.downloads[0]);
          return parsed?.projectId === project.id;
        }
        return false;
      });
      if (matches.length > 0) {
        console.log(`Resolved "${idOrName}" → ${project.title} (${project.id})`);
      }
    } catch {
      // Not a valid slug, fall through to filename matching
    }
  }

  // 3. Filename/path substring match (fallback)
  if (matches.length === 0) {
    matches = findMatchesByPath(index.files, idOrName);
  }

  // ── Handle results ─────────────────────────────────────────────────
  if (matches.length === 0) {
    // Show available project IDs for reference
    printError(`No mod matching "${idOrName}" found in the modpack`);
    console.log('\nTip: use `list` to see all mods with their project IDs');
    process.exit(1);
  }

  let toRemove: FileEntry;
  if (matches.length === 1) {
    toRemove = matches[0];
  } else {
    console.log(`\nMultiple matches for "${idOrName}":`);
    // Show with project IDs to distinguish
    for (let i = 0; i < matches.length; i++) {
      const f = matches[i];
      const parsed = f.downloads.length > 0 ? parseDownloadUrl(f.downloads[0]) : null;
      const pid = parsed ? ` [${parsed.projectId}]` : '';
      console.log(`  [${i + 1}] ${f.path}${pid}`);
    }
    const answer = await promptNumber(matches.length);
    if (answer === null) {
      printWarning('Cancelled');
      return;
    }
    toRemove = matches[answer];
  }

  // ── Display and confirm ────────────────────────────────────────────
  const parsed = toRemove.downloads.length > 0 ? parseDownloadUrl(toRemove.downloads[0]) : null;
  let displayName = toRemove.path;
  if (parsed) {
    try {
      const project = await getProject(parsed.projectId);
      displayName = `${project.title} (${parsed.projectId})`;
    } catch {
      displayName = `${toRemove.path} [${parsed.projectId}]`;
    }
  }

  console.log(`\nRemoving: ${displayName}`);

  if (!options?.yes) {
    const confirmed = await confirmRemoval();
    if (!confirmed) {
      printWarning('Cancelled');
      return;
    }
  }

  // ── Remove and write ───────────────────────────────────────────────
  const idx = index.files.indexOf(toRemove);
  index.files.splice(idx, 1);
  const savedPath = writeModpack(filePath, { index, overrides });
  printSuccess(`Removed ${displayName}`);
  console.log(`  Saved: ${savedPath}`);
}

function findMatchesByPath(files: FileEntry[], name: string): FileEntry[] {
  const nameLower = name.toLowerCase();
  return files.filter((f) => {
    const pathLower = f.path.toLowerCase();
    const filename = f.path.split('/').pop()?.toLowerCase() ?? '';

    if (pathLower === nameLower) return true;
    if (filename === nameLower) return true;
    if (pathLower.endsWith('/' + nameLower)) return true;
    if (pathLower.includes(nameLower)) return true;
    if (filename.replace('.jar', '').replace('.zip', '') === nameLower) return true;
    return false;
  });
}

function promptNumber(max: number): Promise<number | null> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question('Select a number (or "c" to cancel): ', (answer) => {
      rl.close();
      if (answer.toLowerCase() === 'c') { resolve(null); return; }
      const i = parseInt(answer, 10) - 1;
      if (isNaN(i) || i < 0 || i >= max) {
        printError(`Invalid: ${answer}`);
        resolve(null);
        return;
      }
      resolve(i);
    });
  });
}

function confirmRemoval(): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question('Are you sure? (y/N): ', (answer) => {
      rl.close();
      resolve(answer.toLowerCase() === 'y' || answer.toLowerCase() === 'yes');
    });
  });
}
