import { z } from 'zod';

const FileEnvSchema = z.object({
  client: z.enum(['required', 'optional', 'unsupported']),
  server: z.enum(['required', 'optional', 'unsupported']),
});

const FileHashesSchema = z.object({
  sha1: z.string().length(40),
  sha512: z.string().length(128),
});

export const FileEntrySchema = z.object({
  path: z.string().min(1),
  hashes: FileHashesSchema,
  env: FileEnvSchema,
  downloads: z.array(z.string().url()).min(1),
  fileSize: z.number().int().positive(),
});

export const DependenciesSchema = z.object({
  minecraft: z.string().min(1),
}).passthrough();

export const ModrinthIndexSchema = z.object({
  game: z.literal('minecraft'),
  formatVersion: z.literal(1),
  versionId: z.string().min(1),
  name: z.string().min(1),
  summary: z.string().optional(),
  files: z.array(FileEntrySchema),
  dependencies: DependenciesSchema,
});
