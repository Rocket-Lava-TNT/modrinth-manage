import chalk from 'chalk';
import Table from 'cli-table3';
import ora, { type Ora } from 'ora';
import { createInterface } from 'node:readline';
import { type FileEntry, type FileUpdateResult, type ModrinthProject } from './types.js';

// ============================================================
// Color helpers
// ============================================================

export function printHeader(text: string): void {
  console.log(chalk.cyan.bold(`\n${'='.repeat(60)}`));
  console.log(chalk.cyan.bold(`  ${text}`));
  console.log(chalk.cyan.bold(`${'='.repeat(60)}\n`));
}

export function printSuccess(text: string): void {
  console.log(chalk.green(`✓ ${text}`));
}

export function printWarning(text: string): void {
  console.log(chalk.yellow(`⚠ ${text}`));
}

export function printError(text: string): void {
  console.log(chalk.red(`✗ ${text}`));
}

export function printInfo(label: string, value: string): void {
  console.log(`  ${chalk.cyan(label)}: ${chalk.white(value)}`);
}

// ============================================================
// Spinner
// ============================================================

export function createSpinner(text: string): Ora {
  return ora({ text, color: 'cyan' }).start();
}

// ============================================================
// Size formatting
// ============================================================

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

// ============================================================
// File type detection from path
// ============================================================

export function detectFileType(path: string): string {
  const lower = path.toLowerCase();
  if (lower.startsWith('mods/')) return 'Mod';
  if (lower.startsWith('resourcepacks/')) return 'Resource Pack';
  if (lower.startsWith('shaderpacks/')) return 'Shader Pack';
  if (lower.endsWith('.jar')) return 'Mod';
  if (lower.endsWith('.zip')) return 'Resource Pack';
  return 'Other';
}

// ============================================================
// Tables
// ============================================================

export function renderFileTable(
  files: FileEntry[],
  projects?: Map<string, string>,
): string {
  const table = new Table({
    head: [
      chalk.cyan.bold('#'),
      chalk.cyan.bold('Name'),
      chalk.cyan.bold('Type'),
      chalk.cyan.bold('Version'),
      chalk.cyan.bold('Size'),
    ],
    colWidths: [5, 40, 14, 16, 10],
    wordWrap: true,
  });

  files.forEach((file, index) => {
    const filename = file.path.split('/').pop() ?? file.path;
    const type = detectFileType(file.path);
    const version = extractVersion(filename);
    const displayName = projects?.get(filename) ?? filename;

    table.push([
      String(index + 1),
      displayName.length > 38 ? displayName.substring(0, 37) + '…' : displayName,
      type,
      version,
      formatSize(file.fileSize),
    ]);
  });

  return table.toString();
}

export function renderDiffTable(changes: FileUpdateResult[]): string {
  const table = new Table({
    head: [
      chalk.cyan.bold('Mod'),
      chalk.cyan.bold('Status'),
      chalk.cyan.bold('Current'),
      chalk.cyan.bold('New'),
    ],
    colWidths: [32, 14, 14, 14],
    wordWrap: true,
  });

  for (const change of changes) {
    const name = change.file.path.split('/').pop() ?? change.file.path;
    const truncated = name.length > 30 ? name.substring(0, 29) + '…' : name;

    let status: string;
    switch (change.status) {
      case 'update':
        status = chalk.yellow('UPDATE');
        break;
      case 'up-to-date':
        status = chalk.green('OK');
        break;
      case 'no-match':
        status = chalk.red('NO MATCH');
        break;
      case 'error':
        status = chalk.red('ERROR');
        break;
    }

    // Show version numbers (not hex IDs) when available
    const oldVer = extractVersion(truncated);
    const newVer = change.newVersion?.version_number
      ? (change.newVersion.version_number.length > 12
          ? change.newVersion.version_number.substring(0, 11) + '…'
          : change.newVersion.version_number)
      : (change.newVersionId?.substring(0, 7) ?? '-');

    table.push([
      truncated,
      status,
      oldVer,
      newVer,
    ]);
  }

  return table.toString();
}

// ============================================================
// Interactive selection prompt
// ============================================================

export async function promptSelection<T>(
  items: T[],
  formatter: (item: T, index: number) => string,
): Promise<T | null> {
  if (items.length === 0) return null;

  console.log('');
  items.forEach((item, i) => {
    console.log(`  ${chalk.cyan(`[${i + 1}]`)} ${formatter(item, i)}`);
  });
  console.log(`  ${chalk.gray('[c]')} ${chalk.gray('Cancel')}`);
  console.log('');

  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  return new Promise((resolve) => {
    rl.question(chalk.yellow('Select a number: '), (answer) => {
      rl.close();
      if (answer.toLowerCase() === 'c') {
        resolve(null);
        return;
      }
      const index = parseInt(answer, 10) - 1;
      if (isNaN(index) || index < 0 || index >= items.length) {
        console.log(chalk.red(`Invalid selection: ${answer}`));
        resolve(null);
        return;
      }
      resolve(items[index]);
    });
  });
}

// ============================================================
// Helpers
// ============================================================

function extractVersion(filename: string): string {
  // Strip extensions
  const name = filename.replace(/\.(jar|zip|litemod)$/i, '');

  // Patterns in priority order:
  const patterns = [
    // vX.Y.Z (e.g. "AmbientSounds_FABRIC_v6.1.3_mc1.21.4" -> "6.1.3")
    /[vV](\d+\.\d+(?:\.\d+)?(?:[._+-][\w.+-]+)?)/,
    // -X.Y.Z (e.g. "fabric-api-0.119.3+1.21.4" -> "0.119.3+1.21.4")
    /-(\d+\.\d+(?:\.\d+)?(?:[.+_-][\w.+-]+)?)/,
  ];

  for (const pattern of patterns) {
    const match = name.match(pattern);
    if (match) {
      // Take up to 16 chars
      const ver = match[1];
      return ver.length > 16 ? ver.substring(0, 15) + '…' : ver;
    }
  }

  return '?';
}
