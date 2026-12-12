#!/usr/bin/env node
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');

// Override argv so commander sees the right args
process.argv = [
  process.argv[0],
  join(root, 'src', 'index.ts'),
  ...process.argv.slice(2),
];

// tsx handles TypeScript transpilation transparently (in-process, cross-platform)
await import('tsx');
await import(pathToFileURL(join(root, 'src', 'index.ts')).href);
