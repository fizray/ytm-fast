export type LyricsProviderId =
  | 'lrc-red'
  | 'bini'
  | 'better-lyrics'
  | 'lyrics-plus'
  | 'unison'
  | 'better-lyrics-qq'
  | 'youtube-music'
  | 'lrclib';

export type LyricsTimingKind = 'word' | 'line' | 'plain';

export type LineAlignment = 'start' | 'end';

export interface LyricSyllable {
  startMs: number;
  endMs: number;
  startChar: number;
  endChar: number;
}

export interface LyricWord {
  startMs: number;
  endMs: number;
  text: string;
  syllables: LyricSyllable[];
}

export interface LyricLine {
  timeMs: number;
  text: string;
  words: LyricWord[];
  sungUntilMs: number | null;
  background: LyricLine | null;
  alignment: LineAlignment;
}

export interface LyricsResult {
  provider: LyricsProviderId;
  providerLabel: string;
  timing: LyricsTimingKind;
  lines: LyricLine[];
  instrumental: boolean;
  latencyMs: number;
  cached: boolean;
}

export interface LyricsProviderStatus {
  id: LyricsProviderId;
  label: string;
  state: 'hit' | 'miss' | 'error' | 'rejected' | 'skipped';
  timing?: LyricsTimingKind;
  reason?: string;
  latencyMs: number;
}

export interface LyricsLookupResponse {
  selected: LyricsResult | null;
  results: LyricsResult[];
  statuses: LyricsProviderStatus[];
  trackKey: string;
}

export interface LyricsQuery {
  title: string;
  artist: string;
  album?: string;
  durationSec: number;
  videoId?: string;
  preferredProvider?: LyricsProviderId | 'auto';
  forceRefresh?: boolean;
}

export interface SyncedLyricsPluginConfig {
  enabled: boolean;
  preferWordSync: boolean;
  autoScroll: boolean;
  showBackgroundVocals: boolean;
  showDuetAlignment: boolean;
  showProviderBar: boolean;
  enabledProviders: Record<LyricsProviderId, boolean>;
}

export interface ProviderMeta {
  id: LyricsProviderId;
  label: string;
  wordCapable: boolean;
}

export const PROVIDER_CATALOG: readonly ProviderMeta[] = [
  { id: 'lrc-red', label: 'lrc.red', wordCapable: true },
  { id: 'bini', label: 'BiniLyrics', wordCapable: true },
  { id: 'better-lyrics', label: 'BetterLyrics', wordCapable: true },
  { id: 'lyrics-plus', label: 'LyricsPlus', wordCapable: true },
  { id: 'unison', label: 'Unison', wordCapable: true },
  { id: 'better-lyrics-qq', label: 'QQ Karaoke', wordCapable: true },
  { id: 'youtube-music', label: 'YouTube Music', wordCapable: false },
  { id: 'lrclib', label: 'LRCLIB', wordCapable: false },
];

export const DEFAULT_ENABLED_PROVIDERS: Record<LyricsProviderId, boolean> = {
  'lrc-red': true,
  'bini': true,
  'better-lyrics': true,
  'lyrics-plus': true,
  'unison': true,
  'better-lyrics-qq': true,
  'youtube-music': true,
  'lrclib': true,
};

export const DEFAULT_CONFIG: SyncedLyricsPluginConfig = {
  enabled: true,
  preferWordSync: true,
  autoScroll: true,
  showBackgroundVocals: true,
  showDuetAlignment: true,
  showProviderBar: true,
  enabledProviders: { ...DEFAULT_ENABLED_PROVIDERS },
};
