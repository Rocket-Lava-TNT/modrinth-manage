import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { type CacheEntry } from './types.js';

const CACHE_DIR = join(homedir(), '.modrinth-manage', 'cache');

function ensureCacheDir(): void {
  if (!existsSync(CACHE_DIR)) {
    mkdirSync(CACHE_DIR, { recursive: true });
  }
}

function cachePath(key: string): string {
  // Sanitize to prevent path traversal and filesystem issues
  const safe = key.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/_{2,}/g, '_');
  return join(CACHE_DIR, `${safe}.json`);
}

export function cacheGet<T>(key: string): T | null {
  const path = cachePath(key);
  if (!existsSync(path)) return null;

  try {
    const raw = readFileSync(path, 'utf-8');
    const entry = JSON.parse(raw) as CacheEntry<T>;

    if (Date.now() - entry.timestamp > entry.ttl) {
      // Expired — clean up
      try { unlinkSync(path); } catch { /* ok */ }
      return null;
    }

    return entry.data;
  } catch {
    // Corrupt cache file — clean up
    try { unlinkSync(path); } catch { /* ok */ }
    return null;
  }
}

export function cacheSet<T>(key: string, data: T, ttl: number): void {
  ensureCacheDir();
  const entry: CacheEntry<T> = {
    data,
    timestamp: Date.now(),
    ttl,
  };
  writeFileSync(cachePath(key), JSON.stringify(entry), 'utf-8');
}

export function cacheClear(): void {
  if (existsSync(CACHE_DIR)) {
    for (const file of readdirSync(CACHE_DIR)) {
      if (file.endsWith('.json')) {
        rmSync(join(CACHE_DIR, file), { force: true });
      }
    }
  }
}
