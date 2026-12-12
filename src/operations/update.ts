import { createInterface } from 'node:readline';
import { readModpack } from '../reader.js';
import { writeModpack } from '../writer.js';
import { getProjectVersions, parseDownloadUrl, detectLoader, toApiLoader, pickBestVersion } from '../api.js';
import { Semaphore } from '../semaphore.js';
import {
  createSpinner,
  printError,
  printHeader,
  printInfo,
  printSuccess,
  printWarning,
  renderDiffTable,
} from '../output.js';
import { type FileEntry, type FileUpdateResult, type ModrinthVersion } from '../types.js';
import chalk from 'chalk';

export async function updateCommand(
  filePath: string,
  names?: string[],
  options?: { yes?: boolean; version?: string },
): Promise<void> {
  const { index, overrides } = readModpack(filePath);
  const loader = detectLoader(index.dependencies);
  const mcVersion = index.dependencies.minecraft;

  // Determine targets
  let targets: FileEntry[];
  if (names && names.length > 0) {
    targets = findMatchingFiles(index.files, names);
    if (targets.length === 0) {
      printError('No matching mods found');
      process.exit(1);
    }
  } else {
    targets = index.files.filter((f) => f.downloads.length > 0);
  }

  const apiLoader = toApiLoader(loader?.type);

  // ── Single-mod interactive mode ─────────────────────────────
  if (targets.length === 1 && !options?.version) {
    await interactiveVersionSelect(
      targets[0], mcVersion, apiLoader, index, overrides, filePath, options,
    );
    return;
  }

  // ── --version pinned mode (single target required) ───────────
  if (options?.version && targets.length === 1) {
    await pinVersion(
      targets[0], mcVersion, apiLoader, options.version, index, overrides, filePath, options,
    );
    return;
  }

  if (options?.version && targets.length > 1) {
    printError('--version can only be used when targeting a single mod');
    process.exit(1);
  }

  // ── Batch mode (all mods / multiple names, no --version) ──────
  printHeader(`Checking updates — ${targets.length} file(s)`);
  printInfo('Minecraft', mcVersion);
  if (loader) printInfo('Loader', `${loader.type} ${loader.version}`);
  console.log('');

  const spinner = createSpinner(`Checking ${targets.length} mod(s) for updates...`);
  const semaphore = new Semaphore(5);
  const results = await Promise.allSettled(
    targets.map(async (file) => {
      await semaphore.acquire();
      try {
        return await checkForUpdate(file, mcVersion, apiLoader);
      } finally {
        semaphore.release();
      }
    }),
  );
  spinner.stop();

  const updates = processResults(results);
  const available = updates.filter((u) => u.status === 'update');
  const uptoDate = updates.filter((u) => u.status === 'up-to-date');
  const noMatch = updates.filter((u) => u.status === 'no-match');
  const errored = updates.filter((u) => u.status === 'error');

  console.log('');
  if (available.length > 0) printWarning(`${available.length} update(s) available`);
  if (uptoDate.length > 0) printSuccess(`${uptoDate.length} up-to-date`);
  if (noMatch.length > 0) printWarning(`${noMatch.length} no matching version found`);
  if (errored.length > 0) printError(`${errored.length} check(s) failed`);

  if (available.length > 0) console.log(renderDiffTable(available));
  if (available.length === 0 && uptoDate.length === 0 && noMatch.length > 0) {
    printError('\nAll mods query failed — the loader filter may be wrong. Check Minecraft version and loader.');
    return;
  }
  if (available.length === 0) { printSuccess('All mods are up-to-date!'); return; }

  if (!options?.yes) {
    const confirmed = await confirmAction('Apply these updates?');
    if (!confirmed) { printWarning('Cancelled'); return; }
  }

  applyUpdates(available, index.files);
  const savedPath = writeModpack(filePath, { index, overrides });
  printSuccess(`Updated ${available.length} mod(s)`);
  console.log(`  Saved: ${savedPath}`);
}

// ── Interactive: single mod, show all versions, user picks ──────
async function interactiveVersionSelect(
  file: FileEntry,
  mcVersion: string,
  loaderType: string | undefined,
  index: { files: FileEntry[]; dependencies: any; [key: string]: any },
  overrides: Map<string, Buffer>,
  filePath: string,
  options?: { yes?: boolean },
): Promise<void> {
  const parsed = parseDownloadUrl(file.downloads[0]);
  if (!parsed) { printError('Could not parse download URL'); process.exit(1); }

  printHeader(`Version selection: ${file.path}`);
  printInfo('Current version ID', parsed.versionId);

  const spinner = createSpinner('Fetching available versions...');
  const versions = await getProjectVersions(parsed.projectId, mcVersion, loaderType);
  spinner.stop();

  if (versions.length === 0) {
    printError(`No versions found for MC ${mcVersion}${loaderType ? ' + ' + loaderType : ''}`);
    process.exit(1);
  }

  // Sort: release → beta → alpha, then newest first within each
  const sorted = sortVersions(versions);

  // Show version list
  console.log(chalk.cyan(`\nAvailable versions for MC ${mcVersion}:\n`));
  for (let i = 0; i < sorted.length; i++) {
    const v = sorted[i];
    const marker = v.id === parsed.versionId ? chalk.green(' [current]') : '';
    const typeTag = v.version_type === 'release'
      ? chalk.green(v.version_type)
      : v.version_type === 'beta'
        ? chalk.yellow(v.version_type)
        : chalk.red(v.version_type);
    console.log(`  ${chalk.cyan(`[${i + 1}]`)} ${chalk.white(v.version_number)} ${chalk.gray(`(${v.id})`)} ${typeTag}${marker}`);
  }
  console.log(`  ${chalk.gray('[c] Cancel')}\n`);

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  rl.question(chalk.yellow('Select version (or "c" to cancel): '), (answer) => {
    rl.close();
    if (answer.toLowerCase() === 'c') { printWarning('Cancelled'); return; }
    const idx = parseInt(answer, 10) - 1;
    if (isNaN(idx) || idx < 0 || idx >= sorted.length) {
      printError(`Invalid selection: ${answer}`);
      return;
    }

    const chosen = sorted[idx];
    if (chosen.id === parsed.versionId) {
      printSuccess(`Already on version ${chosen.version_number} (${chosen.id})`);
      return;
    }

    replaceFileEntry(file, chosen, index.files);
    const savedPath = writeModpack(filePath, { index, overrides });
    printSuccess(`Updated to ${chosen.version_number} (${chosen.id})`);
    console.log(`  Saved: ${savedPath}`);
  });
}

// ── Pin to a specific version ID ─────────────────────────────────
async function pinVersion(
  file: FileEntry,
  mcVersion: string,
  loaderType: string | undefined,
  targetVersionId: string,
  index: { files: FileEntry[]; dependencies: any; [key: string]: any },
  overrides: Map<string, Buffer>,
  filePath: string,
  options?: { yes?: boolean },
): Promise<void> {
  const parsed = parseDownloadUrl(file.downloads[0]);
  if (!parsed) { printError('Could not parse download URL'); process.exit(1); }

  const spinner = createSpinner(`Looking up version ${targetVersionId}...`);
  const versions = await getProjectVersions(parsed.projectId, mcVersion, loaderType);
  spinner.stop();

  // Search for version ID or version number match
  const target = versions.find(
    (v) => v.id === targetVersionId || v.version_number === targetVersionId,
  );

  if (!target) {
    // Try without loader filter
    const spinner2 = createSpinner('Not found with loader filter, trying wider search...');
    const allVersions = await getProjectVersions(parsed.projectId, mcVersion);
    spinner2.stop();

    const fallback = allVersions.find(
      (v) => v.id === targetVersionId || v.version_number === targetVersionId,
    );

    if (!fallback) {
      printError(`Version "${targetVersionId}" not found for MC ${mcVersion}`);
      console.log(chalk.gray('\nAvailable version IDs:'));
      for (const v of sortVersions(allVersions).slice(0, 10)) {
        console.log(chalk.gray(`  ${v.id} — ${v.version_number} (${v.version_type})`));
      }
      process.exit(1);
    }

    printWarning(`Version ${fallback.version_number} may not be compatible with ${loaderType}`);
    replaceFileEntry(file, fallback, index.files);
    const savedPath = writeModpack(filePath, { index, overrides });
    printSuccess(`Set to ${fallback.version_number} (${fallback.id})`);
    console.log(`  Saved: ${savedPath}`);
    return;
  }

  if (target.id === parsed.versionId) {
    printSuccess(`Already on version ${target.version_number} (${target.id})`);
    return;
  }

  replaceFileEntry(file, target, index.files);
  const savedPath = writeModpack(filePath, { index, overrides });
  printSuccess(`Set to ${target.version_number} (${target.id})`);
  console.log(`  Saved: ${savedPath}`);
}

// ── Helpers ──────────────────────────────────────────────────────

function replaceFileEntry(oldFile: FileEntry, version: ModrinthVersion, files: FileEntry[]): void {
  const primary = version.files[0];
  const idx = files.indexOf(oldFile);
  const newEntry: FileEntry = {
    path: 'mods/' + primary.filename,
    hashes: primary.hashes,
    env: oldFile.env,
    downloads: [primary.url],
    fileSize: primary.size,
  };
  if (idx >= 0) files[idx] = newEntry;
}

function applyUpdates(updates: FileUpdateResult[], files: FileEntry[]): void {
  for (const u of updates) {
    if (!u.newVersion) continue;
    replaceFileEntry(u.file, u.newVersion, files);
  }
}

function sortVersions(versions: ModrinthVersion[]): ModrinthVersion[] {
  const PRIO: Record<string, number> = { release: 0, beta: 1, alpha: 2 };
  return [...versions].sort((a, b) => {
    const pa = PRIO[a.version_type] ?? 3;
    const pb = PRIO[b.version_type] ?? 3;
    if (pa !== pb) return pa - pb;
    return new Date(b.date_published).getTime() - new Date(a.date_published).getTime();
  });
}

function processResults(results: PromiseSettledResult<FileUpdateResult>[]): FileUpdateResult[] {
  return results.map((r) => {
    if (r.status === 'fulfilled') return r.value;
    return {
      file: { path: 'unknown', hashes: { sha1: '', sha512: '' }, env: { client: 'required', server: 'required' }, downloads: [], fileSize: 0 },
      status: 'error' as const,
      error: r.reason instanceof Error ? r.reason.message : String(r.reason),
    };
  });
}

async function checkForUpdate(
  file: FileEntry,
  mcVersion: string,
  loaderType?: string,
): Promise<FileUpdateResult> {
  if (file.downloads.length === 0) return { file, status: 'error', error: 'No download URLs' };
  const parsed = parseDownloadUrl(file.downloads[0]);
  if (!parsed) return { file, status: 'error', error: 'Could not parse download URL' };

  // Try with loader filter first
  let versions = await getProjectVersions(parsed.projectId, mcVersion, loaderType);

  // Fallback: retry without loader filter
  if (versions.length === 0 && loaderType) {
    versions = await getProjectVersions(parsed.projectId, mcVersion);
  }

  if (versions.length === 0) return { file, status: 'no-match', oldVersionId: parsed.versionId };

  const best = pickBestVersion(versions);
  if (!best) return { file, status: 'no-match', oldVersionId: parsed.versionId };

  if (best.id === parsed.versionId) return { file, status: 'up-to-date', oldVersionId: parsed.versionId };

  return { file, status: 'update', oldVersionId: parsed.versionId, newVersionId: best.id, newVersion: best };
}

function findMatchingFiles(files: FileEntry[], names: string[]): FileEntry[] {
  const nameLower = names.map((n) => n.toLowerCase());
  return files.filter((f) => {
    const pathLower = f.path.toLowerCase();
    const filename = f.path.split('/').pop()?.toLowerCase() ?? '';

    // Match by name first
    if (nameLower.some((n) => pathLower.includes(n))) return true;

    // Also try project ID
    const parsed = f.downloads.length > 0 ? parseDownloadUrl(f.downloads[0]) : null;
    if (parsed && nameLower.includes(parsed.projectId.toLowerCase())) return true;

    return false;
  });
}

function confirmAction(prompt: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(`${prompt} (y/N): `, (answer) => {
      rl.close();
      resolve(answer.toLowerCase() === 'y' || answer.toLowerCase() === 'yes');
    });
  });
}
