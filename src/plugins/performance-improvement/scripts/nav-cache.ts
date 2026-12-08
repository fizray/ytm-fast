import type { MusicPlayerAppElement } from '@/types/music-player-app-element';

const MAX_ENTRIES = 120;
const FRESH_TTL_MS = 90_000;
const STALE_TTL_MS = 10 * 60_000;
const MAX_CONCURRENT_CHIP_PREFETCH = 2;
const MAX_CHIPS_TO_PREFETCH = 12;

const BROWSE_PATH = '/youtubei/v1/browse';
const MUTATION_PATHS = [
  '/youtubei/v1/like/',
  '/youtubei/v1/browse/edit_playlist',
  '/youtubei/v1/playlist/',
  '/youtubei/v1/subscription/',
  '/youtubei/v1/feedback',
  '/youtubei/v1/account/',
];

const CORE_PREFETCH_IDS = [
  'FEmusic_explore',
  'FEmusic_library_landing',
  'FEmusic_home',
];

interface CachedBrowseResponse {
  body: string;
  status: number;
  statusText: string;
  contentType: string;
  timestamp: number;
  browseId: string;
}

interface BrowsePayload {
  context?: unknown;
  browseId?: string;
  params?: string;
  continuation?: string;
}

interface BrowseEndpoint {
  browseId?: string;
  params?: string;
}

interface PolymerNavElement extends HTMLElement {
  __data?: {
    isSelected?: boolean;
    navigationEndpoint?: { browseEndpoint?: BrowseEndpoint };
    onDeselectedCommand?: { browseEndpoint?: BrowseEndpoint };
    data?: {
      isSelected?: boolean;
      navigationEndpoint?: { browseEndpoint?: BrowseEndpoint };
      onDeselectedCommand?: { browseEndpoint?: BrowseEndpoint };
    };
  };
  data?: {
    isSelected?: boolean;
    navigationEndpoint?: { browseEndpoint?: BrowseEndpoint };
    onDeselectedCommand?: { browseEndpoint?: BrowseEndpoint };
  };
}

let installed = false;
let cacheEnabled = true;

const browseCache = new Map<string, CachedBrowseResponse>();
const inflightRequests = new Map<
  string,
  Promise<CachedBrowseResponse | null>
>();
const chipPrefetchQueue: BrowseEndpoint[] = [];
let activeChipPrefetches = 0;

const makeCacheKey = (
  browseId?: string,
  params?: string,
  continuation?: string,
): string | null => {
  if (!browseId && !continuation) return null;
  return `${browseId ?? ''}::${params ?? ''}::${continuation ?? ''}`;
};

const putCache = (key: string, entry: CachedBrowseResponse) => {
  if (browseCache.has(key)) {
    browseCache.delete(key);
  } else if (browseCache.size >= MAX_ENTRIES) {
    const oldest = browseCache.keys().next().value;
    if (oldest !== undefined) browseCache.delete(oldest);
  }
  browseCache.set(key, entry);
};

const invalidateMutableEntries = () => {
  for (const [key, entry] of browseCache) {
    if (
      entry.browseId.startsWith('FEmusic_library') ||
      entry.browseId.startsWith('FEmusic_liked') ||
      entry.browseId.startsWith('VL') ||
      entry.browseId === 'LM' ||
      entry.browseId === 'FEmusic_home'
    ) {
      browseCache.delete(key);
    }
  }
};

const buildResponse = (entry: CachedBrowseResponse): Response =>
  new Response(entry.body, {
    status: entry.status,
    statusText: entry.statusText,
    headers: {
      'content-type': entry.contentType,
      'x-peard-nav-cache': 'hit',
    },
  });

const isFresh = (key: string): boolean => {
  const existing = browseCache.get(key);
  return Boolean(existing && Date.now() - existing.timestamp < FRESH_TTL_MS);
};

const prefetchViaApp = (
  browseId: string,
  params?: string,
): Promise<CachedBrowseResponse | null> | null => {
  if (!cacheEnabled) return null;

  const key = makeCacheKey(browseId, params);
  if (!key || isFresh(key) || inflightRequests.has(key)) return null;

  const app = document.querySelector<MusicPlayerAppElement>('ytmusic-app');
  if (!app?.networkManager?.fetch) return null;

  const promise = app.networkManager
    .fetch<unknown, Record<string, unknown>>('/browse', {
      browseId,
      ...(params ? { params } : undefined),
    })
    .then((data): CachedBrowseResponse | null => {
      if (!data || typeof data !== 'object') return null;
      const entry: CachedBrowseResponse = {
        body: JSON.stringify(data),
        status: 200,
        statusText: 'OK',
        contentType: 'application/json',
        timestamp: Date.now(),
        browseId,
      };
      putCache(key, entry);
      return entry;
    })
    .catch(() => null)
    .finally(() => {
      inflightRequests.delete(key);
    });

  inflightRequests.set(key, promise);
  return promise;
};

const drainChipPrefetchQueue = () => {
  while (
    cacheEnabled &&
    activeChipPrefetches < MAX_CONCURRENT_CHIP_PREFETCH &&
    chipPrefetchQueue.length > 0
  ) {
    const next = chipPrefetchQueue.shift();
    if (!next?.browseId) continue;

    const key = makeCacheKey(next.browseId, next.params);
    if (!key || isFresh(key) || inflightRequests.has(key)) continue;

    const promise = prefetchViaApp(next.browseId, next.params);
    if (!promise) continue;

    activeChipPrefetches++;
    promise.finally(() => {
      activeChipPrefetches--;
      drainChipPrefetchQueue();
    });
  }
};

const extractBrowseEndpoint = (
  el: PolymerNavElement | null,
): BrowseEndpoint | null => {
  if (!el) return null;
  const data = el.data ?? el.__data?.data ?? el.__data;
  if (!data) return null;

  const isSelected = Boolean(data.isSelected || el.hasAttribute('is-selected'));
  const endpoint = isSelected
    ? (data.onDeselectedCommand?.browseEndpoint ??
      data.navigationEndpoint?.browseEndpoint)
    : data.navigationEndpoint?.browseEndpoint;

  return endpoint?.browseId ? endpoint : null;
};

const warmVisibleCategoryChips = () => {
  if (!cacheEnabled) return;

  const chips = document.querySelectorAll<PolymerNavElement>(
    'ytmusic-chip-cloud-chip-renderer',
  );
  if (chips.length === 0) return;

  let queued = 0;
  for (const chip of chips) {
    if (queued >= MAX_CHIPS_TO_PREFETCH) break;
    const endpoint = extractBrowseEndpoint(chip);
    if (!endpoint?.browseId) continue;

    const key = makeCacheKey(endpoint.browseId, endpoint.params);
    if (!key || isFresh(key) || inflightRequests.has(key)) continue;

    chipPrefetchQueue.push(endpoint);
    queued++;
  }

  if (queued > 0) {
    drainChipPrefetchQueue();
  }
};

let chipWarmTimer: ReturnType<typeof setTimeout> | null = null;
let lastChipSignature = '';

const scheduleWarmVisibleChips = (delayMs = 250) => {
  if (!cacheEnabled) return;
  if (chipWarmTimer) clearTimeout(chipWarmTimer);
  chipWarmTimer = setTimeout(() => {
    chipWarmTimer = null;
    const chips = document.querySelectorAll<PolymerNavElement>(
      'ytmusic-chip-cloud-chip-renderer',
    );
    if (chips.length === 0) return;

    const sig = Array.from(chips)
      .slice(0, MAX_CHIPS_TO_PREFETCH)
      .map((c) => {
        const ep = extractBrowseEndpoint(c);
        return ep ? `${ep.browseId}:${ep.params ?? ''}` : '';
      })
      .join('|');
    if (!sig || sig === lastChipSignature) return;
    lastChipSignature = sig;

    warmVisibleCategoryChips();
  }, delayMs);
};

export const warmCoreNavigationTabs = () => {
  if (!cacheEnabled) return;
  const idle =
    window.requestIdleCallback ?? ((cb: () => void) => setTimeout(cb, 500));
  idle(() => {
    for (const browseId of CORE_PREFETCH_IDS) {
      prefetchViaApp(browseId);
    }
    scheduleWarmVisibleChips(50);
  });
};

const installChipCloudObserver = () => {
  // Warm chips already present in the DOM on initial page load
  scheduleWarmVisibleChips(400);

  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutation.type === 'attributes') {
        if (
          mutation.target instanceof HTMLElement &&
          mutation.target.tagName === 'YTMUSIC-CHIP-CLOUD-CHIP-RENDERER'
        ) {
          scheduleWarmVisibleChips(150);
          return;
        }
        continue;
      }
      if (
        mutation.target instanceof HTMLElement &&
        (mutation.target.tagName === 'YTMUSIC-RESPONSIVE-LIST-ITEM-RENDERER' ||
          mutation.target.tagName === 'YTMUSIC-PLAY-BUTTON-RENDERER' ||
          mutation.target.tagName === 'YTMUSIC-MENU-RENDERER' ||
          mutation.target.tagName === 'YTMUSIC-PLAYER-QUEUE-ITEM')
      ) {
        continue;
      }
      for (const node of mutation.addedNodes) {
        if (!(node instanceof HTMLElement)) continue;
        if (
          node.tagName === 'YTMUSIC-CHIP-CLOUD-RENDERER' ||
          node.tagName === 'YTMUSIC-CHIP-CLOUD-CHIP-RENDERER'
        ) {
          scheduleWarmVisibleChips(200);
          return;
        }
        if (
          node.tagName === 'YTMUSIC-BROWSE-RESPONSE' ||
          node.tagName === 'YTMUSIC-SECTION-LIST-RENDERER' ||
          node.tagName === 'YTMUSIC-ITEM-SECTION-RENDERER'
        ) {
          if (node.querySelector('ytmusic-chip-cloud-chip-renderer')) {
            scheduleWarmVisibleChips(200);
            return;
          }
        }
      }
    }
  });

  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['is-selected'],
  });
};

const installHoverPrefetch = () => {
  let hoverTimer: ReturnType<typeof setTimeout> | null = null;
  let lastHoveredEntry: PolymerNavElement | null = null;

  document.addEventListener(
    'pointerover',
    (event) => {
      if (!cacheEnabled) return;
      const target = event.target as HTMLElement | null;
      if (!target) return;
      const entry = target.closest<PolymerNavElement>(
        'ytmusic-chip-cloud-chip-renderer, ytmusic-guide-entry-renderer, ytmusic-two-row-item-renderer, ytmusic-navigation-button-renderer',
      );
      if (!entry || entry === lastHoveredEntry) return;
      lastHoveredEntry = entry;

      const endpoint = extractBrowseEndpoint(entry);
      if (!endpoint?.browseId) return;

      const delayMs =
        entry.tagName === 'YTMUSIC-CHIP-CLOUD-CHIP-RENDERER' ? 20 : 65;

      if (hoverTimer) clearTimeout(hoverTimer);
      hoverTimer = setTimeout(() => {
        hoverTimer = null;
        prefetchViaApp(endpoint.browseId!, endpoint.params);
      }, delayMs);
    },
    { passive: true },
  );

  document.addEventListener(
    'pointerout',
    (event) => {
      const related = event.relatedTarget as Node | null;
      if (lastHoveredEntry && related && lastHoveredEntry.contains(related)) {
        return;
      }
      lastHoveredEntry = null;
      if (hoverTimer) {
        clearTimeout(hoverTimer);
        hoverTimer = null;
      }
    },
    { passive: true },
  );
};

export const setNavCacheEnabled = (enabled: boolean) => {
  cacheEnabled = enabled;
  if (!enabled) {
    browseCache.clear();
    chipPrefetchQueue.length = 0;
  }
};

const textDecoder = new TextDecoder();

const decodeRequestBody = async (
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<string | null> => {
  if (typeof init?.body === 'string') {
    return init.body;
  }

  let bytes: Uint8Array | null = null;
  if (init?.body instanceof Uint8Array) {
    bytes = init.body;
  } else if (init?.body instanceof ArrayBuffer) {
    bytes = new Uint8Array(init.body);
  } else if (input instanceof Request) {
    try {
      const buf = await input.clone().arrayBuffer();
      bytes = new Uint8Array(buf);
    } catch {
      return null;
    }
  }

  if (!bytes || bytes.byteLength === 0) return null;

  // YouTube Music gzip-compresses POST /youtubei/v1/browse bodies (magic bytes 0x1f 0x8b)
  if (bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    try {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const stream = new Blob([copy])
        .stream()
        .pipeThrough(new DecompressionStream('gzip'));
      return await new Response(stream).text();
    } catch {
      return null;
    }
  }

  return textDecoder.decode(bytes);
};

export const injectNavCache = (enabled: boolean) => {
  cacheEnabled = enabled;
  if (installed) return;
  installed = true;

  const nativeFetch = window.fetch.bind(window);

  window.fetch = async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const reqUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    for (const mutPath of MUTATION_PATHS) {
      if (reqUrl.includes(mutPath)) {
        invalidateMutableEntries();
        return nativeFetch(input, init);
      }
    }

    if (!cacheEnabled || !reqUrl.includes(BROWSE_PATH)) {
      return nativeFetch(input, init);
    }

    const method = (
      init?.method ?? (input instanceof Request ? input.method : 'GET')
    ).toUpperCase();
    if (method !== 'POST') {
      return nativeFetch(input, init);
    }

    const rawBody = await decodeRequestBody(input, init);
    if (!rawBody) {
      return nativeFetch(input, init);
    }

    let payload: BrowsePayload | null = null;
    try {
      payload = JSON.parse(rawBody) as BrowsePayload;
    } catch {
      return nativeFetch(input, init);
    }

    const key = makeCacheKey(
      payload.browseId,
      payload.params,
      payload.continuation,
    );
    if (!key) {
      return nativeFetch(input, init);
    }

    const now = Date.now();
    const cached = browseCache.get(key);
    if (cached && now - cached.timestamp < STALE_TTL_MS) {
      browseCache.delete(key);
      browseCache.set(key, cached);

      if (
        now - cached.timestamp >= FRESH_TTL_MS &&
        !inflightRequests.has(key)
      ) {
        const bgPromise = nativeFetch(input, init)
          .then(async (freshRes): Promise<CachedBrowseResponse | null> => {
            if (!freshRes.ok) return null;
            const freshBody = await freshRes.text();
            const entry: CachedBrowseResponse = {
              body: freshBody,
              status: freshRes.status,
              statusText: freshRes.statusText,
              contentType:
                freshRes.headers.get('content-type') ?? 'application/json',
              timestamp: Date.now(),
              browseId: payload.browseId ?? '',
            };
            putCache(key, entry);
            return entry;
          })
          .catch(() => null)
          .finally(() => {
            inflightRequests.delete(key);
          });
        inflightRequests.set(key, bgPromise);
      }

      return buildResponse(cached);
    }

    // Coalesce with an already-running prefetch for the exact same chip/page
    const existingInflight = inflightRequests.get(key);
    if (existingInflight) {
      const entry = await existingInflight;
      if (entry) {
        return buildResponse(entry);
      }
    }

    const fetchPromise = nativeFetch(input, init)
      .then(async (response): Promise<CachedBrowseResponse | null> => {
        if (!response.ok) return null;
        const bodyText = await response.text();
        const entry: CachedBrowseResponse = {
          body: bodyText,
          status: response.status,
          statusText: response.statusText,
          contentType:
            response.headers.get('content-type') ?? 'application/json',
          timestamp: Date.now(),
          browseId: payload.browseId ?? '',
        };
        putCache(key, entry);
        scheduleWarmVisibleChips(200);
        return entry;
      })
      .catch(() => null)
      .finally(() => {
        inflightRequests.delete(key);
      });

    inflightRequests.set(key, fetchPromise);

    const resolvedEntry = await fetchPromise;
    if (resolvedEntry) {
      return new Response(resolvedEntry.body, {
        status: resolvedEntry.status,
        statusText: resolvedEntry.statusText,
        headers: {
          'content-type': resolvedEntry.contentType,
        },
      });
    }

    return nativeFetch(input, init);
  };

  installHoverPrefetch();
  installChipCloudObserver();
};
