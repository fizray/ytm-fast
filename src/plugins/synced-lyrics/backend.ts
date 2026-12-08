import { net } from 'electron';

import { createBackend } from '@/utils';

import {
  lookupAllProviders,
  selectBestResult,
  type HttpFetch,
} from './providers';
import {
  DEFAULT_ENABLED_PROVIDERS,
  type LyricsLookupResponse,
  type LyricsQuery,
  type SyncedLyricsPluginConfig,
} from './types';

const CACHE_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 160;

interface CacheEntry {
  expiresAt: number;
  response: LyricsLookupResponse;
}

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<LyricsLookupResponse>>();

function buildTrackKey(query: LyricsQuery): string {
  const title = query.title.trim().toLowerCase();
  const artist = query.artist.trim().toLowerCase();
  const dur = Math.round(query.durationSec || 0);
  if (query.videoId) return `vid:${query.videoId}`;
  return `meta:${title}|${artist}|${dur}`;
}

function getCached(key: string): LyricsLookupResponse | null {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    cache.delete(key);
    return null;
  }
  // Refresh LRU recency.
  cache.delete(key);
  cache.set(key, entry);
  return entry.response;
}

function setCached(key: string, response: LyricsLookupResponse): void {
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  cache.set(key, {
    expiresAt: Date.now() + CACHE_TTL_MS,
    response,
  });
}

const electronFetcher: HttpFetch = (url, init) => net.fetch(url, init);

export const backend = createBackend<
  {
    config?: SyncedLyricsPluginConfig;
  },
  SyncedLyricsPluginConfig
>({
  async start(ctx) {
    this.config = await ctx.getConfig();

    ctx.ipc.handle('peard:lyrics:lookup', async (query: LyricsQuery) => {
      if (!query || !query.title?.trim()) {
        return {
          selected: null,
          results: [],
          statuses: [],
          trackKey: '',
        } satisfies LyricsLookupResponse;
      }

      const cfg = this.config ?? (await ctx.getConfig());
      const trackKey = buildTrackKey(query);

      if (!query.forceRefresh) {
        const hit = getCached(trackKey);
        if (hit) {
          const selected = selectBestResult(
            hit.results,
            cfg.preferWordSync,
            query.preferredProvider,
          );
          return {
            ...hit,
            selected: selected ? { ...selected, cached: true } : null,
          } satisfies LyricsLookupResponse;
        }
      } else {
        cache.delete(trackKey);
      }

      const existing = inflight.get(trackKey);
      if (existing) {
        const res = await existing;
        const selected = selectBestResult(
          res.results,
          cfg.preferWordSync,
          query.preferredProvider,
        );
        return { ...res, selected } satisfies LyricsLookupResponse;
      }

      const enabledProviders = {
        ...DEFAULT_ENABLED_PROVIDERS,
        ...cfg.enabledProviders,
      };

      const task = lookupAllProviders(query, {
        fetcher: electronFetcher,
        enabledProviders,
        preferWordSync: cfg.preferWordSync,
        trackKey,
      }).finally(() => {
        inflight.delete(trackKey);
      });

      inflight.set(trackKey, task);
      const response = await task;

      // Only cache non-empty results so transient network blips can retry cleanly.
      if (response.results.length > 0) {
        setCached(trackKey, response);
      }

      return response;
    });

    ctx.ipc.handle('peard:lyrics:clear-cache', () => {
      cache.clear();
      return true;
    });
  },

  onConfigChange(newConfig) {
    this.config = newConfig;
  },

  stop(ctx) {
    ctx.ipc.removeHandler('peard:lyrics:lookup');
    ctx.ipc.removeHandler('peard:lyrics:clear-cache');
    cache.clear();
    inflight.clear();
  },
});
