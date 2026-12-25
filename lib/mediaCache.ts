import { Platform } from 'react-native';
import { Directory, File, Paths } from 'expo-file-system';

import type { MediaType } from './types';

/**
 * On-device media cache built on the modern expo-file-system API
 * (`Paths.cache`, `Directory`, `File`).
 *
 * - Files live in `<cache>/chat-media/<hash-of-url>.<ext>`.
 * - Images are downloaded first and then rendered from the local file.
 * - Videos stream from the remote URL while a background copy is cached here
 *   (subject to the caps below) so replays work offline.
 */

export const MEDIA_CACHE_DIR_NAME = 'chat-media';

/** Total cache budget across images and videos. */
export const MAX_CACHE_BYTES = 250 * 1024 * 1024; // 250 MB
/** Budget reserved for cached videos. */
export const MAX_VIDEO_CACHE_BYTES = 150 * 1024 * 1024; // 150 MB
/** Cached files untouched for this long are removed. */
export const MAX_CACHE_AGE_MS = 14 * 24 * 60 * 60 * 1000; // 14 days

const VIDEO_EXTENSIONS = new Set(['mp4', 'm4v', 'mov', 'webm', '3gp', 'mkv', 'avi']);
const HASHED_NAME_PATTERN = /^[0-9a-f]{16}\.[a-z0-9]{2,5}$/;

type CacheEntry = {
  file: File;
  size: number;
  lastModified: number;
  isVideo: boolean;
};

export interface MediaCacheStats {
  fileCount: number;
  totalBytes: number;
  videoBytes: number;
  imageBytes: number;
}

export type CacheCleanupResult = {
  removedFiles: number;
  freedBytes: number;
};

const inFlightDownloads = new Map<string, Promise<string>>();

function getCacheDirectory(): Directory | null {
  if (Platform.OS === 'web') return null;
  try {
    const directory = new Directory(Paths.cache, MEDIA_CACHE_DIR_NAME);
    if (!directory.exists) {
      directory.create({ intermediates: true, idempotent: true });
    }
    return directory;
  } catch (error) {
    console.warn('[mediaCache] Could not prepare cache directory:', error);
    return null;
  }
}

function fnv1a(input: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function djb2(input: string): number {
  let hash = 5381;
  for (let index = 0; index < input.length; index += 1) {
    hash = (Math.imul(hash, 33) ^ input.charCodeAt(index)) >>> 0;
  }
  return hash >>> 0;
}

/** Stable 16-hex-character filename hash for a remote URL. */
export function hashRemoteUrl(remoteUrl: string): string {
  const first = fnv1a(remoteUrl).toString(16).padStart(8, '0');
  const second = djb2(remoteUrl).toString(16).padStart(8, '0');
  return `${first}${second}`;
}

function extensionFromUrl(remoteUrl: string): string {
  try {
    const withoutQuery = remoteUrl.split(/[?#]/)[0];
    const segment = withoutQuery.substring(withoutQuery.lastIndexOf('/') + 1);
    const dotIndex = segment.lastIndexOf('.');
    if (dotIndex <= 0) return 'bin';
    const extension = segment.slice(dotIndex + 1).toLowerCase();
    if (!/^[a-z0-9]{2,5}$/.test(extension)) return 'bin';
    return extension === 'jpeg' ? 'jpg' : extension;
  } catch {
    return 'bin';
  }
}

/** `<hash>.<ext>` — the same remote URL always maps to the same local file. */
export function cacheFileNameForUrl(remoteUrl: string): string {
  return `${hashRemoteUrl(remoteUrl)}.${extensionFromUrl(remoteUrl)}`;
}

function isVideoFile(file: File): boolean {
  const dotIndex = file.name.lastIndexOf('.');
  if (dotIndex < 0) return false;
  return VIDEO_EXTENSIONS.has(file.name.slice(dotIndex + 1).toLowerCase());
}

function readCacheEntries(directory: Directory): CacheEntry[] {
  const entries: CacheEntry[] = [];
  for (const entry of directory.list()) {
    if (!(entry instanceof File)) continue;
    if (!entry.exists) continue;
    entries.push({
      file: entry,
      size: entry.size ?? 0,
      lastModified: entry.lastModified ?? 0,
      isVideo: isVideoFile(entry),
    });
  }
  return entries;
}

/**
 * Returns the local URI if `remoteUrl` is already downloaded, otherwise `null`.
 * Synchronous — useful for initializing state or checking before streaming.
 */
export function getExistingCachedMediaUri(remoteUrl: string): string | null {
  const directory = getCacheDirectory();
  if (!directory) return null;
  try {
    const file = new File(directory, cacheFileNameForUrl(remoteUrl));
    return file.exists && file.size > 0 ? file.uri : null;
  } catch {
    return null;
  }
}

export interface GetCachedMediaOptions {
  /** Used for logging/telemetry only; extension already determines the bucket. */
  kind?: MediaType;
  onProgress?: (progress: number) => void;
}

/**
 * Downloads `remoteUrl` into the app cache (if it is not there yet) and returns
 * the local `file://` URI. Falls back to the remote URL when the cache is not
 * available (for example on web).
 */
export async function getCachedMediaUri(
  remoteUrl: string,
  options: GetCachedMediaOptions = {},
): Promise<string> {
  const existing = getExistingCachedMediaUri(remoteUrl);
  if (existing) {
    options.onProgress?.(1);
    return existing;
  }

  const directory = getCacheDirectory();
  if (!directory) return remoteUrl;

  const fileName = cacheFileNameForUrl(remoteUrl);
  const pending = inFlightDownloads.get(fileName);
  if (pending) return pending;

  const task = (async () => {
    const finalFile = new File(directory, fileName);
    // Download to a `.part` file first so an interrupted download can never be
    // mistaken for a complete cached file on the next launch.
    const partialFile = new File(directory, `${fileName}.part`);
    try {
      if (finalFile.exists) finalFile.delete();
      if (partialFile.exists) partialFile.delete();

      await File.downloadFileAsync(remoteUrl, partialFile, {
        idempotent: true,
        onProgress: options.onProgress
          ? ({ bytesWritten, totalBytes }) => {
              if (totalBytes > 0) {
                options.onProgress?.(Math.min(1, bytesWritten / totalBytes));
              }
            }
          : undefined,
      });

      // Publish atomically: rename only succeeds when the download completed.
      partialFile.rename(fileName);

      // A single video bigger than the whole video budget must not stay cached.
      if (isVideoFile(finalFile) && finalFile.size > MAX_VIDEO_CACHE_BYTES) {
        try {
          finalFile.delete();
        } catch {
          // Ignore cleanup failure; the file is still usable for this render.
        }
        return remoteUrl;
      }

      options.onProgress?.(1);
      await evictMediaCache();
      return finalFile.uri;
    } catch (error) {
      try {
        if (partialFile.exists) partialFile.delete();
        // Never leave an empty/incomplete file at the final path.
        if (finalFile.exists && finalFile.size === 0) finalFile.delete();
      } catch {
        // Best-effort cleanup of the partial file.
      }
      throw error;
    } finally {
      inFlightDownloads.delete(fileName);
    }
  })();

  inFlightDownloads.set(fileName, task);
  return task;
}

/** Removes one cached file for `remoteUrl`, if present. */
export function removeCachedMedia(remoteUrl: string): boolean {
  const directory = getCacheDirectory();
  if (!directory) return false;
  try {
    const file = new File(directory, cacheFileNameForUrl(remoteUrl));
    if (!file.exists) return false;
    file.delete();
    return true;
  } catch (error) {
    console.warn('[mediaCache] Could not remove cached media:', error);
    return false;
  }
}

export interface EvictOptions {
  maxTotalBytes?: number;
  maxVideoBytes?: number;
  maxAgeMs?: number;
}

/**
 * Enforces the cache budget: deletes expired files, then evicts the oldest
 * videos until the video budget is met, then the oldest remaining files until
 * the total budget is met. Returns the number of files deleted.
 */
export async function evictMediaCache(options: EvictOptions = {}): Promise<number> {
  const directory = getCacheDirectory();
  if (!directory) return 0;

  const maxTotalBytes = options.maxTotalBytes ?? MAX_CACHE_BYTES;
  const maxVideoBytes = options.maxVideoBytes ?? MAX_VIDEO_CACHE_BYTES;
  const maxAgeMs = options.maxAgeMs ?? MAX_CACHE_AGE_MS;
  const now = Date.now();

  let entries: CacheEntry[];
  try {
    entries = readCacheEntries(directory);
  } catch (error) {
    console.warn('[mediaCache] Could not read cache directory:', error);
    return 0;
  }

  let removed = 0;
  const removeEntry = (entry: CacheEntry) => {
    try {
      entry.file.delete();
      entries = entries.filter((candidate) => candidate !== entry);
      removed += 1;
    } catch (error) {
      console.warn('[mediaCache] Could not delete cached file:', error);
    }
  };

  // 1. Drop stale files (and anything that was left at zero bytes).
  for (const entry of [...entries]) {
    if (entry.size === 0 || now - entry.lastModified > maxAgeMs) {
      removeEntry(entry);
    }
  }

  // 2. Keep the video cache within its dedicated budget (oldest first).
  let videoBytes = entries.filter((entry) => entry.isVideo).reduce((sum, entry) => sum + entry.size, 0);
  const videosByAge = entries
    .filter((entry) => entry.isVideo)
    .sort((a, b) => a.lastModified - b.lastModified);
  for (const entry of videosByAge) {
    if (videoBytes <= maxVideoBytes) break;
    removeEntry(entry);
    videoBytes -= entry.size;
  }

  // 3. Keep the whole cache within the total budget (oldest first).
  let totalBytes = entries.reduce((sum, entry) => sum + entry.size, 0);
  const allByAge = [...entries].sort((a, b) => a.lastModified - b.lastModified);
  for (const entry of allByAge) {
    if (totalBytes <= maxTotalBytes) break;
    removeEntry(entry);
    totalBytes -= entry.size;
  }

  return removed;
}

/**
 * Cache cleanup routine. Call on app start (and optionally after large uploads):
 * deletes zero-byte / orphaned files, expires old entries, and enforces size
 * caps via `evictMediaCache`.
 */
export async function cleanupMediaCache(options: EvictOptions = {}): Promise<CacheCleanupResult> {
  const directory = getCacheDirectory();
  if (!directory) return { removedFiles: 0, freedBytes: 0 };

  let removedFiles = 0;
  const bytesBefore = (await getMediaCacheStats()).totalBytes;

  try {
    for (const entry of readCacheEntries(directory)) {
      const name = entry.file.name;
      const isOrphanedTemp = !HASHED_NAME_PATTERN.test(name) || name.endsWith('.tmp') || name.endsWith('.part');
      if (entry.size === 0 || isOrphanedTemp) {
        entry.file.delete();
        removedFiles += 1;
      }
    }
  } catch (error) {
    console.warn('[mediaCache] Cleanup pass failed:', error);
  }

  removedFiles += await evictMediaCache(options);
  const bytesAfter = (await getMediaCacheStats()).totalBytes;

  return {
    removedFiles,
    freedBytes: Math.max(0, bytesBefore - bytesAfter),
  };
}

export async function getMediaCacheStats(): Promise<MediaCacheStats> {
  const directory = getCacheDirectory();
  if (!directory) return { fileCount: 0, totalBytes: 0, videoBytes: 0, imageBytes: 0 };

  try {
    const entries = readCacheEntries(directory);
    const videoBytes = entries.filter((entry) => entry.isVideo).reduce((sum, entry) => sum + entry.size, 0);
    const totalBytes = entries.reduce((sum, entry) => sum + entry.size, 0);
    return {
      fileCount: entries.length,
      totalBytes,
      videoBytes,
      imageBytes: totalBytes - videoBytes,
    };
  } catch {
    return { fileCount: 0, totalBytes: 0, videoBytes: 0, imageBytes: 0 };
  }
}
