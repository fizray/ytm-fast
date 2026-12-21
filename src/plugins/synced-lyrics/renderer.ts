import { createRenderer } from '@/utils';

import { LyricClock, resolvePlayheadMs } from './clock';
import { endMs } from './model';
import {
  DEFAULT_CONFIG,
  type LyricLine,
  type LyricWord,
  type LyricsLookupResponse,
  type LyricsQuery,
  type LyricsResult,
  type SyncedLyricsPluginConfig,
} from './types';

import type { SongInfo } from '@/providers/song-info';
import type { RendererContext } from '@/types/contexts';
import type { MusicPlayer } from '@/types/music-player';

const TAB_HEADER_SELECTOR = '#tabsContent > .tab-header:nth-of-type(2)';
const TAB_RENDERER_SELECTOR =
  '#tab-renderer[page-type="MUSIC_PAGE_TYPE_TRACK_LYRICS"]';
const ROOT_ID = 'peard-synced-lyrics';
const ACTIVE_CLASS = 'peard-lyrics-active';
const VISIBLE_CLASS = 'peard-lyrics-visible';

interface RenderedSpan {
  el: HTMLSpanElement;
  startMs: number;
  endMs: number;
  lastState: -1 | 0 | 1 | 2;
  lastPct: number;
}

interface RenderedRow {
  el: HTMLDivElement;
  line: LyricLine;
  endTimeMs: number;
  isGap: boolean;
  spans: RenderedSpan[];
  bgSpans: RenderedSpan[];
  dotEl: HTMLDivElement | null;
  state: 'past' | 'active' | 'upcoming';
}

let ctxRef: RendererContext<SyncedLyricsPluginConfig> | null = null;
let playerApiRef: MusicPlayer | null = null;
let config: SyncedLyricsPluginConfig = { ...DEFAULT_CONFIG };

const clock = new LyricClock();
let rafId: number | null = null;
let sampleTimer: ReturnType<typeof setInterval> | null = null;
let tabObserver: MutationObserver | null = null;
let pageTypeObserver: MutationObserver | null = null;
let playerPageObserver: MutationObserver | null = null;
let bodyObserver: MutationObserver | null = null;
let observedHeader: HTMLElement | null = null;
let observedTabRenderer: HTMLElement | null = null;
let observedPlayerPage: HTMLElement | null = null;
let revealTimer: ReturnType<typeof setTimeout> | null = null;
let wasPaneVisible = false;

let rootEl: HTMLDivElement | null = null;
let headerBarEl: HTMLDivElement | null = null;
let listEl: HTMLDivElement | null = null;
let syncBtnEl: HTMLButtonElement | null = null;

let isTabVisible = false;
let isLoading = false;
let currentTrackKey = '';
let currentQuery: LyricsQuery | null = null;
let currentResponse: LyricsLookupResponse | null = null;
let activeResult: LyricsResult | null = null;
let lookupSeq = 0;

let renderedRows: RenderedRow[] = [];
let lastScrolledRowIdx = -1;
let userScrollUntilMs = 0;
let savedTabScrollTop = 0;
let tabIndexBeforeLyrics = 0;

let boundVideo: HTMLVideoElement | null = null;
let videoPlayHandler: (() => void) | null = null;
let videoPauseHandler: (() => void) | null = null;
let videoSeekedHandler: (() => void) | null = null;
let videoDataChangeHandler: (() => void) | null = null;
let visibilityChangeHandler: (() => void) | null = null;

function getVideo(): HTMLVideoElement | null {
  return document.querySelector<HTMLVideoElement>('video');
}

function getPlayheadMs(): number {
  const video = getVideo();
  const videoSec =
    video && Number.isFinite(video.currentTime) ? video.currentTime : null;
  const videoDurationSec =
    video && Number.isFinite(video.duration) ? video.duration : null;
  const rawApiSec = playerApiRef?.getCurrentTime?.() ?? null;
  const rawApiDur = playerApiRef?.getDuration?.() ?? null;
  const apiDurationSec =
    rawApiDur !== null && Number.isFinite(rawApiDur) && rawApiDur > 0
      ? rawApiDur
      : currentQuery?.durationSec && currentQuery.durationSec > 0
        ? currentQuery.durationSec
        : null;
  const apiState = playerApiRef?.getPlayerState?.() ?? null;

  return resolvePlayheadMs({
    videoSec,
    videoDurationSec,
    apiSec: rawApiSec,
    apiDurationSec,
    apiState,
  });
}

function isMediaPlaying(): boolean {
  const video = getVideo();
  if (video) return !video.paused && !video.ended && video.readyState >= 2;
  return playerApiRef?.getPlayerState?.() === 1;
}

function seekToMs(ms: number): void {
  const targetSec = Math.max(0, ms / 1000);
  if (playerApiRef?.seekTo) {
    playerApiRef.seekTo(targetSec);
  } else {
    const video = getVideo();
    if (video) video.currentTime = targetSec;
  }
  clock.seek(ms);
  userScrollUntilMs = 0;
  updateSyncPill();
  paintFrame(ms);
}

function bindVideoListeners(): void {
  const video = getVideo();
  if (!video || video === boundVideo) return;
  unbindVideoListeners();

  boundVideo = video;
  videoPlayHandler = () => {
    clock.setPlaying(true, getPlayheadMs());
    ensureRafLoop();
  };
  videoPauseHandler = () => {
    clock.setPlaying(false, getPlayheadMs());
    paintFrame(clock.currentMs);
    stopRafLoop();
  };
  videoSeekedHandler = () => {
    const ms = getPlayheadMs();
    clock.seek(ms);
    paintFrame(ms);
  };

  video.addEventListener('play', videoPlayHandler, { passive: true });
  video.addEventListener('playing', videoPlayHandler, { passive: true });
  video.addEventListener('pause', videoPauseHandler, { passive: true });
  video.addEventListener('ended', videoPauseHandler, { passive: true });
  video.addEventListener('seeked', videoSeekedHandler, { passive: true });

  clock.reset(getPlayheadMs());
  clock.setPlaying(isMediaPlaying(), getPlayheadMs());
}

function unbindVideoListeners(): void {
  if (!boundVideo) return;
  if (videoPlayHandler) {
    boundVideo.removeEventListener('play', videoPlayHandler);
    boundVideo.removeEventListener('playing', videoPlayHandler);
  }
  if (videoPauseHandler) {
    boundVideo.removeEventListener('pause', videoPauseHandler);
    boundVideo.removeEventListener('ended', videoPauseHandler);
  }
  if (videoSeekedHandler) {
    boundVideo.removeEventListener('seeked', videoSeekedHandler);
  }
  boundVideo = null;
  videoPlayHandler = null;
  videoPauseHandler = null;
  videoSeekedHandler = null;
}

function isLyricsPaneVisible(): boolean {
  if (document.hidden || !isTabVisible || !rootEl || !rootEl.isConnected) {
    return false;
  }
  const playerPage =
    observedPlayerPage ??
    document.querySelector<HTMLElement>('ytmusic-player-page');
  if (playerPage) {
    if (!playerPage.hasAttribute('player-page-open')) return false;
    if (playerPage.getAttribute('player-ui-state') === 'MINIPLAYER') {
      return false;
    }
    if (getComputedStyle(playerPage).visibility === 'hidden') return false;
  }
  const rect = rootEl.getBoundingClientRect();
  if (rect.height <= 0 || rect.width <= 0) return false;
  if (rect.top >= window.innerHeight - 40 || rect.bottom <= 0) return false;
  return true;
}

function stopRafLoop(): void {
  if (rafId !== null) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
}

function ensureRafLoop(): void {
  if (!isLyricsPaneVisible()) return;
  if (rafId !== null) return;
  if (!activeResult || activeResult.timing === 'plain') return;
  if (!clock.isPlaying) return;

  const step = (now: number) => {
    rafId = null;
    if (
      !isLyricsPaneVisible() ||
      !activeResult ||
      activeResult.timing === 'plain'
    )
      return;
    const ms = clock.tick(now);
    paintFrame(ms);
    if (clock.isPlaying) {
      rafId = requestAnimationFrame(step);
    }
  };
  rafId = requestAnimationFrame(step);
}

// ---- Span & Line Rendering ----

function buildWordElements(
  words: LyricWord[],
  parent: HTMLElement,
  targetSpans: RenderedSpan[],
): void {
  const unspaced =
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (i > 0) {
      const prev = words[i - 1].text;
      const needsSpace = !(unspaced.test(prev) && unspaced.test(word.text));
      if (needsSpace) {
        parent.appendChild(document.createTextNode(' '));
      }
    }

    const wordEl = document.createElement('span');
    wordEl.className = 'pl-word';
    wordEl.addEventListener('click', (ev) => {
      ev.stopPropagation();
      seekToMs(word.startMs);
    });

    if (word.syllables.length > 1) {
      for (const syl of word.syllables) {
        const piece = word.text.slice(syl.startChar, syl.endChar);
        if (!piece) continue;
        const sylEl = document.createElement('span');
        sylEl.className = 'pl-syl';
        sylEl.textContent = piece;
        wordEl.appendChild(sylEl);
        targetSpans.push({
          el: sylEl,
          startMs: syl.startMs,
          endMs: Math.max(syl.endMs, syl.startMs + 40),
          lastState: -1,
          lastPct: -1,
        });
      }
    } else {
      wordEl.textContent = word.text;
      wordEl.classList.add('pl-syl');
      targetSpans.push({
        el: wordEl,
        startMs: word.startMs,
        endMs: Math.max(word.endMs, word.startMs + 40),
        lastState: -1,
        lastPct: -1,
      });
    }

    parent.appendChild(wordEl);
  }
}

function updateSpanProgress(spans: RenderedSpan[], nowMs: number): void {
  for (const span of spans) {
    if (nowMs < span.startMs) {
      if (span.lastState !== 0) {
        span.lastState = 0;
        span.lastPct = 0;
        span.el.classList.remove('is-singing', 'is-sung');
        span.el.style.setProperty('--pl-p', '0%');
      }
      continue;
    }

    if (nowMs >= span.endMs) {
      if (span.lastState !== 2) {
        span.lastState = 2;
        span.lastPct = 100;
        span.el.classList.remove('is-singing');
        span.el.classList.add('is-sung');
        span.el.style.setProperty('--pl-p', '100%');
      }
      continue;
    }

    const spanDur = Math.max(1, span.endMs - span.startMs);
    const pct = Math.min(
      100,
      Math.max(0, ((nowMs - span.startMs) / spanDur) * 100),
    );
    if (span.lastState !== 1) {
      span.lastState = 1;
      span.el.classList.remove('is-sung');
      span.el.classList.add('is-singing');
    }
    if (Math.abs(pct - span.lastPct) >= 0.4) {
      span.lastPct = pct;
      span.el.style.setProperty('--pl-p', `${pct.toFixed(1)}%`);
    }
  }
}

function getSelectedTabIndex(): number {
  const headers = document.querySelectorAll<HTMLElement>(
    '#tabsContent > .tab-header',
  );
  for (let i = 0; i < headers.length; i++) {
    if (headers[i].getAttribute('aria-selected') === 'true') return i;
  }
  return -1;
}

function scrollRowIntoView(rowEl: HTMLDivElement, instant = false): boolean {
  if (!config.autoScroll) return false;
  if (!instant && performance.now() < userScrollUntilMs) return false;
  if (!isLyricsPaneVisible()) return false;

  const scroller = rootEl;
  if (!scroller) return false;

  const scrollerRect = scroller.getBoundingClientRect();
  if (scrollerRect.height <= 0) return false;

  const rowRect = rowEl.getBoundingClientRect();
  const desiredOffset = scrollerRect.height * 0.36;
  const delta = rowRect.top - scrollerRect.top - desiredOffset;
  if (Math.abs(delta) < 12) return true;

  scroller.scrollTo({
    top: Math.max(0, scroller.scrollTop + delta),
    behavior: instant ? 'instant' : 'smooth',
  });
  return true;
}

function updateSyncPill(): void {
  if (!syncBtnEl) return;
  const paused =
    performance.now() < userScrollUntilMs &&
    Boolean(activeResult && activeResult.timing !== 'plain');
  syncBtnEl.classList.toggle('is-visible', paused);
}

function paintFrame(nowMs: number, forceInstantScroll = false): void {
  if (
    !activeResult ||
    activeResult.timing === 'plain' ||
    renderedRows.length === 0
  ) {
    return;
  }

  updateSyncPill();

  let firstActiveIdx = -1;
  for (let i = 0; i < renderedRows.length; i++) {
    const row = renderedRows[i];
    const start = row.line.timeMs;
    const finish = row.endTimeMs;

    let nextState: 'past' | 'active' | 'upcoming';
    if (nowMs < start) {
      nextState = 'upcoming';
    } else if (nowMs < finish) {
      nextState = 'active';
    } else {
      nextState = 'past';
    }

    if (nextState === 'active' && firstActiveIdx === -1) {
      firstActiveIdx = i;
    }

    if (nextState !== row.state) {
      row.state = nextState;
      row.el.classList.toggle('is-active', nextState === 'active');
      row.el.classList.toggle('is-past', nextState === 'past');
      row.el.classList.toggle('is-upcoming', nextState === 'upcoming');
    }

    if (row.isGap && row.dotEl) {
      if (nextState === 'active') {
        const dur = Math.max(1, finish - start);
        const prog = Math.min(1, Math.max(0, (nowMs - start) / dur));
        row.dotEl.style.setProperty('--pl-gap', prog.toFixed(3));
      } else {
        row.dotEl.style.setProperty(
          '--pl-gap',
          nextState === 'past' ? '1' : '0',
        );
      }
      continue;
    }

    if (row.spans.length > 0) {
      if (nextState === 'active') {
        updateSpanProgress(row.spans, nowMs);
      } else if (nextState === 'past') {
        updateSpanProgress(row.spans, Number.POSITIVE_INFINITY);
      } else {
        updateSpanProgress(row.spans, -1);
      }
    }

    if (row.bgSpans.length > 0) {
      const bgStart = row.line.background?.timeMs ?? start;
      const bgEnd = row.line.background
        ? (endMs(row.line.background) ?? finish)
        : finish;
      if (nowMs >= bgStart && nowMs <= bgEnd + 150) {
        updateSpanProgress(row.bgSpans, nowMs);
      } else if (nowMs > bgEnd + 150) {
        updateSpanProgress(row.bgSpans, Number.POSITIVE_INFINITY);
      } else {
        updateSpanProgress(row.bgSpans, -1);
      }
    }
  }

  if (
    firstActiveIdx !== -1 &&
    (forceInstantScroll || firstActiveIdx !== lastScrolledRowIdx)
  ) {
    if (
      scrollRowIntoView(renderedRows[firstActiveIdx].el, forceInstantScroll)
    ) {
      lastScrolledRowIdx = firstActiveIdx;
    }
  }
}

// ---- Provider Bar & Lyrics DOM Construction ----

function timingBadgeText(timing: LyricsResult['timing']): string {
  switch (timing) {
    case 'word':
      return 'WORD SYNC';
    case 'line':
      return 'LINE SYNC';
    case 'plain':
      return 'PLAIN';
  }
}

function renderProviderBar(loading: boolean): void {
  if (!headerBarEl) return;
  headerBarEl.textContent = '';
  headerBarEl.style.display = config.showProviderBar ? 'flex' : 'none';
  if (!config.showProviderBar) return;

  const pills = document.createElement('div');
  pills.className = 'pl-providers';

  if (loading) {
    const pill = document.createElement('span');
    pill.className = 'pl-pill is-loading';
    pill.textContent = 'Searching verified providers...';
    pills.appendChild(pill);
  } else if (currentResponse && currentResponse.results.length > 0) {
    for (const res of currentResponse.results) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pl-pill';
      if (activeResult?.provider === res.provider) {
        btn.classList.add('is-selected');
      }

      const labelSpan = document.createElement('span');
      labelSpan.textContent = res.providerLabel;
      btn.appendChild(labelSpan);

      const badge = document.createElement('span');
      badge.className = `pl-badge pl-badge-${res.timing}`;
      badge.textContent = res.instrumental
        ? 'INST'
        : res.timing === 'word'
          ? 'W'
          : res.timing === 'line'
            ? 'L'
            : 'P';
      btn.appendChild(badge);

      btn.title = res.instrumental
        ? `${res.providerLabel} (Instrumental)`
        : `${res.providerLabel} • ${timingBadgeText(res.timing)} • ${res.latencyMs}ms`;

      btn.addEventListener('click', () => {
        activeResult = res;
        renderLyricsContent();
      });

      pills.appendChild(btn);
    }
  } else {
    const miss = document.createElement('span');
    miss.className = 'pl-pill is-muted';
    miss.textContent = 'No synced lyrics found';
    pills.appendChild(miss);
  }

  headerBarEl.appendChild(pills);

  const actions = document.createElement('div');
  actions.className = 'pl-actions';

  const refreshBtn = document.createElement('button');
  refreshBtn.type = 'button';
  refreshBtn.className = 'pl-icon-btn';
  refreshBtn.title = 'Refresh lyrics (bypass cache)';
  refreshBtn.textContent = '↻';
  refreshBtn.addEventListener('click', () => {
    if (currentQuery) {
      fetchLyricsForQuery({ ...currentQuery, forceRefresh: true }).catch(
        () => {},
      );
    }
  });
  actions.appendChild(refreshBtn);

  headerBarEl.appendChild(actions);
}

function setNativeLyricsHidden(hidden: boolean): void {
  const showOverlay = isTabVisible && (hidden || isLoading);
  const hideNative = isTabVisible && (hidden || isLoading);
  for (const el of document.querySelectorAll<HTMLElement>('#tab-renderer')) {
    const isLyricsPane =
      el.getAttribute('page-type') === 'MUSIC_PAGE_TYPE_TRACK_LYRICS';
    el.classList.toggle(VISIBLE_CLASS, showOverlay && isLyricsPane);
    el.classList.toggle(ACTIVE_CLASS, hideNative && isLyricsPane);
  }
}

function renderLyricsContent(): void {
  if (!listEl) return;
  listEl.textContent = '';
  renderedRows = [];
  lastScrolledRowIdx = -1;
  renderProviderBar(false);

  if (!activeResult) {
    setNativeLyricsHidden(false);
    stopRafLoop();
    return;
  }

  setNativeLyricsHidden(true);

  if (activeResult.instrumental) {
    const inst = document.createElement('div');
    inst.className = 'pl-empty';
    inst.textContent = 'Instrumental track';
    listEl.appendChild(inst);
    stopRafLoop();
    return;
  }

  const lines = activeResult.lines;
  const isSynced = activeResult.timing !== 'plain';
  listEl.classList.toggle('is-plain', !isSynced);
  listEl.classList.toggle('is-word-sync', activeResult.timing === 'word');

  const frag = document.createDocumentFragment();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const nextLine = lines[i + 1];
    const isGap = !line.text.trim();

    const computedEnd =
      endMs(line) ?? (nextLine ? nextLine.timeMs : line.timeMs + 6000);
    const effectiveEnd = nextLine
      ? Math.max(computedEnd, Math.min(nextLine.timeMs, computedEnd + 250))
      : computedEnd;

    const rowEl = document.createElement('div');
    rowEl.className = 'pl-line is-upcoming';
    if (config.showDuetAlignment && line.alignment === 'end') {
      rowEl.classList.add('is-duet-end');
    }

    const spans: RenderedSpan[] = [];
    const bgSpans: RenderedSpan[] = [];
    let dotEl: HTMLDivElement | null = null;

    if (isGap) {
      rowEl.classList.add('is-gap');
      dotEl = document.createElement('div');
      dotEl.className = 'pl-dots';
      for (let d = 0; d < 3; d++) {
        const dot = document.createElement('span');
        dot.className = 'pl-dot';
        dotEl.appendChild(dot);
      }
      rowEl.appendChild(dotEl);
    } else {
      const mainEl = document.createElement('div');
      mainEl.className = 'pl-main';

      if (line.words.length > 0 && isSynced) {
        buildWordElements(line.words, mainEl, spans);
      } else {
        mainEl.textContent = line.text;
      }

      rowEl.appendChild(mainEl);

      if (
        config.showBackgroundVocals &&
        line.background &&
        line.background.text
      ) {
        const bgEl = document.createElement('div');
        bgEl.className = 'pl-bg';
        if (line.background.words.length > 0 && isSynced) {
          buildWordElements(line.background.words, bgEl, bgSpans);
        } else {
          bgEl.textContent = line.background.text;
        }
        rowEl.appendChild(bgEl);
      }

      if (isSynced) {
        rowEl.addEventListener('click', () => {
          seekToMs(line.timeMs);
        });
      }
    }

    frag.appendChild(rowEl);
    renderedRows.push({
      el: rowEl,
      line,
      endTimeMs: effectiveEnd,
      isGap,
      spans,
      bgSpans,
      dotEl,
      state: 'upcoming',
    });
  }

  listEl.appendChild(frag);

  if (isSynced) {
    bindVideoListeners();
    const nowMs = getPlayheadMs();
    const playing = isMediaPlaying();
    clock.seek(nowMs);
    clock.setPlaying(playing, nowMs);
    paintFrame(nowMs);
    ensureRafLoop();
  } else {
    stopRafLoop();
  }
}

function renderLoading(): void {
  if (!listEl) return;
  setNativeLyricsHidden(false);
  renderProviderBar(true);
  listEl.textContent = '';
  const skeleton = document.createElement('div');
  skeleton.className = 'pl-loading';
  for (let i = 0; i < 6; i++) {
    const bar = document.createElement('div');
    bar.className = 'pl-skeleton-line';
    const widthPct = 55 + ((i * 17) % 35);
    bar.style.width = `${widthPct}%`;
    skeleton.appendChild(bar);
  }
  listEl.appendChild(skeleton);
}

// ---- Container Mounting & Tab Wiring ----

function ensureContainerMounted(): boolean {
  const tabRenderer = document.querySelector<HTMLElement>(
    TAB_RENDERER_SELECTOR,
  );
  if (!tabRenderer) return false;

  const existing = tabRenderer.querySelector<HTMLDivElement>(`#${ROOT_ID}`);
  if (existing && existing === rootEl) return true;

  rootEl?.remove();
  const container = document.createElement('div');
  container.id = ROOT_ID;

  headerBarEl = document.createElement('div');
  headerBarEl.className = 'pl-header';

  listEl = document.createElement('div');
  listEl.className = 'pl-list';

  syncBtnEl = document.createElement('button');
  syncBtnEl.type = 'button';
  syncBtnEl.className = 'pl-sync-btn';
  syncBtnEl.textContent = 'Sync';
  syncBtnEl.addEventListener('click', () => {
    userScrollUntilMs = 0;
    lastScrolledRowIdx = -1;
    updateSyncPill();
    paintFrame(clock.currentMs);
  });

  container.appendChild(headerBarEl);
  container.appendChild(listEl);
  container.appendChild(syncBtnEl);

  const pauseAutoScroll = () => {
    userScrollUntilMs = performance.now() + 4500;
    updateSyncPill();
  };
  container.addEventListener('wheel', pauseAutoScroll, { passive: true });
  container.addEventListener('touchstart', pauseAutoScroll, {
    passive: true,
  });

  tabRenderer.appendChild(container);
  rootEl = container;
  attachPageTypeObserver();

  if (currentResponse) {
    renderLyricsContent();
  } else if (currentQuery) {
    renderLoading();
  }

  return true;
}

function updateTabVisibility(visible: boolean): void {
  const wasVisible = isTabVisible;
  const tabRenderer = document.querySelector<HTMLElement>('#tab-renderer');

  if (visible && !wasVisible && tabRenderer) {
    savedTabScrollTop = tabRenderer.scrollTop;
  }

  isTabVisible = visible;
  if (visible) {
    if (ensureContainerMounted()) {
      setNativeLyricsHidden(Boolean(activeResult));
      if (tabRenderer) tabRenderer.scrollTop = 0;
      bindVideoListeners();
      clock.sample(getPlayheadMs(), isMediaPlaying());
      lastScrolledRowIdx = -1;
      paintFrame(clock.currentMs);
      ensureRafLoop();
    }
  } else {
    setNativeLyricsHidden(false);
    syncBtnEl?.classList.remove('is-visible');
    stopRafLoop();
    if (wasVisible && tabRenderer) {
      const currentIdx = getSelectedTabIndex();
      tabRenderer.scrollTop =
        currentIdx === tabIndexBeforeLyrics ? savedTabScrollTop : 0;
    } else if (!visible) {
      const currentIdx = getSelectedTabIndex();
      if (currentIdx !== -1 && currentIdx !== 1) {
        tabIndexBeforeLyrics = currentIdx;
      }
    }
  }
}

function syncLyricsOnReveal(scheduleFollowUp = false): void {
  if (revealTimer !== null) {
    clearTimeout(revealTimer);
    revealTimer = null;
  }

  if (document.hidden || !isTabVisible) {
    wasPaneVisible = false;
    stopRafLoop();
    return;
  }

  if (!rootEl?.isConnected) {
    ensureContainerMounted();
  }

  const paneVisible = isLyricsPaneVisible();
  if (!paneVisible) {
    wasPaneVisible = false;
    stopRafLoop();
    if (scheduleFollowUp) {
      revealTimer = setTimeout(() => {
        revealTimer = null;
        syncLyricsOnReveal(false);
      }, 150);
    }
    return;
  }

  wasPaneVisible = true;
  if (!activeResult || activeResult.timing === 'plain') {
    return;
  }

  bindVideoListeners();
  const playing = isMediaPlaying();
  const ms = getPlayheadMs();
  clock.seek(ms);
  clock.setPlaying(playing, ms);
  lastScrolledRowIdx = -1;
  userScrollUntilMs = 0;
  paintFrame(ms, true);
  if (playing) {
    ensureRafLoop();
  }

  if (scheduleFollowUp) {
    revealTimer = setTimeout(() => {
      revealTimer = null;
      if (
        !isLyricsPaneVisible() ||
        !activeResult ||
        activeResult.timing === 'plain'
      ) {
        return;
      }
      clock.sample(getPlayheadMs(), isMediaPlaying());
      paintFrame(clock.currentMs, true);
    }, 150);
  }
}

function attachPlayerPageObserver(): void {
  const playerPage = document.querySelector<HTMLElement>('ytmusic-player-page');
  if (!playerPage || observedPlayerPage === playerPage) return;
  playerPageObserver?.disconnect();
  observedPlayerPage = playerPage;
  playerPageObserver = new MutationObserver(() => {
    const visible = isLyricsPaneVisible();
    if (!visible) {
      if (wasPaneVisible) {
        wasPaneVisible = false;
        stopRafLoop();
      }
      if (
        !document.hidden &&
        isTabVisible &&
        playerPage.hasAttribute('player-page-open')
      ) {
        syncLyricsOnReveal(true);
      }
      return;
    }
    if (!wasPaneVisible) {
      syncLyricsOnReveal(true);
    }
  });
  playerPageObserver.observe(playerPage, {
    attributes: true,
    attributeFilter: [
      'player-page-open',
      'player-ui-state',
      'player-page-ui-state',
      'style',
    ],
  });
}

function attachPageTypeObserver(): void {
  attachPlayerPageObserver();
  const tabRenderer = document.querySelector<HTMLElement>('#tab-renderer');
  if (!tabRenderer || observedTabRenderer === tabRenderer) return;
  pageTypeObserver?.disconnect();
  observedTabRenderer = tabRenderer;
  pageTypeObserver = new MutationObserver(() => {
    const isLyricsPane =
      tabRenderer.getAttribute('page-type') === 'MUSIC_PAGE_TYPE_TRACK_LYRICS';
    const headerSelected =
      observedHeader?.getAttribute('aria-selected') === 'true';
    updateTabVisibility(isLyricsPane && headerSelected);
  });
  pageTypeObserver.observe(tabRenderer, {
    attributes: true,
    attributeFilter: ['page-type'],
  });
}

function attachTabObserver(): void {
  attachPageTypeObserver();
  const header = document.querySelector<HTMLElement>(TAB_HEADER_SELECTOR);
  if (!header) return;

  header.removeAttribute('disabled');
  if (observedHeader === header) {
    updateTabVisibility(header.getAttribute('aria-selected') === 'true');
    return;
  }

  tabObserver?.disconnect();
  observedHeader = header;
  tabObserver = new MutationObserver((mutations) => {
    for (const m of mutations) {
      if (m.attributeName === 'disabled') {
        header.removeAttribute('disabled');
      } else if (m.attributeName === 'aria-selected') {
        updateTabVisibility(header.getAttribute('aria-selected') === 'true');
      }
    }
  });
  tabObserver.observe(header, {
    attributes: true,
    attributeFilter: ['disabled', 'aria-selected'],
  });
  updateTabVisibility(header.getAttribute('aria-selected') === 'true');
}

// ---- Lyrics Fetching ----

async function fetchLyricsForQuery(query: LyricsQuery): Promise<void> {
  if (!ctxRef) return;
  const seq = ++lookupSeq;
  currentQuery = query;
  isLoading = true;

  if (isTabVisible) {
    ensureContainerMounted();
    renderLoading();
  }

  try {
    const response = (await ctxRef.ipc.invoke(
      'peard:lyrics:lookup',
      query,
    )) as LyricsLookupResponse;

    if (seq !== lookupSeq) return;
    isLoading = false;
    currentResponse = response;
    activeResult = response.selected;
    if (isTabVisible && !rootEl?.isConnected) {
      ensureContainerMounted();
    }
    if (rootEl?.isConnected) {
      renderLyricsContent();
    } else {
      setNativeLyricsHidden(Boolean(activeResult));
    }
  } catch {
    if (seq !== lookupSeq) return;
    isLoading = false;
    currentResponse = null;
    activeResult = null;
    if (rootEl) {
      renderLyricsContent();
    } else {
      setNativeLyricsHidden(false);
    }
  }
}

function handleTrackUpdate(info: SongInfo): void {
  if (!info.title?.trim()) return;
  const key = info.videoId
    ? `vid:${info.videoId}`
    : `meta:${info.title}|${info.artist}|${Math.round(info.songDuration || 0)}`;

  if (key === currentTrackKey) {
    const prevTitle = currentQuery?.title ?? '';
    const hasRicherMeta =
      info.title.length > prevTitle.length ||
      (!currentQuery?.album && Boolean(info.album));
    if (hasRicherMeta && !activeResult && !isLoading) {
      fetchLyricsForQuery({
        title: info.title,
        artist: info.artist,
        album: info.album ?? undefined,
        durationSec: info.songDuration || 0,
        videoId: info.videoId,
        preferredProvider: 'auto',
        forceRefresh: true,
      }).catch(() => {});
    }
    return;
  }
  currentTrackKey = key;
  currentResponse = null;
  activeResult = null;
  lastScrolledRowIdx = -1;
  userScrollUntilMs = 0;

  clock.reset(getPlayheadMs());
  clock.setPlaying(isMediaPlaying(), getPlayheadMs());
  attachTabObserver();

  fetchLyricsForQuery({
    title: info.title,
    artist: info.artist,
    album: info.album ?? undefined,
    durationSec: info.songDuration || 0,
    videoId: info.videoId,
    preferredProvider: 'auto',
  }).catch(() => {});
}

function readTrackFromPlayerApi(): SongInfo | null {
  const details = playerApiRef?.getPlayerResponse?.()?.videoDetails;
  if (!details?.title) return null;
  return {
    title: details.title,
    artist: details.author ?? '',
    album: null,
    views: 0,
    uploadDate: '',
    imageSrc: null,
    isPaused: !isMediaPlaying(),
    songDuration: Number(details.lengthSeconds ?? 0),
    elapsedSeconds: playerApiRef?.getCurrentTime?.() ?? 0,
    url: location.href,
    videoId: details.videoId ?? '',
    playlistId: '',
    mediaType: 'AUDIO' as SongInfo['mediaType'],
  };
}

export const renderer = createRenderer<
  Record<string, unknown>,
  SyncedLyricsPluginConfig
>({
  async start(ctx) {
    ctxRef = ctx;
    config = { ...DEFAULT_CONFIG, ...(await ctx.getConfig()) };

    ctx.ipc.on('peard:update-song-info', (info: SongInfo) => {
      handleTrackUpdate(info);
    });

    // Periodic low-frequency clock steering (every 250ms while tab is open and playing).
    sampleTimer = setInterval(() => {
      if (document.hidden || !isTabVisible) {
        wasPaneVisible = false;
        return;
      }
      attachPlayerPageObserver();
      const paneVisible = isLyricsPaneVisible();
      if (!paneVisible) {
        if (wasPaneVisible) {
          wasPaneVisible = false;
          stopRafLoop();
        }
        return;
      }
      if (!wasPaneVisible) {
        syncLyricsOnReveal(false);
        return;
      }
      if (!activeResult || activeResult.timing === 'plain') return;
      bindVideoListeners();
      const playing = isMediaPlaying();
      const ms = getPlayheadMs();
      clock.sample(ms, playing);
      if (playing) ensureRafLoop();
      else paintFrame(clock.currentMs);
    }, 250);

    if (visibilityChangeHandler) {
      document.removeEventListener('visibilitychange', visibilityChangeHandler);
    }
    visibilityChangeHandler = () => {
      if (document.hidden) {
        wasPaneVisible = false;
        stopRafLoop();
        return;
      }
      syncLyricsOnReveal(true);
    };
    document.addEventListener('visibilitychange', visibilityChangeHandler, {
      passive: true,
    });

    // Watch for YouTube Music lazily mounting the player-page tabs, then disconnect to avoid per-hover DOM overhead.
    const armBodyObserver = () => {
      if (
        observedHeader?.isConnected &&
        (!isTabVisible || rootEl?.isConnected)
      ) {
        bodyObserver?.disconnect();
        return;
      }
      bodyObserver ??= new MutationObserver(() => {
        if (!observedHeader || !observedHeader.isConnected) {
          attachTabObserver();
        } else if (isTabVisible && (!rootEl || !rootEl.isConnected)) {
          ensureContainerMounted();
        }
        if (
          observedHeader?.isConnected &&
          (!isTabVisible || rootEl?.isConnected)
        ) {
          bodyObserver?.disconnect();
        }
      });
      bodyObserver.observe(document.body, { childList: true, subtree: true });
    };

    attachTabObserver();
    armBodyObserver();
  },

  onPlayerApiReady(api) {
    playerApiRef = api;
    bindVideoListeners();
    attachTabObserver();

    videoDataChangeHandler = () => {
      attachTabObserver();
      const info = readTrackFromPlayerApi();
      if (info) handleTrackUpdate(info);
    };
    document.addEventListener('videodatachange', videoDataChangeHandler, {
      passive: true,
    });

    const initial = readTrackFromPlayerApi();
    if (initial) handleTrackUpdate(initial);
  },

  onConfigChange(newConfig) {
    const prevPreferWord = config.preferWordSync;
    config = { ...DEFAULT_CONFIG, ...newConfig };
    if (prevPreferWord !== config.preferWordSync && currentQuery) {
      fetchLyricsForQuery({ ...currentQuery }).catch(() => {});
    } else if (rootEl) {
      renderLyricsContent();
    }
  },

  stop() {
    stopRafLoop();
    if (sampleTimer) {
      clearInterval(sampleTimer);
      sampleTimer = null;
    }
    tabObserver?.disconnect();
    tabObserver = null;
    pageTypeObserver?.disconnect();
    pageTypeObserver = null;
    playerPageObserver?.disconnect();
    playerPageObserver = null;
    bodyObserver?.disconnect();
    bodyObserver = null;
    observedHeader = null;
    observedTabRenderer = null;
    observedPlayerPage = null;
    wasPaneVisible = false;
    if (revealTimer !== null) {
      clearTimeout(revealTimer);
      revealTimer = null;
    }
    unbindVideoListeners();
    if (videoDataChangeHandler) {
      document.removeEventListener('videodatachange', videoDataChangeHandler);
      videoDataChangeHandler = null;
    }
    if (visibilityChangeHandler) {
      document.removeEventListener('visibilitychange', visibilityChangeHandler);
      visibilityChangeHandler = null;
    }
    setNativeLyricsHidden(false);
    rootEl?.remove();
    rootEl = null;
    headerBarEl = null;
    listEl = null;
    syncBtnEl = null;
    renderedRows = [];
    currentResponse = null;
    activeResult = null;
    currentTrackKey = '';
  },
});
