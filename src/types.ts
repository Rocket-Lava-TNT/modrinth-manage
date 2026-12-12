// ============================================================
// Core .mrpack types (from modrinth.index.json)
// ============================================================

export interface FileEnv {
  client: 'required' | 'optional' | 'unsupported';
  server: 'required' | 'optional' | 'unsupported';
}

export interface FileHashes {
  sha1: string;   // 40-char hex
  sha512: string; // 128-char hex
}

export interface FileEntry {
  path: string;           // e.g. "mods/fabric-api.jar"
  hashes: FileHashes;
  env: FileEnv;
  downloads: string[];    // CDN URLs, usually 1 element
  fileSize: number;       // bytes
}

export interface Dependencies {
  minecraft: string;
  [loader: string]: string;
}

export interface ModrinthIndex {
  game: 'minecraft';
  formatVersion: 1;
  versionId: string;
  name: string;
  summary?: string;
  files: FileEntry[];
  dependencies: Dependencies;
}

export interface ModpackData {
  index: ModrinthIndex;
  overrides: Map<string, Buffer>;  // relative path -> raw data
}

// ============================================================
// Parsed CDN URL
// ============================================================

export interface ParsedDownloadUrl {
  projectId: string;   // 8-char base62
  versionId: string;   // 8-char base62
  filename: string;    // URL-decoded filename
}

// ============================================================
// Loader detection
// ============================================================

export const LOADER_KEYS = ['fabric-loader', 'neoforge', 'forge', 'quilt', ' quilt-loader'] as const;

export interface LoaderInfo {
  type: string;
  version: string;
}

// ============================================================
// Modrinth API response types
// ============================================================

export interface ModrinthProject {
  id: string;
  slug: string;
  title: string;
  description: string;
  project_type: 'mod' | 'modpack' | 'resourcepack' | 'shader';
  game_versions: string[];
  loaders: string[];
  downloads: number;
  icon_url: string | null;
  updated: string;
}

export interface ModrinthVersionFile {
  hashes: { sha1: string; sha512: string };
  url: string;
  filename: string;
  primary: boolean;
  size: number;
}

export interface ModrinthVersion {
  id: string;
  project_id: string;
  version_number: string;
  version_type: 'release' | 'beta' | 'alpha';
  game_versions: string[];
  loaders: string[];
  files: ModrinthVersionFile[];
  date_published: string;
  changelog?: string;
}

export interface SearchHit {
  project_id: string;
  project_type: 'mod' | 'modpack' | 'resourcepack' | 'shader';
  slug: string;
  author: string;
  title: string;
  description: string;
  downloads: number;
  versions: string[];
  updated: string;
}

export interface SearchResponse {
  hits: SearchHit[];
  offset: number;
  limit: number;
  total_hits: number;
}

// ============================================================
// Internal operation types
// ============================================================

export type FileStatus = 'up-to-date' | 'update' | 'no-match' | 'error';

export interface FileUpdateResult {
  file: FileEntry;
  status: FileStatus;
  oldVersionId?: string;
  newVersionId?: string;
  newVersion?: ModrinthVersion;
  error?: string;
}

export interface UpgradeReport {
  currentMcVersion: string;
  newMcVersion: string;
  loader: LoaderInfo;
  compatible: FileUpdateResult[];
  noMatch: FileUpdateResult[];
  errors: FileUpdateResult[];
}

// ============================================================
// Cache types
// ============================================================

export interface CacheEntry<T> {
  data: T;
  timestamp: number;
  ttl: number;
}
