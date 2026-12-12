import { cacheGet, cacheSet } from './cache.js';
import {
  type Dependencies,
  type LoaderInfo,
  LOADER_KEYS,
  type ModrinthProject,
  type ModrinthVersion,
  type ParsedDownloadUrl,
  type SearchHit,
} from './types.js';

// ============================================================
// Errors
// ============================================================

export class ApiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ApiError';
  }
}

export class ApiRateLimitError extends ApiError {
  retryAfter: number;
  constructor(seconds: number) {
    super(`Rate limited. Retry after ${seconds} seconds.`);
    this.name = 'ApiRateLimitError';
    this.retryAfter = seconds;
  }
}

export class ApiNotFoundError extends ApiError {
  constructor(url: string) {
    super(`Not found: ${url}`);
    this.name = 'ApiNotFoundError';
  }
}

export class ApiHttpError extends ApiError {
  status: number;
  constructor(status: number, statusText: string) {
    super(`HTTP ${status}: ${statusText}`);
    this.name = 'ApiHttpError';
    this.status = status;
  }
}

// ============================================================
// URL parsing
// ============================================================

const CDN_URL_REGEX = /^https:\/\/cdn\.modrinth\.com\/data\/([A-Za-z0-9]+)\/versions\/([A-Za-z0-9]+)\//;

export function parseDownloadUrl(url: string): ParsedDownloadUrl | null {
  const match = CDN_URL_REGEX.exec(url);
  if (!match) return null;
  return {
    projectId: match[1],
    versionId: match[2],
    filename: decodeURIComponent(url.substring(url.lastIndexOf('/') + 1)),
  };
}

// ============================================================
// Loader detection
// ============================================================

// Map dependency keys → Modrinth API loader tags
const LOADER_API_MAP: Record<string, string> = {
  'fabric-loader': 'fabric',
  'quilt-loader': 'quilt',
  'neoforge': 'neoforge',
  'forge': 'forge',
  'quilt': 'quilt',
};

export function detectLoader(dependencies: Dependencies): LoaderInfo | null {
  for (const key of LOADER_KEYS) {
    if (key in dependencies) {
      return { type: key, version: dependencies[key] };
    }
  }
  return null;
}

/** Convert dependency key (e.g. "fabric-loader") to Modrinth API loader tag (e.g. "fabric") */
export function toApiLoader(loaderType?: string): string | undefined {
  if (!loaderType) return undefined;
  return LOADER_API_MAP[loaderType] ?? loaderType;
}

// ============================================================
// Cache TTLs (milliseconds)
// ============================================================

const TTL = {
  SEARCH: 10 * 60 * 1000,
  PROJECT: 60 * 60 * 1000,
  VERSIONS: 30 * 60 * 1000,
  VERSION: 60 * 60 * 1000,
} as const;

// ============================================================
// Low-level fetch with error handling
// ============================================================

async function apiFetch<T>(url: string): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url);
  } catch (e) {
    throw new ApiError(`Network error: ${e instanceof Error ? e.message : String(e)}`);
  }

  if (!response.ok) {
    if (response.status === 429) {
      const retryAfter = parseInt(response.headers.get('Retry-After') ?? '5', 10);
      throw new ApiRateLimitError(retryAfter);
    }
    if (response.status === 404) {
      throw new ApiNotFoundError(url);
    }
    throw new ApiHttpError(response.status, response.statusText);
  }

  return response.json() as Promise<T>;
}

// ============================================================
// Public API functions
// ============================================================

export async function searchMods(
  query: string,
  facets?: string[][],
): Promise<SearchHit[]> {
  const cacheKey = `search_${query}_${JSON.stringify(facets ?? [])}`;
  const cached = cacheGet<{ hits: SearchHit[] }>(cacheKey);
  if (cached) return cached.hits;

  const params = new URLSearchParams();
  params.set('query', query);
  params.set('limit', '20');
  if (facets) {
    params.set('facets', JSON.stringify(facets));
  }

  const url = `https://api.modrinth.com/v2/search?${params.toString()}`;
  const response = await apiFetch<{ hits: SearchHit[] }>(url);

  cacheSet(cacheKey, response, TTL.SEARCH);
  return response.hits;
}

export async function getProject(projectId: string): Promise<ModrinthProject> {
  const cacheKey = `project_${projectId}`;
  const cached = cacheGet<ModrinthProject>(cacheKey);
  if (cached) return cached;

  const url = `https://api.modrinth.com/v2/project/${encodeURIComponent(projectId)}`;
  const data = await apiFetch<ModrinthProject>(url);

  cacheSet(cacheKey, data, TTL.PROJECT);
  return data;
}

export async function getProjectVersions(
  projectId: string,
  gameVersion?: string,
  loader?: string,
): Promise<ModrinthVersion[]> {
  const cacheKey = `versions_${projectId}_${gameVersion ?? ''}_${loader ?? ''}`;
  const cached = cacheGet<ModrinthVersion[]>(cacheKey);
  if (cached) return cached;

  const params = new URLSearchParams();
  if (gameVersion) {
    params.set('game_versions', JSON.stringify([gameVersion]));
  }
  if (loader) {
    params.set('loaders', JSON.stringify([loader]));
  }

  const url = `https://api.modrinth.com/v2/project/${encodeURIComponent(projectId)}/version?${params.toString()}`;
  const data = await apiFetch<ModrinthVersion[]>(url);

  cacheSet(cacheKey, data, TTL.VERSIONS);
  return data;
}

export async function getVersion(versionId: string): Promise<ModrinthVersion> {
  const cacheKey = `version_${versionId}`;
  const cached = cacheGet<ModrinthVersion>(cacheKey);
  if (cached) return cached;

  const url = `https://api.modrinth.com/v2/version/${encodeURIComponent(versionId)}`;
  const data = await apiFetch<ModrinthVersion>(url);

  cacheSet(cacheKey, data, TTL.VERSION);
  return data;
}

export async function getBulkProjects(projectIds: string[]): Promise<ModrinthProject[]> {
  // Batch into groups of 50
  const results: ModrinthProject[] = [];
  const batchSize = 50;

  for (let i = 0; i < projectIds.length; i += batchSize) {
    const batch = projectIds.slice(i, i + batchSize);
    const params = new URLSearchParams();
    params.set('ids', JSON.stringify(batch));

    const url = `https://api.modrinth.com/v2/projects?${params.toString()}`;
    const batchResults = await apiFetch<ModrinthProject[]>(url);
    results.push(...batchResults);
  }

  return results;
}

// ============================================================
// Version selection helpers
// ============================================================

const VERSION_TYPE_PRIORITY: Record<string, number> = {
  release: 0,
  beta: 1,
  alpha: 2,
};

export function pickBestVersion(versions: ModrinthVersion[]): ModrinthVersion | null {
  if (versions.length === 0) return null;

  return versions
    .filter((v) => v.files.length > 0)
    .sort((a, b) => {
      // Prefer release > beta > alpha
      const prioDiff =
        (VERSION_TYPE_PRIORITY[a.version_type] ?? 3) -
        (VERSION_TYPE_PRIORITY[b.version_type] ?? 3);
      if (prioDiff !== 0) return prioDiff;

      // Same type: prefer newer
      return new Date(b.date_published).getTime() - new Date(a.date_published).getTime();
    })[0] ?? null;
}
