#!/usr/bin/env node
import { Command } from 'commander';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { infoCommand } from './operations/info.js';
import { listCommand } from './operations/list.js';
import { validateCommand } from './operations/validate.js';
import { addCommand } from './operations/add.js';
import { removeCommand } from './operations/remove.js';
import { updateCommand } from './operations/update.js';
import { upgradeCommand } from './operations/upgrade.js';
import { editCommand } from './operations/edit.js';
import { printError, printWarning, printSuccess, promptSelection } from './output.js';
import { ModrinthReadError } from './reader.js';
import { ModrinthWriteError } from './writer.js';
import { ApiError, ApiRateLimitError, ApiNotFoundError } from './api.js';

// ── Read version from package.json ───────────────────────────────
let version = '1.0.0';
try {
  const __dirname = fileURLToPath(new URL('.', import.meta.url));
  const pkg = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf-8'));
  version = pkg.version ?? '1.0.0';
} catch { /* fallback */ }

// ── Auto-detect .mrpack in current directory ─────────────────────
function resolveModpackPath(fileArg?: string): string {
  if (fileArg) return fileArg;

  const cwd = process.cwd();
  let files: string[];
  try {
    files = readdirSync(cwd).filter((f) => f.endsWith('.mrpack'));
  } catch {
    printError(`Cannot read directory: ${cwd}`);
    process.exit(1);
  }

  if (files.length === 0) {
    printError('No .mrpack file specified, and none found in current directory.');
    console.log('\nUsage: modrinth-manage <command> <file.mrpack>');
    console.log('Or cd to a directory containing a .mrpack file.');
    process.exit(1);
  }

  // Group by base name (strip -v<N>), pick highest version per base
  const grouped = groupByBase(files);
  const primaries = [...grouped.values()];

  if (primaries.length === 1) {
    console.log(`(auto-detected: ${primaries[0]})\n`);
    return join(cwd, primaries[0]);
  }

  // Multiple .mrpack files — prompt
  console.log('Multiple .mrpack files found:\n');
  primaries.forEach((f, i) => console.log(`  ${i + 1}. ${f}`));
  console.log('');

  // Simple readline prompt (can't use async promptSelection before commander parses)
  const { createInterface } = require('node:readline');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise<string>((resolve) => {
    rl.question('Select a file (number): ', (answer: string) => {
      rl.close();
      const idx = parseInt(answer, 10) - 1;
      if (isNaN(idx) || idx < 0 || idx >= primaries.length) {
        printError('Invalid selection');
        process.exit(1);
      }
      resolve(join(cwd, primaries[idx]));
    });
  }) as any; // Commander handles async return
}

// Group .mrpack files by base name, return highest version for each base
function groupByBase(files: string[]): Map<string, string> {
  const grouped = new Map<string, string>();
  for (const file of files) {
    const base = file.replace(/-v\d+\.mrpack$/i, '.mrpack');
    const existing = grouped.get(base);
    if (!existing) {
      grouped.set(base, file);
    } else {
      // Keep the one with the higher version number
      const verA = extractVersionNum(file);
      const verB = extractVersionNum(existing);
      if (verA > verB) grouped.set(base, file);
    }
  }
  return grouped;
}

function extractVersionNum(filename: string): number {
  const match = filename.match(/-v(\d+)\.mrpack$/i);
  return match ? parseInt(match[1], 10) : 0;
}

// ── Error-handling wrapper ────────────────────────────────────────
function wrapAction(
  fn: (...args: any[]) => Promise<void>,
): (...args: any[]) => Promise<void> {
  return async (...args: any[]) => {
    try {
      const realArgs = args.slice(0, -1); // strip Commander Command object
      await fn(...realArgs);
    } catch (error) {
      if (error instanceof ModrinthReadError) {
        printError(`Read error: ${error.message}`);
      } else if (error instanceof ModrinthWriteError) {
        printError(`Write error: ${error.message}`);
      } else if (error instanceof ApiRateLimitError) {
        printError(`API rate limit: ${error.message}`);
      } else if (error instanceof ApiNotFoundError) {
        printError(`Not found on Modrinth: ${error.message}`);
      } else if (error instanceof ApiError) {
        printError(`API error: ${error.message}`);
      } else if (error instanceof Error) {
        printError(error.message);
        if (process.env.DEBUG) console.error(error.stack);
      } else {
        printError(String(error));
      }
      process.exit(1);
    }
  };
}

// ── CLI ───────────────────────────────────────────────────────────
const program = new Command();

program
  .name('modrinth-manage')
  .description('Manage Modrinth .mrpack modpacks via the Modrinth public API')
  .version(version);

// info
program
  .command('info')
  .description('Show modpack overview')
  .argument('[file]', 'Path to .mrpack file (auto-detected if omitted)')
  .action(wrapAction(async (file?: string) => {
    await infoCommand(await resolveModpackPath(file));
  }));

// list
program
  .command('list')
  .description('List all mods in the modpack')
  .argument('[file]', 'Path to .mrpack file (auto-detected if omitted)')
  .option('-s, --simple', 'Simple output without API lookups')
  .option('--json', 'Output as JSON array')
  .action(wrapAction(async (file: string | undefined, options: any) => {
    await listCommand(await resolveModpackPath(file), {
      simple: options.simple,
      json: options.json,
    });
  }));

// validate
program
  .command('validate')
  .description('Validate modrinth.index.json')
  .argument('[file]', 'Path to .mrpack file (auto-detected if omitted)')
  .action(wrapAction(async (file?: string) => {
    await validateCommand(await resolveModpackPath(file));
  }));

// add
program
  .command('add')
  .description('Add a mod by project ID or slug')
  .argument('<id-or-slug>', 'Modrinth project ID (e.g. P7dR8mSH) or slug (e.g. sodium)')
  .argument('[file]', 'Path to .mrpack file (auto-detected if omitted)')
  .option('-y, --yes', 'Skip prompts (auto-select latest)')
  .option('--version <id>', 'Install a specific version ID')
  .action(wrapAction(async (idOrSlug: string, file: string | undefined, options: any) => {
    await addCommand(await resolveModpackPath(file), idOrSlug, {
      yes: options.yes,
      version: options.version,
    });
  }));

// remove
program
  .command('remove')
  .description('Remove a mod by project ID, slug, or filename')
  .argument('<id-or-name>', 'Project ID (e.g. P7dR8mSH), slug, or filename')
  .argument('[file]', 'Path to .mrpack file (auto-detected if omitted)')
  .option('-y, --yes', 'Skip confirmation')
  .action(wrapAction(async (name: string, file: string | undefined, options: any) => {
    await removeCommand(await resolveModpackPath(file), name, { yes: options.yes });
  }));

// update
program
  .command('update')
  .description('Update mods. Single mod: interactive version picker. Batch: check latest.')
  .argument('[file]', 'Path to .mrpack file (auto-detected if omitted)')
  .argument('[names...]', 'Mod names/IDs (single = interactive; batch = auto latest)')
  .option('-y, --yes', 'Skip confirmation')
  .option('--version <version-id>', 'Pin to a specific version ID (single mod only)')
  .action(wrapAction(async (file: string | undefined, names: string[], options: any) => {
    await updateCommand(await resolveModpackPath(file), names.length > 0 ? names : undefined, {
      yes: options.yes,
      version: options.version,
    });
  }));

// mc (change Minecraft version)
program
  .command('mc')
  .description('Change Minecraft version (upgrade or downgrade)')
  .argument('<mc-ver>', 'Target Minecraft version (e.g. 1.21.5)')
  .argument('[file]', 'Path to .mrpack file (auto-detected if omitted)')
  .option('-y, --yes', 'Skip confirmation')
  .option('--keep-incompatible', 'Keep mods without a compatible version')
  .action(wrapAction(async (mcVer: string, file: string | undefined, options: any) => {
    await upgradeCommand(await resolveModpackPath(file), mcVer, {
      yes: options.yes,
      keepIncompatible: options.keepIncompatible,
    });
  }));

// edit
program
  .command('edit')
  .description('Edit modpack metadata (name, versionId, summary, dependencies)')
  .argument('[file]', 'Path to .mrpack file (auto-detected if omitted)')
  .option('--name <name>', 'New modpack name')
  .option('--version-id <id>', 'New version ID')
  .option('--summary <text>', 'New summary (use "" to clear)')
  .option('--dep <key=value>', 'Set dependency version (repeatable)', (v: string, prev: string[]) => prev ? [...prev, v] : [v])
  .action(wrapAction(async (file: string | undefined, options: any) => {
    await editCommand(await resolveModpackPath(file), {
      name: options.name,
      versionId: options.versionId,
      summary: options.summary !== undefined ? options.summary : undefined,
      dep: options.dep,
    });
  }));

program.parse(process.argv);
