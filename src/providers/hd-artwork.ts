import { ipcMain, net } from 'electron';

export interface ArtworkQuery {
  title: string;
  artist: string;
  album?: string;
}

const MAX_CACHE_ENTRIES = 500;
const MISS_TTL_MS = 60_000;
const REQUEST_TIMEOUT_MS = 3500;

interface CacheEntry {
  url: string | null;
  expiresAt?: number;
}

const artworkCache = new Map<string, CacheEntry>();
const inflightRequests = new Map<string, Promise<string | null>>();

const normalize = (value: string): string =>
  value
    .toLowerCase()
    .replace(/\s*\([^)]*\)/g, '')
    .replace(/\s*\[[^\]]*\]/g, '')
    .replace(/[^a-z0-9\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const scoreMatch = (
  targetTitle: string,
  targetArtist: string,
  targetAlbum: string | undefined,
  candidateTitle: string,
  candidateArtist: string,
  candidateAlbum?: string,
): number => {
  const normTitle = normalize(targetTitle);
  const normArtist = normalize(targetArtist);
  const candTitle = normalize(candidateTitle);
  const candArtist = normalize(candidateArtist);

  if (!normTitle || !normArtist || !candTitle || !candArtist) return 0;

  let titleScore = 0;
  if (candTitle === normTitle) titleScore = 50;
  else if (candTitle.includes(normTitle) || normTitle.includes(candTitle))
    titleScore = 35;

  let artistScore = 0;
  if (candArtist === normArtist) artistScore = 50;
  else if (candArtist.includes(normArtist) || normArtist.includes(candArtist))
    artistScore = 30;

  // Require both title and artist to match so covers never swap to wrong artists
  if (titleScore < 35 || artistScore < 30) return 0;

  let albumBonus = 0;
  if (targetAlbum && candidateAlbum) {
    const normAlbum = normalize(targetAlbum);
    const candAlbum = normalize(candidateAlbum);
    if (
      normAlbum &&
      candAlbum &&
      (candAlbum === normAlbum ||
        candAlbum.includes(normAlbum) ||
        normAlbum.includes(candAlbum))
    ) {
      albumBonus = 15;
    }
  }

  return titleScore + artistScore + albumBonus;
};

interface ItunesResult {
  trackName?: string;
  artistName?: string;
  collectionName?: string;
  artworkUrl100?: string;
}

interface ItunesResponse {
  results?: ItunesResult[];
}

async function fetchFromItunes(query: ArtworkQuery): Promise<string | null> {
  const term = [query.artist, query.title, query.album]
    .filter(Boolean)
    .join(' ')
    .trim();
  if (!term) return null;

  const url = `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&media=music&entity=song&limit=6`;
  const response = await net.fetch(url, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) return null;

  const data = (await response.json()) as ItunesResponse;
  const results = data.results;
  if (!results?.length) return null;

  let bestUrl: string | null = null;
  let bestScore = 0;

  for (const item of results) {
    if (!item.artworkUrl100) continue;
    const score = scoreMatch(
      query.title,
      query.artist,
      query.album,
      item.trackName ?? '',
      item.artistName ?? '',
      item.collectionName,
    );
    if (score > bestScore) {
      bestScore = score;
      bestUrl = item.artworkUrl100;
    }
  }

  if (!bestUrl || bestScore < 65) return null;

  return bestUrl.replace(/\/\d+x\d+bb\./, '/1200x1200bb.');
}

interface DeezerResult {
  title?: string;
  artist?: { name?: string };
  album?: { title?: string; cover_xl?: string; cover_big?: string };
}

interface DeezerResponse {
  data?: DeezerResult[];
}

async function fetchFromDeezer(query: ArtworkQuery): Promise<string | null> {
  const term = [query.artist, query.title, query.album]
    .filter(Boolean)
    .join(' ')
    .trim();
  if (!term) return null;

  const url = `https://api.deezer.com/search?q=${encodeURIComponent(term)}&limit=6`;
  const response = await net.fetch(url, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) return null;

  const data = (await response.json()) as DeezerResponse;
  const results = data.data;
  if (!results?.length) return null;

  let bestUrl: string | null = null;
  let bestScore = 0;

  for (const item of results) {
    const cover = item.album?.cover_xl ?? item.album?.cover_big;
    if (!cover) continue;
    const score = scoreMatch(
      query.title,
      query.artist,
      query.album,
      item.title ?? '',
      item.artist?.name ?? '',
      item.album?.title,
    );
    if (score > bestScore) {
      bestScore = score;
      bestUrl = cover;
    }
  }

  if (!bestUrl || bestScore < 65) return null;

  return bestUrl;
}

const setCacheEntry = (key: string, url: string | null) => {
  if (artworkCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = artworkCache.keys().next().value;
    if (oldestKey !== undefined) {
      artworkCache.delete(oldestKey);
    }
  }
  artworkCache.set(key, {
    url,
    expiresAt: url === null ? Date.now() + MISS_TTL_MS : undefined,
  });
};

export async function resolveHdArtwork(
  query: ArtworkQuery,
): Promise<string | null> {
  const cleanTitle = query.title?.trim() ?? '';
  const cleanArtist = query.artist?.trim() ?? '';
  if (!cleanTitle || !cleanArtist) return null;

  const cacheKey = `${normalize(cleanArtist)}::${normalize(cleanTitle)}::${normalize(query.album ?? '')}`;
  const cached = artworkCache.get(cacheKey);
  if (cached) {
    if (cached.expiresAt && Date.now() > cached.expiresAt) {
      artworkCache.delete(cacheKey);
    } else {
      artworkCache.delete(cacheKey);
      artworkCache.set(cacheKey, cached);
      return cached.url;
    }
  }

  const existing = inflightRequests.get(cacheKey);
  if (existing) return existing;

  const promise = (async () => {
    let networkFailed = false;
    try {
      const itunesUrl = await fetchFromItunes({
        title: cleanTitle,
        artist: cleanArtist,
        album: query.album,
      }).catch(() => {
        networkFailed = true;
        return null;
      });

      if (itunesUrl) {
        setCacheEntry(cacheKey, itunesUrl);
        return itunesUrl;
      }

      const deezerUrl = await fetchFromDeezer({
        title: cleanTitle,
        artist: cleanArtist,
        album: query.album,
      }).catch(() => {
        networkFailed = true;
        return null;
      });

      if (deezerUrl || !networkFailed) {
        setCacheEntry(cacheKey, deezerUrl);
      }
      return deezerUrl;
    } finally {
      inflightRequests.delete(cacheKey);
    }
  })();

  inflightRequests.set(cacheKey, promise);
  return promise;
}

export const setupHdArtworkProvider = () => {
  ipcMain.handle('peard:fetch-hd-artwork', (_, query: ArtworkQuery) =>
    resolveHdArtwork(query),
  );
};
