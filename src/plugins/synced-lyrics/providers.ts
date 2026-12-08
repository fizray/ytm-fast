import {
  detectTiming,
  isSuspiciousRawPayload,
  sanitizeAndValidateLines,
} from './model';
import {
  findLyricsBrowseId,
  parseLrc,
  parseLyricsPlusJson,
  parseProviderPayload,
  parseYoutubeTimedLyrics,
  plainLines,
} from './parse';
import {
  PROVIDER_CATALOG,
  type LyricsLookupResponse,
  type LyricsProviderId,
  type LyricsProviderStatus,
  type LyricsQuery,
  type LyricsResult,
  type LyricsTimingKind,
} from './types';

const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

const PROVIDER_TIMEOUT_MS = 6500;
const BINI_IDENTIFY_TIMEOUT_MS = 2500;
const MAX_DURATION_DIFF_SEC = 4;

export type HttpFetch = (
  url: string,
  init?: RequestInit,
) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;

export interface BiniCandidate {
  isrc: string | null;
  lyricsUrl: string | null;
  trackName: string;
  artistName: string;
  durationSec: number;
}

class SharedFetcher {
  private readonly inflight = new Map<string, Promise<string | null>>();
  private readonly fetcher: HttpFetch;

  constructor(fetcher: HttpFetch) {
    this.fetcher = fetcher;
  }

  async getText(
    url: string,
    init?: RequestInit,
    timeoutMs = PROVIDER_TIMEOUT_MS,
  ): Promise<{ status: number; text: string | null }> {
    const isGet = !init?.method || init.method.toUpperCase() === 'GET';
    if (isGet && this.inflight.has(url)) {
      const text = await this.inflight.get(url)!;
      return { status: text !== null ? 200 : 0, text };
    }

    const doFetch = async (): Promise<{
      status: number;
      text: string | null;
    }> => {
      try {
        const res = await this.fetcher(url, {
          ...init,
          headers: {
            'User-Agent': CHROME_UA,
            'Accept':
              'application/json, text/plain, application/xml, text/xml, */*',
            ...(init?.headers as Record<string, string> | undefined),
          },
          signal: AbortSignal.timeout(timeoutMs),
        });
        const text = await res.text();
        if (!res.ok) return { status: res.status, text: null };
        return { status: res.status, text };
      } catch {
        return { status: 0, text: null };
      }
    };

    if (!isGet) {
      return doFetch();
    }

    const promise = doFetch().then((r) => r.text);
    this.inflight.set(url, promise);
    const text = await promise;
    return { status: text !== null ? 200 : 0, text };
  }
}

// ---- Title / Artist normalization & match validation ----

const VERSION_TAGS =
  /\b(live|acoustic|remix|edit|instrumental|karaoke|sped up|slowed|reverb|demo|mono|radio edit|clean|explicit|remaster(?:ed)?|version)\b/gi;

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFKC')
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function versionTokens(value: string): Set<string> {
  const matches = value.toLowerCase().match(VERSION_TAGS) ?? [];
  return new Set(matches.map((m) => m.trim()));
}

function cleanQueryTitle(title: string): string {
  return title
    .replace(
      /\s*[[(](?:official\s+)?(?:music\s+)?(?:video|audio|lyric(?:s)?(?:\s+video)?|hd|hq|4k|mv|visualizer)[\])]/gi,
      '',
    )
    .replace(
      /\s*[-–—]\s*(?:official\s+)?(?:music\s+)?(?:video|audio|lyrics?)$/gi,
      '',
    )
    .trim();
}

function cleanQueryArtist(artist: string): string {
  return artist
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/\s*(?:ft\.?|feat\.?|featuring)\s+.+$/i, '')
    .split(/[,;&]/)[0]
    .trim();
}

const NON_LATIN_SCRIPT =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Thai}]/u;

function isCrossScriptPair(a: string, b: string): boolean {
  return NON_LATIN_SCRIPT.test(a) !== NON_LATIN_SCRIPT.test(b);
}

function matchesTrackMeta(
  query: LyricsQuery,
  candTitle: string,
  candArtist: string,
  candDurationSec?: number,
  options?: { allowCrossScriptByArtistAndDuration?: boolean },
): boolean {
  const qTitle = normalizeText(cleanQueryTitle(query.title));
  const cTitle = normalizeText(candTitle);
  if (!qTitle || !cTitle) return false;

  const qArtist = normalizeText(cleanQueryArtist(query.artist));
  const cArtist = normalizeText(candArtist);
  let artistMatched = false;
  if (qArtist && cArtist) {
    artistMatched =
      cArtist.includes(qArtist) ||
      qArtist.includes(cArtist) ||
      qArtist
        .split(' ')
        .some((tok) => tok.length >= 3 && cArtist.includes(tok));
    if (!artistMatched) return false;
  }

  const hasDuration =
    query.durationSec > 0 &&
    typeof candDurationSec === 'number' &&
    candDurationSec > 0;
  const durationDiff = hasDuration
    ? Math.abs(query.durationSec - candDurationSec)
    : Number.POSITIVE_INFINITY;

  if (hasDuration && durationDiff > MAX_DURATION_DIFF_SEC) {
    return false;
  }

  const titleMatch =
    qTitle === cTitle || cTitle.includes(qTitle) || qTitle.includes(cTitle);

  if (!titleMatch) {
    // Allow localized cross-script matches (e.g. YouTube "CLOSED NEBULA" vs Apple Music "くろーずど・ねびゅら")
    // only when artist matches AND duration matches tightly (<= 3s).
    const crossScriptOk =
      Boolean(options?.allowCrossScriptByArtistAndDuration) &&
      artistMatched &&
      durationDiff <= 3 &&
      isCrossScriptPair(qTitle, cTitle);
    if (!crossScriptOk) return false;
  }

  // Guard against remix/live/acoustic mismatch when one has it and the other doesn't.
  const qVer = versionTokens(query.title);
  const cVer = versionTokens(candTitle);
  for (const tag of [
    'live',
    'acoustic',
    'remix',
    'instrumental',
    'karaoke',
    'sped up',
    'slowed',
  ]) {
    if (qVer.has(tag) !== cVer.has(tag)) return false;
  }

  return true;
}

// ---- ISRC identification via BiniLyrics ----

async function identifyViaBini(
  query: LyricsQuery,
  http: SharedFetcher,
): Promise<BiniCandidate | null> {
  const params = new URLSearchParams({
    song: cleanQueryTitle(query.title),
    artist: cleanQueryArtist(query.artist),
  });
  if (query.album) params.set('album', query.album);
  if (query.durationSec > 0)
    params.set('duration', String(Math.round(query.durationSec)));

  const { text } = await http.getText(
    `https://lyrics-api.binimum.org/?${params.toString()}`,
    undefined,
    BINI_IDENTIFY_TIMEOUT_MS,
  );
  if (!text || isSuspiciousRawPayload(text)) return null;

  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object') return null;
    const obj = parsed as Record<string, unknown>;
    const results = Array.isArray(obj.results) ? obj.results : [];
    for (const item of results) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const trackName =
        typeof rec.track_name === 'string' ? rec.track_name : '';
      const artistName =
        typeof rec.artist_name === 'string' ? rec.artist_name : '';
      const dur = typeof rec.duration === 'number' ? rec.duration : 0;
      if (
        trackName &&
        !matchesTrackMeta(query, trackName, artistName, dur, {
          allowCrossScriptByArtistAndDuration: true,
        })
      )
        continue;

      const isrc =
        typeof rec.isrc === 'string' && rec.isrc.trim()
          ? rec.isrc.trim()
          : typeof rec.id === 'string' &&
              /^[A-Z]{2}[A-Z0-9]{10}$/i.test(rec.id.trim())
            ? rec.id.trim()
            : null;
      const lyricsUrl =
        typeof rec.lyricsUrl === 'string' ? rec.lyricsUrl.trim() : null;
      if (isrc || lyricsUrl) {
        return { isrc, lyricsUrl, trackName, artistName, durationSec: dur };
      }
    }
  } catch {
    return null;
  }
  return null;
}

// ---- Individual Verified Providers ----

interface ProviderOutput {
  result: LyricsResult | null;
  status: LyricsProviderStatus;
}

function finalizeOutcome(
  id: LyricsProviderId,
  label: string,
  t0: number,
  rawLines: ReturnType<typeof parseProviderPayload>,
  query: LyricsQuery,
  options?: { instrumental?: boolean; rejectReason?: string },
): ProviderOutput {
  const latencyMs = Math.round(performance.now() - t0);

  if (options?.instrumental) {
    return {
      result: {
        provider: id,
        providerLabel: label,
        timing: 'plain',
        lines: [],
        instrumental: true,
        latencyMs,
        cached: false,
      },
      status: {
        id,
        label,
        state: 'hit',
        timing: 'plain',
        reason: 'Instrumental track',
        latencyMs,
      },
    };
  }

  if (options?.rejectReason) {
    return {
      result: null,
      status: {
        id,
        label,
        state: 'rejected',
        reason: options.rejectReason,
        latencyMs,
      },
    };
  }

  if (!rawLines || rawLines.length === 0) {
    return {
      result: null,
      status: { id, label, state: 'miss', latencyMs },
    };
  }

  const validated = sanitizeAndValidateLines(rawLines, {
    title: cleanQueryTitle(query.title),
    artist: cleanQueryArtist(query.artist),
  });

  if (!validated.ok) {
    return {
      result: null,
      status: {
        id,
        label,
        state: 'rejected',
        reason: validated.reason ?? 'Failed content validation',
        latencyMs,
      },
    };
  }

  const timing: LyricsTimingKind = detectTiming(validated.lines);
  return {
    result: {
      provider: id,
      providerLabel: label,
      timing,
      lines: validated.lines,
      instrumental: false,
      latencyMs,
      cached: false,
    },
    status: { id, label, state: 'hit', timing, latencyMs },
  };
}

async function fetchLrcRed(
  query: LyricsQuery,
  http: SharedFetcher,
  bini: BiniCandidate | null,
): Promise<ProviderOutput> {
  const id: LyricsProviderId = 'lrc-red';
  const label = 'lrc.red';
  const t0 = performance.now();

  let isrc = bini?.isrc ?? null;
  if (!isrc) {
    const searchParams = new URLSearchParams({
      q: `${cleanQueryTitle(query.title)} ${cleanQueryArtist(query.artist)}`,
      limit: '5',
    });
    const searchRes = await http.getText(
      `https://lrc.red/search.json?${searchParams.toString()}`,
    );
    if (searchRes.text && !isSuspiciousRawPayload(searchRes.text)) {
      try {
        const json = JSON.parse(searchRes.text);
        const hits = Array.isArray((json as Record<string, unknown>)?.hits)
          ? ((json as Record<string, unknown>).hits as Record<
              string,
              unknown
            >[])
          : [];
        for (const hit of hits) {
          const hitTitle = typeof hit.title === 'string' ? hit.title : '';
          const hitArtist = typeof hit.artist === 'string' ? hit.artist : '';
          const hitDur =
            typeof hit.duration === 'number'
              ? hit.duration
              : typeof hit.durationMs === 'number'
                ? Math.round(hit.durationMs / 1000)
                : 0;
          if (
            typeof hit.isrc === 'string' &&
            matchesTrackMeta(query, hitTitle, hitArtist, hitDur)
          ) {
            isrc = hit.isrc;
            break;
          }
        }
      } catch {
        // Ignore malformed search JSON.
      }
    }
  }

  if (!isrc) {
    return finalizeOutcome(id, label, t0, null, query);
  }

  const doc = await http.getText(
    `https://lrc.red/s/${encodeURIComponent(isrc)}.ttml`,
  );
  if (!doc.text) return finalizeOutcome(id, label, t0, null, query);
  const suspicious = isSuspiciousRawPayload(doc.text);
  if (suspicious)
    return finalizeOutcome(id, label, t0, null, query, {
      rejectReason: suspicious,
    });
  return finalizeOutcome(id, label, t0, parseProviderPayload(doc.text), query);
}

async function fetchBini(
  query: LyricsQuery,
  http: SharedFetcher,
  bini: BiniCandidate | null,
): Promise<ProviderOutput> {
  const id: LyricsProviderId = 'bini';
  const label = 'BiniLyrics';
  const t0 = performance.now();

  if (!bini?.lyricsUrl) return finalizeOutcome(id, label, t0, null, query);
  const doc = await http.getText(bini.lyricsUrl);
  if (!doc.text) return finalizeOutcome(id, label, t0, null, query);
  const suspicious = isSuspiciousRawPayload(doc.text);
  if (suspicious)
    return finalizeOutcome(id, label, t0, null, query, {
      rejectReason: suspicious,
    });
  return finalizeOutcome(id, label, t0, parseProviderPayload(doc.text), query);
}

async function fetchBetterLyrics(
  query: LyricsQuery,
  http: SharedFetcher,
): Promise<ProviderOutput> {
  const id: LyricsProviderId = 'better-lyrics';
  const label = 'BetterLyrics';
  const t0 = performance.now();

  const params = new URLSearchParams({
    s: cleanQueryTitle(query.title),
    a: cleanQueryArtist(query.artist),
  });
  if (query.album) params.set('al', query.album);
  if (query.durationSec > 0)
    params.set('d', String(Math.round(query.durationSec)));

  const res = await http.getText(
    `https://lyrics-api.boidu.dev/getLyrics?${params.toString()}`,
  );
  if (!res.text) return finalizeOutcome(id, label, t0, null, query);
  const suspicious = isSuspiciousRawPayload(res.text);
  if (suspicious)
    return finalizeOutcome(id, label, t0, null, query, {
      rejectReason: suspicious,
    });
  return finalizeOutcome(id, label, t0, parseProviderPayload(res.text), query);
}

async function fetchLyricsPlus(
  query: LyricsQuery,
  http: SharedFetcher,
  bini: BiniCandidate | null,
): Promise<ProviderOutput> {
  const id: LyricsProviderId = 'lyrics-plus';
  const label = 'LyricsPlus';
  const t0 = performance.now();

  const params = new URLSearchParams({
    title: cleanQueryTitle(query.title),
    artist: cleanQueryArtist(query.artist),
    source: 'apple,lyricsplus,musixmatch,spotify,musixmatch-word',
  });
  if (query.album) params.set('album', query.album);
  if (query.durationSec > 0)
    params.set('duration', String(Math.round(query.durationSec)));
  if (bini?.isrc) params.set('isrc', bini.isrc);

  // Only query the live verified binimum.org mirror (prjktla.my.id returns HTTP 530 Cloudflare HTML).
  const res = await http.getText(
    `https://lyricsplus.binimum.org/v2/lyrics/get?${params.toString()}`,
  );
  if (!res.text) return finalizeOutcome(id, label, t0, null, query);
  const suspicious = isSuspiciousRawPayload(res.text);
  if (suspicious)
    return finalizeOutcome(id, label, t0, null, query, {
      rejectReason: suspicious,
    });

  try {
    const json = JSON.parse(res.text);
    const lines = parseLyricsPlusJson(json);
    if (lines.length > 0) return finalizeOutcome(id, label, t0, lines, query);
  } catch {
    // Fall back to generic payload parser.
  }
  return finalizeOutcome(id, label, t0, parseProviderPayload(res.text), query);
}

async function fetchUnison(
  query: LyricsQuery,
  http: SharedFetcher,
): Promise<ProviderOutput> {
  const id: LyricsProviderId = 'unison';
  const label = 'Unison';
  const t0 = performance.now();

  const params = new URLSearchParams({
    song: cleanQueryTitle(query.title),
    artist: cleanQueryArtist(query.artist),
  });
  if (query.album) params.set('album', query.album);
  if (query.durationSec > 0)
    params.set('duration', String(Math.round(query.durationSec)));
  if (query.videoId) params.set('videoId', query.videoId);

  const res = await http.getText(
    `https://unison.boidu.dev/lyrics?${params.toString()}`,
  );
  if (!res.text) return finalizeOutcome(id, label, t0, null, query);
  const suspicious = isSuspiciousRawPayload(res.text);
  if (suspicious)
    return finalizeOutcome(id, label, t0, null, query, {
      rejectReason: suspicious,
    });
  return finalizeOutcome(id, label, t0, parseProviderPayload(res.text), query);
}

async function fetchBetterLyricsQq(
  query: LyricsQuery,
  http: SharedFetcher,
): Promise<ProviderOutput> {
  const id: LyricsProviderId = 'better-lyrics-qq';
  const label = 'QQ Karaoke';
  const t0 = performance.now();

  const params = new URLSearchParams({
    s: cleanQueryTitle(query.title),
    a: cleanQueryArtist(query.artist),
  });
  if (query.album) params.set('al', query.album);
  if (query.durationSec > 0)
    params.set('d', String(Math.round(query.durationSec)));

  const res = await http.getText(
    `https://lyrics-api.boidu.dev/qq/getLyrics?${params.toString()}`,
  );
  if (!res.text) return finalizeOutcome(id, label, t0, null, query);
  const suspicious = isSuspiciousRawPayload(res.text);
  if (suspicious)
    return finalizeOutcome(id, label, t0, null, query, {
      rejectReason: suspicious,
    });
  return finalizeOutcome(id, label, t0, parseProviderPayload(res.text), query);
}

async function fetchYoutubeMusic(
  query: LyricsQuery,
  http: SharedFetcher,
): Promise<ProviderOutput> {
  const id: LyricsProviderId = 'youtube-music';
  const label = 'YouTube Music';
  const t0 = performance.now();

  if (!query.videoId) {
    return finalizeOutcome(id, label, t0, null, query);
  }

  const client = {
    clientName: 'ANDROID_MUSIC',
    clientVersion: '7.11.50',
    hl: 'en',
    gl: 'US',
  };

  const nextRes = await http.getText(
    'https://music.youtube.com/youtubei/v1/next?prettyPrint=false',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Origin': 'https://music.youtube.com',
      },
      body: JSON.stringify({ context: { client }, videoId: query.videoId }),
    },
  );
  if (!nextRes.text) return finalizeOutcome(id, label, t0, null, query);

  let browseId: string | null;
  try {
    browseId = findLyricsBrowseId(JSON.parse(nextRes.text));
  } catch {
    return finalizeOutcome(id, label, t0, null, query);
  }
  if (!browseId) return finalizeOutcome(id, label, t0, null, query);

  const browseRes = await http.getText(
    'https://music.youtube.com/youtubei/v1/browse?prettyPrint=false',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Origin': 'https://music.youtube.com',
      },
      body: JSON.stringify({ context: { client }, browseId }),
    },
  );
  if (!browseRes.text) return finalizeOutcome(id, label, t0, null, query);

  try {
    const browseJson = JSON.parse(browseRes.text);
    const timed = parseYoutubeTimedLyrics(browseJson);
    if (timed && timed.length > 0) {
      return finalizeOutcome(id, label, t0, timed, query);
    }
  } catch {
    return finalizeOutcome(id, label, t0, null, query);
  }

  return finalizeOutcome(id, label, t0, null, query);
}

async function fetchLrcLib(
  query: LyricsQuery,
  http: SharedFetcher,
): Promise<ProviderOutput> {
  const id: LyricsProviderId = 'lrclib';
  const label = 'LRCLIB';
  const t0 = performance.now();

  const title = cleanQueryTitle(query.title);
  const artist = cleanQueryArtist(query.artist);
  const getParams = new URLSearchParams({
    track_name: title,
    artist_name: artist,
  });
  if (query.album) getParams.set('album_name', query.album);
  if (query.durationSec > 0)
    getParams.set('duration', String(Math.round(query.durationSec)));

  let record: Record<string, unknown> | null = null;
  const direct = await http.getText(
    `https://lrclib.net/api/get?${getParams.toString()}`,
  );
  if (direct.text && !isSuspiciousRawPayload(direct.text)) {
    try {
      const parsed = JSON.parse(direct.text);
      if (parsed && typeof parsed === 'object' && !('statusCode' in parsed)) {
        record = parsed as Record<string, unknown>;
      }
    } catch {
      // Fall through to search.
    }
  }

  if (!record) {
    const searchParams = new URLSearchParams({
      track_name: title,
      artist_name: artist,
    });
    const search = await http.getText(
      `https://lrclib.net/api/search?${searchParams.toString()}`,
    );
    if (search.text && !isSuspiciousRawPayload(search.text)) {
      try {
        const list = JSON.parse(search.text);
        if (Array.isArray(list)) {
          for (const item of list) {
            if (!item || typeof item !== 'object') continue;
            const rec = item as Record<string, unknown>;
            const recTitle =
              typeof rec.trackName === 'string' ? rec.trackName : '';
            const recArtist =
              typeof rec.artistName === 'string' ? rec.artistName : '';
            const recDur = typeof rec.duration === 'number' ? rec.duration : 0;
            if (!matchesTrackMeta(query, recTitle, recArtist, recDur)) continue;
            if (
              typeof rec.syncedLyrics === 'string' &&
              rec.syncedLyrics.trim()
            ) {
              record = rec;
              break;
            }
            if (
              !record &&
              typeof rec.plainLyrics === 'string' &&
              rec.plainLyrics.trim()
            ) {
              record = rec;
            }
          }
        }
      } catch {
        // Ignore search errors.
      }
    }
  }

  if (!record) return finalizeOutcome(id, label, t0, null, query);
  if (record.instrumental === true) {
    return finalizeOutcome(id, label, t0, null, query, { instrumental: true });
  }

  const synced =
    typeof record.syncedLyrics === 'string' ? record.syncedLyrics.trim() : '';
  if (synced) {
    const parsed = parseLrc(synced);
    if (parsed.length > 0) return finalizeOutcome(id, label, t0, parsed, query);
  }
  const plain =
    typeof record.plainLyrics === 'string' ? record.plainLyrics.trim() : '';
  if (plain) {
    const parsed = plainLines(plain);
    if (parsed.length > 0) return finalizeOutcome(id, label, t0, parsed, query);
  }

  return finalizeOutcome(id, label, t0, null, query);
}

// ---- Priority Race & Selection (BitChord strategy) ----

const TIMING_RANK: Record<LyricsTimingKind, number> = {
  word: 3,
  line: 2,
  plain: 1,
};

export function selectBestResult(
  results: LyricsResult[],
  preferWordSync: boolean,
  preferredProvider?: LyricsProviderId | 'auto',
): LyricsResult | null {
  if (results.length === 0) return null;

  if (preferredProvider && preferredProvider !== 'auto') {
    const exact = results.find((r) => r.provider === preferredProvider);
    if (exact) return exact;
  }

  const priorityIndex = (id: LyricsProviderId) => {
    const idx = PROVIDER_CATALOG.findIndex((p) => p.id === id);
    return idx === -1 ? 999 : idx;
  };

  const vocalResults = results.filter(
    (r) => !r.instrumental && r.lines.length > 0,
  );
  if (vocalResults.length === 0) {
    return results.find((r) => r.instrumental) ?? null;
  }

  const sorted = [...vocalResults].sort((a, b) => {
    if (preferWordSync) {
      const rankDiff = TIMING_RANK[b.timing] - TIMING_RANK[a.timing];
      if (rankDiff !== 0) return rankDiff;
    } else {
      const aSynced = a.timing === 'plain' ? 0 : 1;
      const bSynced = b.timing === 'plain' ? 0 : 1;
      if (bSynced !== aSynced) return bSynced - aSynced;
    }
    return priorityIndex(a.provider) - priorityIndex(b.provider);
  });

  return sorted[0] ?? null;
}

function extractAlternateTitles(rawTitle: string): string[] {
  const cleaned = cleanQueryTitle(rawTitle);
  const parts = cleaned
    .split(/\s+(?:-|–|—|\/|\|)\s+/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 2);
  if (parts.length < 2) return [];
  return [...new Set(parts)].filter((p) => p !== cleaned);
}

async function runProviderPass(
  query: LyricsQuery,
  options: {
    fetcher: HttpFetch;
    enabledProviders: Record<LyricsProviderId, boolean>;
    preferWordSync: boolean;
    trackKey: string;
  },
): Promise<LyricsLookupResponse> {
  const http = new SharedFetcher(options.fetcher);
  const enabled = options.enabledProviders;

  // Step 1: Identify recording ISRC via BiniLyrics (2.5s cap) when any ISRC-aware source is enabled.
  const needsBini =
    enabled.bini || enabled['lrc-red'] || enabled['lyrics-plus'];
  const biniCandidate = needsBini ? await identifyViaBini(query, http) : null;

  // Step 2: Run all enabled providers concurrently (shared document URLs deduplicated by SharedFetcher).
  const jobs: Promise<ProviderOutput>[] = PROVIDER_CATALOG.map((meta) => {
    if (!enabled[meta.id]) {
      return Promise.resolve({
        result: null,
        status: {
          id: meta.id,
          label: meta.label,
          state: 'skipped',
          latencyMs: 0,
        },
      });
    }
    switch (meta.id) {
      case 'lrc-red':
        return fetchLrcRed(query, http, biniCandidate);
      case 'bini':
        return fetchBini(query, http, biniCandidate);
      case 'better-lyrics':
        return fetchBetterLyrics(query, http);
      case 'lyrics-plus':
        return fetchLyricsPlus(query, http, biniCandidate);
      case 'unison':
        return fetchUnison(query, http);
      case 'better-lyrics-qq':
        return fetchBetterLyricsQq(query, http);
      case 'youtube-music':
        return fetchYoutubeMusic(query, http);
      case 'lrclib':
        return fetchLrcLib(query, http);
    }
  });

  const outcomes = await Promise.all(jobs);
  const statuses = outcomes.map((o) => o.status);

  // Deduplicate identical lyric payloads when BiniLyrics and lrc.red point to the exact same TTML URL.
  const results: LyricsResult[] = [];
  const seenSignatures = new Set<string>();
  for (const outcome of outcomes) {
    if (!outcome.result) continue;
    if (outcome.result.instrumental) {
      results.push(outcome.result);
      continue;
    }
    const sig = `${outcome.result.timing}:${outcome.result.lines.length}:${outcome.result.lines[0]?.text ?? ''}:${outcome.result.lines.at(-1)?.text ?? ''}`;
    if (outcome.result.provider === 'bini' && seenSignatures.has(sig)) {
      // Keep status as hit, avoid duplicate identical tab entry next to lrc.red.
      continue;
    }
    seenSignatures.add(sig);
    results.push(outcome.result);
  }

  const selected = selectBestResult(
    results,
    options.preferWordSync,
    query.preferredProvider,
  );
  return {
    selected,
    results,
    statuses,
    trackKey: options.trackKey,
  };
}

export async function lookupAllProviders(
  query: LyricsQuery,
  options: {
    fetcher: HttpFetch;
    enabledProviders: Record<LyricsProviderId, boolean>;
    preferWordSync: boolean;
    trackKey: string;
  },
): Promise<LyricsLookupResponse> {
  const primary = await runProviderPass(query, options);
  if (primary.results.length > 0) return primary;

  // Best-effort retry for bilingual dual titles (e.g. "くろーずど・ねびゅら - CLOSED NEBULA")
  const alternates = extractAlternateTitles(query.title);
  for (const altTitle of alternates) {
    const retry = await runProviderPass(
      { ...query, title: altTitle, videoId: undefined },
      options,
    );
    if (retry.results.length > 0) return retry;
  }

  return primary;
}
