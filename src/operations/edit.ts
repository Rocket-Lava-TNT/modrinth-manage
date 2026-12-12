import { createInterface } from 'node:readline';
import { readModpack } from '../reader.js';
import { writeModpack } from '../writer.js';
import { printHeader, printInfo, printSuccess, printWarning } from '../output.js';

export async function editCommand(
  filePath: string,
  options?: { name?: string; versionId?: string; summary?: string; dep?: string[] },
): Promise<void> {
  const { index, overrides } = readModpack(filePath);

  const hasFlags = options?.name || options?.versionId || options?.summary || (options?.dep && options.dep.length > 0);

  if (!hasFlags) {
    // ── Interactive mode ──
    printHeader(`Editing: ${index.name}`);
    console.log('  (leave blank to keep current value, type "c" to cancel)\n');

    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const question = (prompt: string): Promise<string> =>
      new Promise((resolve) => rl.question(prompt, resolve));

    const newName = await question(`  Name [${index.name}]: `);
    if (newName.toLowerCase() === 'c') { rl.close(); printWarning('Cancelled'); return; }

    const newVersionId = await question(`  Version ID [${index.versionId}]: `);
    if (newVersionId.toLowerCase() === 'c') { rl.close(); printWarning('Cancelled'); return; }

    const currentSummary = index.summary ?? '(none)';
    const newSummary = await question(`  Summary [${currentSummary}]: `);
    if (newSummary.toLowerCase() === 'c') { rl.close(); printWarning('Cancelled'); return; }

    rl.close();

    const changed = applyChanges(index, {
      name: newName.trim() || undefined,
      versionId: newVersionId.trim() || undefined,
      summary: newSummary.trim() || undefined,
    });

    if (!changed) { printWarning('No changes made'); return; }
  } else {
    // ── Flag mode ──
    applyChanges(index, options);
  }

  const savedPath = writeModpack(filePath, { index, overrides });
  printSuccess(`Saved: ${savedPath}`);
}

function applyChanges(
  index: { name: string; versionId: string; summary?: string; dependencies: Record<string, string> },
  changes: { name?: string; versionId?: string; summary?: string; dep?: string[] },
): boolean {
  let changed = false;

  if (changes.name && changes.name !== index.name) {
    console.log(`  Name: "${index.name}" → "${changes.name}"`);
    index.name = changes.name;
    changed = true;
  }
  if (changes.versionId && changes.versionId !== index.versionId) {
    console.log(`  Version ID: "${index.versionId}" → "${changes.versionId}"`);
    index.versionId = changes.versionId;
    changed = true;
  }
  if (changes.summary !== undefined && changes.summary !== index.summary) {
    const old = index.summary ?? '(none)';
    const neu = changes.summary || '(removed)';
    console.log(`  Summary: "${old}" → "${neu}"`);
    index.summary = changes.summary || undefined;
    changed = true;
  }

  // --dep key=value
  if (changes.dep) {
    for (const entry of changes.dep) {
      const eq = entry.indexOf('=');
      if (eq < 1) {
        console.log(`  Skip invalid dep: "${entry}" (expected key=value)`);
        continue;
      }
      const key = entry.substring(0, eq).trim();
      const val = entry.substring(eq + 1).trim();
      const current = index.dependencies[key];
      if (current !== val) {
        console.log(`  dependencies.${key}: "${current ?? '(not set)'}" → "${val}"`);
        index.dependencies[key] = val;
        changed = true;
      }
    }
  }

  return changed;
}
