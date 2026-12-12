import { createInterface } from 'node:readline';
import { readModpack } from '../reader.js';
import { writeModpack } from '../writer.js';
import { getProject, getProjectVersions, detectLoader, toApiLoader, parseDownloadUrl, pickBestVersion, searchMods } from '../api.js';
import { createSpinner, printError, printSuccess, printWarning } from '../output.js';
import { type FileEntry, type ModrinthVersion } from '../types.js';
import chalk from 'chalk';

/**
 * Add a mod to a modpack by project ID or slug.
 *
 * Flow:
 *   1. Read modpack → extract MC version + loader
 *   2. Resolve project (direct ID/slug, or search fallback)
 *   3. Fetch all compatible versions
 *   4. Interactive: user picks version (or --version pins it, or --yes auto-latest)
 *   5. Deduplicate → write (auto-backup)
 */
export async function addCommand(
  filePath: string,
  projectIdOrSlug: string,
  options?: { yes?: boolean; version?: string },
): Promise<void> {
  const { index, overrides } = readModpack(filePath);
  const loader = detectLoader(index.dependencies);
  const mcVersion = index.dependencies.minecraft;

  console.log(`Target pack: ${index.name} (MC ${mcVersion}${loader ? `, ${loader.type}` : ''})`);

  // ── Step 1: Resolve project ──────────────────────────────────────
  const spinner = createSpinner(`Resolving "${projectIdOrSlug}"...`);
  let projectId: string;
  let projectTitle: string;
  let projectSlug: string;

  try {
    const project = await getProject(projectIdOrSlug);
    projectId = project.id;
    projectTitle = project.title;
    projectSlug = project.slug;
    spinner.succeed(`Found: ${projectTitle} (${projectSlug})`);
  } catch {
    spinner.text = `"${projectIdOrSlug}" not found as ID/slug, searching...`;
    const hits = await searchMods(projectIdOrSlug, [['project_type:mod']]);
    if (hits.length === 0) { spinner.fail(`No mod found for "${projectIdOrSlug}"`); process.exit(1); }
    const hit = hits[0];
    projectId = hit.project_id;
    projectTitle = hit.title;
    projectSlug = hit.slug;
    spinner.succeed(`Found: ${projectTitle} (${projectSlug}) [best match]`);
  }

  // ── Step 2: Check duplicates ─────────────────────────────────────
  const existing = index.files.find((f) => {
    if (f.downloads.length > 0) {
      const parsed = parseDownloadUrl(f.downloads[0]);
      return parsed?.projectId === projectId;
    }
    return false;
  });
  if (existing) {
    printWarning(`"${projectTitle}" is already in the pack (${existing.path})`);
    if (!options?.yes) { printWarning('Use --yes to force re-add'); return; }
  }

  // ── Step 3: Fetch versions ───────────────────────────────────────
  const apiLoader = toApiLoader(loader?.type);
  const spinner2 = createSpinner(`Fetching versions for MC ${mcVersion}/${apiLoader ?? 'any'}...`);
  let versions = await getProjectVersions(projectId, mcVersion, apiLoader);
  spinner2.stop();

  if (versions.length === 0 && loader) {
    const s = createSpinner('No loader-specific version, retrying without loader filter...');
    versions = await getProjectVersions(projectId, mcVersion);
    s.stop();
    if (versions.length > 0) {
      printWarning('Versions may not be fully compatible with ' + loader!.type);
    }
  }

  if (versions.length === 0) {
    printError(`"${projectTitle}" has no versions for Minecraft ${mcVersion}`);
    process.exit(1);
  }

  // ── Step 4: Choose version ───────────────────────────────────────
  let chosenVersion: ModrinthVersion;

  if (options?.version) {
    // ── Pinned by --version flag ──
    const target = versions.find(
      (v) => v.id === options.version || v.version_number === options.version,
    );
    if (!target) {
      printError(`Version "${options.version}" not found for MC ${mcVersion}`);
      console.log('Available:');
      for (const v of versions.slice(0, 10)) console.log(`  ${v.id} — ${v.version_number} (${v.version_type})`);
      process.exit(1);
    }
    chosenVersion = target;
  } else if (options?.yes) {
    // ── Auto latest (--yes skips interactive) ──
    const best = pickBestVersion(versions);
    if (!best) { printError('No downloadable versions'); process.exit(1); }
    chosenVersion = best;
  } else {
    // ── Interactive selection ──
    const sorted = sortVersions(versions);
    console.log(chalk.cyan(`\nAvailable versions for MC ${mcVersion}:\n`));
    for (let i = 0; i < sorted.length; i++) {
      const v = sorted[i];
      const typeTag = v.version_type === 'release' ? chalk.green('release')
        : v.version_type === 'beta' ? chalk.yellow('beta') : chalk.red('alpha');
      const size = v.files[0]
        ? chalk.gray(` — ${(v.files[0].size / 1024 / 1024).toFixed(1)} MB`)
        : '';
      console.log(`  ${chalk.cyan(`[${i + 1}]`)} ${chalk.white(v.version_number)} ${chalk.gray(v.id)} ${typeTag}${size}`);
    }
    console.log(`  ${chalk.gray('[c] Cancel')}\n`);

    const idx = await promptNumber(sorted.length);
    if (idx === null) { printWarning('Cancelled'); return; }
    chosenVersion = sorted[idx];
  }

  // ── Step 5: Build & write ────────────────────────────────────────
  const primaryFile = chosenVersion.files[0];
  const newPath = 'mods/' + primaryFile.filename;

  if (existing && options?.yes) {
    const idx = index.files.indexOf(existing);
    if (idx >= 0) index.files.splice(idx, 1);
  }
  const pathConflict = index.files.find((f) => f.path.toLowerCase() === newPath.toLowerCase());
  if (pathConflict) {
    printWarning(`Path conflict: "${newPath}" already exists`);
    if (!options?.yes) { printWarning('Skipping (use --yes to force overwrite)'); return; }
    const idx = index.files.indexOf(pathConflict);
    if (idx >= 0) index.files.splice(idx, 1);
  }

  index.files.push({
    path: newPath,
    hashes: primaryFile.hashes,
    env: { client: 'required', server: 'required' },
    downloads: [primaryFile.url],
    fileSize: primaryFile.size,
  });

  const savedPath = writeModpack(filePath, { index, overrides });
  const sizeMB = (primaryFile.size / 1024 / 1024).toFixed(1);
  printSuccess(`Added ${projectTitle} v${chosenVersion.version_number} (${projectId}) — ${sizeMB} MB`);
  console.log(`  Saved: ${savedPath}`);
}

// ── Helpers ────────────────────────────────────────────────────────

const VERSION_PRIO: Record<string, number> = { release: 0, beta: 1, alpha: 2 };

function sortVersions(versions: ModrinthVersion[]): ModrinthVersion[] {
  return [...versions]
    .filter((v) => v.files.length > 0)
    .sort((a, b) => {
      const pa = VERSION_PRIO[a.version_type] ?? 3;
      const pb = VERSION_PRIO[b.version_type] ?? 3;
      if (pa !== pb) return pa - pb;
      return new Date(b.date_published).getTime() - new Date(a.date_published).getTime();
    });
}

function promptNumber(max: number): Promise<number | null> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(chalk.yellow('Select version (or "c" to cancel): '), (answer) => {
      rl.close();
      if (answer.toLowerCase() === 'c') { resolve(null); return; }
      const i = parseInt(answer, 10) - 1;
      if (isNaN(i) || i < 0 || i >= max) { printError(`Invalid: ${answer}`); resolve(null); return; }
      resolve(i);
    });
  });
}
