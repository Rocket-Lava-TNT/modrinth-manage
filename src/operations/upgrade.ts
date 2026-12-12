import { readModpack } from '../reader.js';
import { writeModpack } from '../writer.js';
import { getProjectVersions, parseDownloadUrl, detectLoader, toApiLoader, pickBestVersion } from '../api.js';
import { createInterface } from 'node:readline';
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
import { type FileEntry, type FileUpdateResult } from '../types.js';

export async function upgradeCommand(
  filePath: string,
  newMcVersion: string,
  options?: { yes?: boolean; keepIncompatible?: boolean },
): Promise<void> {
  const { index, overrides } = readModpack(filePath);
  const loader = detectLoader(index.dependencies);
  const currentMcVersion = index.dependencies.minecraft;

  if (currentMcVersion === newMcVersion) {
    printWarning(`Already on Minecraft ${currentMcVersion}`);
    return;
  }

  printHeader(`Change MC version: ${currentMcVersion} → ${newMcVersion}`);
  if (loader) printInfo('Loader', `${loader.type} ${loader.version}`);
  console.log('');

  // Check all files with download URLs
  const targets = index.files.filter((f) => f.downloads.length > 0);
  const spinner = createSpinner(`Checking ${targets.length} mod(s) for MC ${newMcVersion} compatibility...`);

  const semaphore = new Semaphore(5);
  const results = await Promise.allSettled(
    targets.map(async (file) => {
      await semaphore.acquire();
      try {
        return await checkCompatibility(file, newMcVersion, toApiLoader(loader?.type));
      } finally {
        semaphore.release();
      }
    }),
  );
  spinner.stop();

  // Process results
  const allResults: FileUpdateResult[] = [];
  for (const result of results) {
    if (result.status === 'fulfilled') {
      allResults.push(result.value);
    } else {
      allResults.push({
        file: { path: 'unknown', hashes: { sha1: '', sha512: '' }, env: { client: 'required', server: 'required' }, downloads: [], fileSize: 0 },
        status: 'error',
        error: result.reason instanceof Error ? result.reason.message : String(result.reason),
      });
    }
  }

  const compatible = allResults.filter((r) => r.status === 'update');
  const uptoDate = allResults.filter((r) => r.status === 'up-to-date');
  const noMatch = allResults.filter((r) => r.status === 'no-match');
  const errored = allResults.filter((r) => r.status === 'error');

  // Summary
  console.log('');
  printSuccess(`${compatible.length + uptoDate.length} compatible with MC ${newMcVersion}`);
  if (compatible.length > 0) printWarning(`${compatible.length} will be updated`);
  if (noMatch.length > 0) {
    printError(`${noMatch.length} NOT compatible with MC ${newMcVersion}`);
    if (!options?.keepIncompatible) {
      printError('These will be REMOVED from the pack (use --keep-incompatible to keep)');
    }
  }
  if (errored.length > 0) printError(`${errored.length} check(s) failed`);

  // Show details
  if (compatible.length > 0) {
    console.log('\nCompatible (will be updated):');
    console.log(renderDiffTable(compatible));
  }

  if (noMatch.length > 0) {
    console.log('\nNot available for MC ' + newMcVersion + ':');
    for (const r of noMatch) {
      const name = r.file.path.split('/').pop() ?? r.file.path;
      console.log(`  - ${name}`);
    }
  }

  // Confirm
  if (!options?.yes) {
    const confirmed = await confirmAction(`Proceed with upgrade to MC ${newMcVersion}?`);
    if (!confirmed) {
      printWarning('Cancelled');
      return;
    }
  }

  // Apply changes
  let changed = 0;

  // 1. Update compatible mods (version mismatch → new version for new MC)
  for (const result of compatible) {
    if (!result.newVersion) continue;
    const v = result.newVersion;
    const primary = v.files[0];
    const oldFile = result.file;
    const idx = index.files.indexOf(oldFile);

    const newFile: FileEntry = {
      path: 'mods/' + primary.filename,
      hashes: primary.hashes,
      env: oldFile.env,
      downloads: [primary.url],
      fileSize: primary.size,
    };

    if (idx >= 0) {
      index.files[idx] = newFile;
      changed++;
    }
  }

  // 2. uptoDate files: same version ID works for new MC — leave as-is

  // 3. Remove no-match (mods without a version for the new MC)
  if (!options?.keepIncompatible) {
    for (const result of noMatch) {
      const idx = index.files.indexOf(result.file);
      if (idx >= 0) {
        index.files.splice(idx, 1);
      }
    }
  }

  // 4. Update Minecraft version
  index.dependencies.minecraft = newMcVersion;

  // 5. Write
  const savedPath = writeModpack(filePath, { index, overrides });

  console.log('');
  printSuccess(`Changed to Minecraft ${newMcVersion}`);
  printInfo('Updated', `${changed} mod(s)`);
  console.log(`  Saved: ${savedPath}`);
  if (uptoDate.length > 0) {
    printInfo('Unchanged', `${uptoDate.length} already support new MC`);
  }
  if (!options?.keepIncompatible) {
    printInfo('Removed', `${noMatch.length} mod(s) not available for MC ${newMcVersion}`);
  }
}

async function checkCompatibility(
  file: FileEntry,
  targetMcVersion: string,
  loaderType?: string,
): Promise<FileUpdateResult> {
  if (file.downloads.length === 0) {
    return { file, status: 'error', error: 'No download URLs' };
  }

  const parsed = parseDownloadUrl(file.downloads[0]);
  if (!parsed) {
    return { file, status: 'error', error: 'Could not parse download URL' };
  }

  let versions = await getProjectVersions(parsed.projectId, targetMcVersion, loaderType);

  // Fallback: retry without loader filter
  if (versions.length === 0 && loaderType) {
    versions = await getProjectVersions(parsed.projectId, targetMcVersion);
  }

  if (versions.length === 0) {
    return { file, status: 'no-match', oldVersionId: parsed.versionId };
  }

  const best = pickBestVersion(versions);
  if (!best) {
    return { file, status: 'no-match', oldVersionId: parsed.versionId };
  }

  return {
    file,
    status: best.id === parsed.versionId ? 'up-to-date' : 'update',
    oldVersionId: parsed.versionId,
    newVersionId: best.id,
    newVersion: best,
  };
}

function confirmAction(prompt: string): Promise<boolean> {
  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  return new Promise((resolve) => {
    rl.question(`${prompt} (y/N): `, (answer: string) => {
      rl.close();
      resolve(answer.toLowerCase() === 'y' || answer.toLowerCase() === 'yes');
    });
  });
}
