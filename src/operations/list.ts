import { readModpack } from '../reader.js';
import { getBulkProjects, parseDownloadUrl } from '../api.js';
import { printHeader, printWarning, formatSize, detectFileType } from '../output.js';
import chalk from 'chalk';
import Table from 'cli-table3';
import { type FileEntry } from '../types.js';

export async function listCommand(
  filePath: string,
  options?: { simple?: boolean; json?: boolean },
): Promise<void> {
  const { index } = readModpack(filePath);

  // Sort: mods first, then resourcepacks, then shaderpacks
  const typeOrder: Record<string, number> = { mods: 0, resourcepacks: 1, shaderpacks: 2 };
  const sorted = [...index.files].sort((a, b) => {
    const aOrder = typeOrder[a.path.split('/')[0].toLowerCase()] ?? 3;
    const bOrder = typeOrder[b.path.split('/')[0].toLowerCase()] ?? 3;
    if (aOrder !== bOrder) return aOrder - bOrder;
    return a.path.localeCompare(b.path);
  });

  // Extract project IDs
  const fileIdMap = new Map<FileEntry, string>();
  const versionIdMap = new Map<FileEntry, string>();
  const projectIds = new Set<string>();
  for (const file of sorted) {
    if (file.downloads.length > 0) {
      const parsed = parseDownloadUrl(file.downloads[0]);
      if (parsed) {
        fileIdMap.set(file, parsed.projectId);
        versionIdMap.set(file, parsed.versionId);
        projectIds.add(parsed.projectId);
      }
    }
  }

  // ── JSON output mode ──────────────────────────────────────────
  if (options?.json) {
    const output = sorted.map((file) => {
      const filename = file.path.split('/').pop() ?? file.path;
      return {
        path: file.path,
        filename,
        projectId: fileIdMap.get(file) ?? null,
        versionId: versionIdMap.get(file) ?? null,
        type: detectFileType(file.path),
        fileSize: file.fileSize,
        sha1: file.hashes.sha1,
        sha512: file.hashes.sha512,
        env: file.env,
      };
    });
    console.log(JSON.stringify(output, null, 2));
    return;
  }

  // ── Table output mode ─────────────────────────────────────────
  printHeader(`${index.name} — ${index.files.length} files`);

  // Fetch project titles (skip in --simple mode)
  let titleMap = new Map<string, string>();
  if (!options?.simple && projectIds.size > 0) {
    try {
      const projects = await getBulkProjects([...projectIds]);
      for (const p of projects) titleMap.set(p.id, p.title);
    } catch { /* API unavailable */ }
  }

  // Duplicate detection
  const seenIds = new Set<string>();
  const duplicates = new Set<string>();
  for (const file of sorted) {
    const pid = fileIdMap.get(file);
    if (pid) {
      if (seenIds.has(pid)) duplicates.add(pid);
      seenIds.add(pid);
    }
  }
  if (duplicates.size > 0) printWarning(`Duplicate project IDs: ${[...duplicates].join(', ')}`);

  // Build table
  const table = new Table({
    head: [
      chalk.cyan.bold('#'),
      chalk.cyan.bold('Name'),
      chalk.cyan.bold('Project ID'),
      chalk.cyan.bold('Type'),
      chalk.cyan.bold('Version'),
      chalk.cyan.bold('Size'),
    ],
    colWidths: [5, 34, 10, 9, 14, 9],
    wordWrap: true,
  });

  for (let i = 0; i < sorted.length; i++) {
    const file = sorted[i];
    const filename = file.path.split('/').pop() ?? file.path;
    const type = detectFileType(file.path);
    const version = extractVer(filename);
    const pid = fileIdMap.get(file) ?? '-';
    const title = pid ? titleMap.get(pid) : null;
    const displayName = title
      ? (title.length > 32 ? title.substring(0, 31) + '…' : title)
      : (filename.length > 32 ? filename.substring(0, 31) + '…' : filename);

    table.push([
      String(i + 1),
      displayName,
      pid.length > 8 ? pid.substring(0, 7) + '…' : pid,
      type,
      version.length > 12 ? version.substring(0, 11) + '…' : version,
      formatSize(file.fileSize),
    ]);
  }

  console.log(table.toString());
  if (!options?.simple && titleMap.size === 0) {
    console.log(chalk.gray('\n(Tip: titles unavailable — API may be unreachable)'));
  }
}

function extractVer(filename: string): string {
  const name = filename.replace(/\.(jar|zip|litemod)$/i, '');
  for (const pattern of [
    /[vV](\d+\.\d+(?:\.\d+)?(?:[._+-][\w.+-]+)?)/,
    /-(\d+\.\d+(?:\.\d+)?(?:[.+_-][\w.+-]+)?)/,
  ]) {
    const m = name.match(pattern);
    if (m) { const v = m[1]; return v.length > 12 ? v.substring(0, 11) + '…' : v; }
  }
  return '?';
}
