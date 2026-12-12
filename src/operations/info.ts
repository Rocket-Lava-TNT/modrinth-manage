import { readModpack } from '../reader.js';
import { detectLoader, parseDownloadUrl } from '../api.js';
import { detectFileType, formatSize, printHeader, printInfo, printWarning } from '../output.js';
import chalk from 'chalk';

export async function infoCommand(filePath: string): Promise<void> {
  const { index, overrides } = readModpack(filePath);
  const loader = detectLoader(index.dependencies);

  printHeader(index.name);

  printInfo('Version', index.versionId);
  if (index.summary) {
    printInfo('Summary', index.summary);
  }

  console.log('');

  printInfo('Minecraft', index.dependencies.minecraft);
  if (loader) {
    printInfo('Loader', `${loader.type} ${loader.version}`);
  }

  console.log('');

  // File breakdown
  const breakdown: Record<string, { count: number; size: number }> = {};
  for (const file of index.files) {
    const type = detectFileType(file.path);
    if (!breakdown[type]) breakdown[type] = { count: 0, size: 0 };
    breakdown[type].count++;
    breakdown[type].size += file.fileSize;
  }

  printInfo('Total files', String(index.files.length));
  for (const [type, stats] of Object.entries(breakdown)) {
    printInfo(`  ${type}s`, `${stats.count} (${formatSize(stats.size)})`);
  }

  if (overrides.size > 0) {
    printInfo('Overrides', `${overrides.size} file(s)`);
  }

  // Show mod list with project IDs (compact)
  const mods = index.files.filter((f) => f.path.toLowerCase().startsWith('mods/'));
  if (mods.length > 0) {
    console.log('');
    console.log(chalk.cyan('── Mods ──'));
    console.log(chalk.gray('  (use these project IDs with add/remove/update)\n'));

    for (const mod of mods) {
      const filename = mod.path.split('/').pop() ?? mod.path;
      const parsed = mod.downloads.length > 0 ? parseDownloadUrl(mod.downloads[0]) : null;
      const pid = parsed ? chalk.yellow(parsed.projectId) : chalk.gray('(no id)');
      const ver = parsed ? chalk.gray(' @ v' + extractVer(filename)) : '';
      const env = mod.env.client === 'optional'
        ? chalk.gray(' [optional]')
        : mod.env.server === 'unsupported'
          ? chalk.gray(' [client-only]')
          : '';

      console.log(`  ${chalk.white(filename)}${ver}${env}`);
      console.log(`    ${pid}`);
    }
  }

  // Show other files (resourcepacks, shaderpacks)
  const others = index.files.filter((f) => !f.path.toLowerCase().startsWith('mods/'));
  if (others.length > 0) {
    console.log(`\n${chalk.cyan('── Other ──')} (${others.length} resourcepacks/shaderpacks)`);
  }

  console.log('');
}

function extractVer(filename: string): string {
  const name = filename.replace(/\.(jar|zip|litemod)$/i, '');
   const patterns = [
    /[vV](\d+\.\d+(?:\.\d+)?(?:[._+-][\w.+-]+)?)/,
    /-(\d+\.\d+(?:\.\d+)?(?:[.+_-][\w.+-]+)?)/,
  ];
  for (const pattern of patterns) {
    const match = name.match(pattern);
    if (match) return match[1];
  }
  return '?';
}
