import type { MusicPlayer } from '@/types/music-player';

export interface ArtworkEngineOptions {
  hdArtwork: boolean;
  smoothImages: boolean;
}

const GOOGLE_IMG_SIZE_RE = /=w\d+-h\d+[^&]*/;
const GOOGLE_IMG_S_RE = /=s\d+[^&]*/;
const YTIMG_THUMB_RE =
  /^(https:\/\/i\.ytimg\.com\/vi(?:_webp)?\/[^/]+)\/(?:hqdefault|mqdefault|sddefault|default)\.(jpg|webp)(\?.*)?$/;

const SQUARE_PLAYER_SELECTORS = '#song-image, ytmusic-player';
const WIDESCREEN_BANNER_SELECTORS =
  'ytmusic-fullbleed-thumbnail-renderer, ytmusic-immersive-header-renderer';
const CARD_COVER_SELECTORS =
  'ytmusic-two-row-item-renderer, ytmusic-detail-header-renderer, ytmusic-responsive-header-renderer';
const MAXRES_YTIMG_SELECTORS = `${SQUARE_PLAYER_SELECTORS}, ${WIDESCREEN_BANNER_SELECTORS}`;
const MAX_DECODED_CACHE_ENTRIES = 40;
const HIDDEN_CLEAR_DELAY_MS = 45_000;

const CLEANUP_SUFFIXES = [
  /\s*(- topic)$/i,
  /\s*vevo$/i,
  /\s*[([](?:official|lyrics?|visualizer|audio|video|hd|hq|4k|live|performance)[^)\]]*[)\]]/gi,
];

const cleanQueryText = (value: string): string => {
  let result = value.trim();
  for (const re of CLEANUP_SUFFIXES) {
    result = result.replace(re, '');
  }
  return result.trim();
};

const SKIP_MUTATION_TAGS = new Set([
  'YT-ICON',
  'TP-YT-PAPER-RIPPLE',
  'YT-INTERACTION',
  'YTMUSIC-PLAY-BUTTON-RENDERER',
  'YTMUSIC-MENU-RENDERER',
  'YTMUSIC-LIKE-BUTTON-RENDERER',
  'YT-FORMATTED-STRING',
  'TP-YT-PAPER-TOOLTIP',
  'SVG',
  'PATH',
  'SPAN',
]);

const LIST_THUMB_SELECTORS =
  'ytmusic-responsive-list-item-renderer, ytmusic-player-queue-item';

const getTargetGoogleSize = (img: HTMLImageElement): string => {
  if (img.closest(WIDESCREEN_BANNER_SELECTORS)) {
    return '=w1280-l90-rj';
  }
  if (img.closest(SQUARE_PLAYER_SELECTORS)) {
    return '=w1200-h1200-l95-rj';
  }
  if (img.closest(CARD_COVER_SELECTORS)) {
    return '=w320-h320-l90-rj';
  }
  if (img.closest(LIST_THUMB_SELECTORS)) {
    return '=w120-h120-l90-rj';
  }
  return '=w256-h256-l90-rj';
};

const upgradeImageUrl = (img: HTMLImageElement, src: string): string | null => {
  if (!src || src.startsWith('data:') || src.startsWith('blob:')) return null;

  if (src.includes('googleusercontent.com') || src.includes('ggpht.com')) {
    const target = getTargetGoogleSize(img);
    if (src.includes(target)) return null;

    if (GOOGLE_IMG_SIZE_RE.test(src)) {
      return src.replace(GOOGLE_IMG_SIZE_RE, target);
    }
    if (GOOGLE_IMG_S_RE.test(src)) {
      return src.replace(GOOGLE_IMG_S_RE, target);
    }
    return null;
  }

  const ytMatch = YTIMG_THUMB_RE.exec(src);
  if (
    ytMatch &&
    img.dataset.peardYtFallback !== '1' &&
    img.closest(MAXRES_YTIMG_SELECTORS)
  ) {
    const [, base, ext] = ytMatch;
    return `${base}/maxresdefault.${ext}`;
  }

  return null;
};

const enhanceSingleImage = (
  img: HTMLImageElement,
  opts: ArtworkEngineOptions,
) => {
  img.decoding = 'async';

  const isMainCover = Boolean(img.closest('#song-image, ytmusic-player'));
  if (isMainCover) {
    img.fetchPriority = 'high';
    img.loading = 'eager';
  } else if (!img.hasAttribute('loading')) {
    img.loading = 'lazy';
  }

  if ((opts.smoothImages || opts.hdArtwork) && !img.dataset.peardImgBound) {
    img.dataset.peardImgBound = '1';

    const markReady = () => {
      if (opts.smoothImages) {
        img.classList.remove('peard-img-loading');
        img.classList.add('peard-img-ready');
      }

      if (
        img.src.includes('maxresdefault.') &&
        img.naturalWidth > 0 &&
        img.naturalWidth <= 120 &&
        img.dataset.peardYtFallback !== '1'
      ) {
        img.dataset.peardYtFallback = '1';
        img.src = img.src.replace('maxresdefault.', 'hqdefault.');
      }
    };

    const handleError = () => {
      if (
        img.src.includes('maxresdefault.') &&
        img.dataset.peardYtFallback !== '1'
      ) {
        img.dataset.peardYtFallback = '1';
        img.src = img.src.replace('maxresdefault.', 'hqdefault.');
        return;
      }
      if (opts.smoothImages) {
        img.classList.remove('peard-img-loading');
        img.classList.add('peard-img-ready');
      }
    };

    img.addEventListener('load', markReady, { passive: true });
    img.addEventListener('error', handleError, { passive: true });

    if (opts.smoothImages) {
      if (!img.complete && img.naturalWidth === 0) {
        img.classList.add('peard-img-loading');
      } else if (img.naturalWidth > 0) {
        img.classList.add('peard-img-ready');
      }
    }
  }

  if (opts.hdArtwork && !img.dataset.peardExternalUrl) {
    const currentSrc = img.currentSrc || img.getAttribute('src') || '';
    const upgraded = upgradeImageUrl(img, currentSrc);
    if (upgraded && upgraded !== currentSrc) {
      if (opts.smoothImages && !img.complete && img.naturalWidth === 0) {
        img.classList.add('peard-img-loading');
      }
      img.src = upgraded;
    }
  }
};

export class ArtworkEngine {
  private observer: MutationObserver | null = null;
  private pendingImages = new Set<HTMLImageElement>();
  private rafId: number | null = null;
  private activeVideoId = '';
  private decodedCache = new Map<string, string>();
  private videoDataListener: ((event: Event) => void) | null = null;
  private visibilityListener: (() => void) | null = null;
  private hiddenClearTimer: ReturnType<typeof setTimeout> | null = null;
  private options: ArtworkEngineOptions;

  constructor(options: ArtworkEngineOptions) {
    this.options = options;
  }

  updateOptions(options: ArtworkEngineOptions) {
    this.options = options;
  }

  private cancelHiddenClearTimer() {
    if (this.hiddenClearTimer !== null) {
      clearTimeout(this.hiddenClearTimer);
      this.hiddenClearTimer = null;
    }
  }

  private installVisibilityHandler() {
    if (this.visibilityListener) return;
    this.visibilityListener = () => {
      if (document.hidden) {
        if (this.hiddenClearTimer === null) {
          this.hiddenClearTimer = setTimeout(() => {
            this.hiddenClearTimer = null;
            if (document.hidden) {
              this.decodedCache.clear();
            }
          }, HIDDEN_CLEAR_DELAY_MS);
        }
      } else {
        this.cancelHiddenClearTimer();
      }
    };
    document.addEventListener('visibilitychange', this.visibilityListener, {
      passive: true,
    });
    if (document.hidden) {
      this.visibilityListener();
    }
  }

  startObserver() {
    this.installVisibilityHandler();
    if (this.observer) return;

    const MAX_PER_FRAME = 10;

    const flush = () => {
      this.rafId = null;
      let processed = 0;
      for (const img of this.pendingImages) {
        this.pendingImages.delete(img);
        if (img.isConnected) {
          enhanceSingleImage(img, this.options);
          processed++;
          if (processed >= MAX_PER_FRAME) break;
        }
      }
      if (this.pendingImages.size > 0) {
        this.rafId = requestAnimationFrame(flush);
      }
    };

    const enqueue = (img: HTMLImageElement) => {
      this.pendingImages.add(img);
      if (this.rafId === null) {
        this.rafId = requestAnimationFrame(flush);
      }
    };

    const idle =
      window.requestIdleCallback ?? ((cb: () => void) => setTimeout(cb, 50));
    idle(() => {
      for (const img of document.querySelectorAll<HTMLImageElement>('img')) {
        enqueue(img);
      }
    });

    this.observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        if (
          mutation.type === 'attributes' &&
          mutation.target instanceof HTMLImageElement
        ) {
          const img = mutation.target;
          if (
            img.dataset.peardExternalUrl &&
            img.dataset.peardExternalVid === this.activeVideoId
          ) {
            if (img.src !== img.dataset.peardExternalUrl) {
              img.src = img.dataset.peardExternalUrl;
            }
            continue;
          }
          delete img.dataset.peardExternalUrl;
          delete img.dataset.peardExternalVid;
          delete img.dataset.peardYtFallback;
          enqueue(img);
          continue;
        }

        for (const node of mutation.addedNodes) {
          if (node instanceof HTMLImageElement) {
            enqueue(node);
          } else if (
            node instanceof HTMLElement &&
            !SKIP_MUTATION_TAGS.has(node.tagName)
          ) {
            for (const nested of node.querySelectorAll<HTMLImageElement>(
              'img',
            )) {
              enqueue(nested);
            }
          }
        }
      }
    });

    this.observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['src'],
    });
  }

  attachPlayer(playerApi: MusicPlayer) {
    const readAlbumFromBar = (): string | undefined => {
      const links = document.querySelectorAll<HTMLAnchorElement>(
        'ytmusic-player-bar .byline a',
      );
      if (links.length >= 2) {
        return links[1].textContent?.trim() || undefined;
      }
      return undefined;
    };

    const hasOfficialSquareGoogleArt = (
      thumbnails?: { url?: string }[],
    ): boolean => {
      if (!thumbnails?.length) return false;
      return thumbnails.some(
        (t) =>
          Boolean(t.url) &&
          (t.url!.includes('googleusercontent.com') ||
            t.url!.includes('ggpht.com')),
      );
    };

    const refreshCurrentTrack = () => {
      if (!this.options.hdArtwork) return;

      const details = playerApi.getPlayerResponse()?.videoDetails;
      if (!details?.videoId || !details.title || !details.author) return;
      if (details.videoId === this.activeVideoId) return;

      this.activeVideoId = details.videoId;

      // Official YouTube Music album tracks already have square Google CDN covers
      // that upgrade losslessly to 1200x1200 and always match the exact release.
      // Only fetch external iTunes/Deezer artwork when YouTube only provides a video thumbnail.
      if (hasOfficialSquareGoogleArt(details.thumbnail?.thumbnails)) {
        const targets = [
          document.querySelector<HTMLImageElement>('#song-image img'),
          document.querySelector<HTMLImageElement>(
            'ytmusic-player-bar img.image',
          ),
        ];
        for (const target of targets) {
          if (!target) continue;
          delete target.dataset.peardExternalUrl;
          delete target.dataset.peardExternalVid;
          enhanceSingleImage(target, this.options);
        }
        return;
      }

      this.applyExternalHdArtwork(
        details.videoId,
        cleanQueryText(details.title),
        cleanQueryText(details.author),
        details.album ?? readAlbumFromBar(),
      );
      this.prefetchNextQueueTrack();
    };

    this.videoDataListener = (event: Event) => {
      const detail = (event as CustomEvent<{ name?: string }>).detail;
      if (detail?.name === 'dataloaded' || detail?.name === 'dataupdated') {
        refreshCurrentTrack();
      }
    };

    document.addEventListener('videodatachange', this.videoDataListener, {
      passive: true,
    });
    refreshCurrentTrack();
  }

  private async applyExternalHdArtwork(
    videoId: string,
    title: string,
    artist: string,
    album?: string,
  ) {
    let hdUrl = this.decodedCache.get(videoId);

    if (!hdUrl) {
      const resolved = (await window.ipcRenderer
        .invoke('peard:fetch-hd-artwork', { title, artist, album })
        .catch(() => null)) as string | null;

      if (!resolved || this.activeVideoId !== videoId) return;

      const preloader = new Image();
      preloader.decoding = 'async';
      preloader.src = resolved;

      try {
        await preloader.decode();
      } catch {
        return;
      }

      if (this.activeVideoId !== videoId) return;

      if (this.decodedCache.size >= MAX_DECODED_CACHE_ENTRIES) {
        const oldest = this.decodedCache.keys().next().value;
        if (oldest !== undefined) this.decodedCache.delete(oldest);
      }
      this.decodedCache.set(videoId, resolved);
      hdUrl = resolved;
    }

    const targets = [
      document.querySelector<HTMLImageElement>('#song-image img'),
      document.querySelector<HTMLImageElement>('ytmusic-player-bar img.image'),
    ];

    for (const target of targets) {
      if (!target) continue;
      target.dataset.peardExternalUrl = hdUrl;
      target.dataset.peardExternalVid = videoId;
      target.decoding = 'async';
      target.fetchPriority = 'high';
      if (target.src !== hdUrl) {
        target.src = hdUrl;
      }
      target.classList.remove('peard-img-loading');
      target.classList.add('peard-img-ready');
    }
  }

  private prefetchNextQueueTrack() {
    const idle =
      window.requestIdleCallback ?? ((cb: () => void) => setTimeout(cb, 500));
    idle(() => {
      const selected = document.querySelector<HTMLElement>(
        'ytmusic-player-queue-item[selected]',
      );
      const nextItem = selected?.nextElementSibling as HTMLElement | null;
      if (!nextItem) return;

      const nextTitle = nextItem
        .querySelector<HTMLElement>('.song-title')
        ?.textContent?.trim();
      const nextArtist = nextItem
        .querySelector<HTMLElement>('.byline')
        ?.textContent?.split('•')?.[0]
        ?.trim();

      if (!nextTitle || !nextArtist) return;

      window.ipcRenderer
        .invoke('peard:fetch-hd-artwork', {
          title: cleanQueryText(nextTitle),
          artist: cleanQueryText(nextArtist),
        })
        .then((url) => {
          if (typeof url === 'string') {
            const preload = new Image();
            preload.decoding = 'async';
            preload.src = url;
          }
        })
        .catch(() => {});
    });
  }

  stop() {
    if (this.observer) {
      this.observer.disconnect();
      this.observer = null;
    }
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.videoDataListener) {
      document.removeEventListener('videodatachange', this.videoDataListener);
      this.videoDataListener = null;
    }
    this.cancelHiddenClearTimer();
    if (this.visibilityListener) {
      document.removeEventListener('visibilitychange', this.visibilityListener);
      this.visibilityListener = null;
    }
    this.decodedCache.clear();
    this.pendingImages.clear();
    this.activeVideoId = '';
  }
}
