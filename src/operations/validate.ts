import { readModpack } from '../reader.js';
import { parseDownloadUrl } from '../api.js';
import { printError, printSuccess, printWarning } from '../output.js';

export async function validateCommand(filePath: string): Promise<void> {
  // readModpack already does Zod validation
  const { index } = readModpack(filePath);

  const issues: { level: 'error' | 'warning'; message: string }[] = [];

  // Check summary
  if (!index.summary) {
    issues.push({ level: 'warning', message: 'Missing "summary" field (recommended but optional)' });
  }

  // Check each file entry
  for (let i = 0; i < index.files.length; i++) {
    const file = index.files[i];
    const prefix = `files[${i}] (${file.path})`;

    // Check download URLs
    if (file.downloads.length === 0) {
      issues.push({ level: 'error', message: `${prefix}: no download URLs` });
    } else if (file.downloads.length > 1) {
      issues.push({ level: 'warning', message: `${prefix}: multiple download URLs (${file.downloads.length})` });
    }

    // Validate CDN URL format
    for (const url of file.downloads) {
      const parsed = parseDownloadUrl(url);
      if (!parsed) {
        issues.push({ level: 'error', message: `${prefix}: invalid download URL format` });
      }
    }

    // Check path conventions
    const lower = file.path.toLowerCase();
    if (!lower.startsWith('mods/') && !lower.startsWith('resourcepacks/') && !lower.startsWith('shaderpacks/')) {
      issues.push({ level: 'warning', message: `${prefix}: unusual path prefix (expected mods/, resourcepacks/, or shaderpacks/)` });
    }
  }

  // Check dependencies
  if (!index.dependencies.minecraft) {
    issues.push({ level: 'error', message: 'Missing "dependencies.minecraft"' });
  }

  const loaderKeys = ['fabric-loader', 'neoforge', 'forge', 'quilt', 'quilt-loader'];
  const hasLoader = loaderKeys.some((k) => k in index.dependencies);
  if (!hasLoader) {
    issues.push({ level: 'warning', message: 'No recognized loader in dependencies' });
  }

  // Report
  const errors = issues.filter((i) => i.level === 'error');
  const warnings = issues.filter((i) => i.level === 'warning');

  if (errors.length === 0 && warnings.length === 0) {
    printSuccess('Modpack is valid!');
  } else {
    if (errors.length > 0) {
      console.log('');
      for (const e of errors) {
        printError(e.message);
      }
    }
    if (warnings.length > 0) {
      console.log('');
      for (const w of warnings) {
        printWarning(w.message);
      }
    }
    console.log('');
    if (errors.length > 0) {
      console.log(`${errors.length} error(s), ${warnings.length} warning(s)`);
      process.exit(1);
    } else {
      printSuccess(`Valid with ${warnings.length} warning(s)`);
    }
  }
}
