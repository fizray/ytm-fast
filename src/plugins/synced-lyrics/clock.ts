export interface PlayheadSample {
  videoSec: number | null;
  videoDurationSec: number | null;
  apiSec: number | null;
  apiDurationSec: number | null;
  apiState: number | null;
}

const VALID_API_STATES = new Set([0, 1, 2, 3]);
const PLAYHEAD_DIVERGENCE_SEC = 1.5;
const DURATION_TOLERANCE_SEC = 2;

/**
 * Resolves the authoritative track playhead in milliseconds.
 * During YouTube Music gapless auto-next transitions, <video> can stay on the
 * previous/concatenated MSE timeline (overshooting currentTime and duration)
 * while #movie_player already reports the active track's time.
 */
export function resolvePlayheadMs(sample: PlayheadSample): number {
  const { videoSec, videoDurationSec, apiSec, apiDurationSec, apiState } =
    sample;
  const hasVideo =
    videoSec !== null && Number.isFinite(videoSec) && videoSec >= 0;
  const hasApi =
    apiSec !== null &&
    Number.isFinite(apiSec) &&
    apiSec >= 0 &&
    apiState !== null &&
    VALID_API_STATES.has(apiState);

  if (!hasApi) {
    return hasVideo ? videoSec * 1000 : 0;
  }
  if (!hasVideo) {
    return apiSec * 1000;
  }
  if (Math.abs(videoSec - apiSec) <= PLAYHEAD_DIVERGENCE_SEC) {
    return videoSec * 1000;
  }

  const hasApiDur =
    apiDurationSec !== null &&
    Number.isFinite(apiDurationSec) &&
    apiDurationSec > 0;
  if (hasApiDur) {
    const hasVideoDur =
      videoDurationSec !== null &&
      Number.isFinite(videoDurationSec) &&
      videoDurationSec > 0;
    const videoMatchesDur =
      hasVideoDur &&
      Math.abs(videoDurationSec - apiDurationSec) <= DURATION_TOLERANCE_SEC;
    const apiInRange = apiSec <= apiDurationSec + DURATION_TOLERANCE_SEC;
    const videoInRange = videoSec <= apiDurationSec + DURATION_TOLERANCE_SEC;

    // Prefer <video> only when it matches the track duration and is in range while API is stale.
    if (videoMatchesDur && videoInRange && !apiInRange) {
      return videoSec * 1000;
    }
  }

  return apiSec * 1000;
}

/**
 * Smooth frame-level playback clock ported from BitChord's LyricClock.
 * Steers a jitter-free display playhead from periodic video.currentTime samples,
 * learning playback rate, rejecting stale outliers, and gliding smoothly across seeks.
 */
export class LyricClock {
  private anchorMs = 0;
  private anchorAtMs = Number.NaN;
  private displayedMs = 0;
  private lastTickMs = Number.NaN;
  private playing = false;
  private rate = 1;
  private rateSettled = false;

  private readonly historyMs: number[] = [];
  private readonly historyAt: number[] = [];

  private suspectAtMs = Number.NaN;
  private rejections = 0;

  private glideStartMs = Number.NaN;
  private glideOffsetMs = 0;

  reset(positionMs = 0, nowMs = performance.now()): void {
    this.anchorMs = positionMs;
    this.anchorAtMs = nowMs;
    this.displayedMs = positionMs;
    this.lastTickMs = nowMs;
    this.rate = 1;
    this.rateSettled = false;
    this.historyMs.length = 0;
    this.historyAt.length = 0;
    this.clearSuspect();
    this.glideStartMs = Number.NaN;
    this.glideOffsetMs = 0;
  }

  setPlaying(
    isPlaying: boolean,
    positionMs: number,
    nowMs = performance.now(),
  ): void {
    if (isPlaying === this.playing) return;
    this.playing = isPlaying;
    this.anchorMs = positionMs;
    this.anchorAtMs = nowMs;
    this.lastTickMs = nowMs;
    this.clearSuspect();
    this.glideStartMs = Number.NaN;
    if (!isPlaying) {
      this.displayedMs = positionMs;
    } else {
      this.historyMs.length = 0;
      this.historyAt.length = 0;
      this.rateSettled = false;
      this.recordHistory(positionMs, nowMs);
      this.jumpTo(nowMs);
    }
  }

  seek(positionMs: number, nowMs = performance.now()): void {
    this.anchorMs = positionMs;
    this.anchorAtMs = nowMs;
    this.displayedMs = positionMs;
    this.lastTickMs = nowMs;
    this.historyMs.length = 0;
    this.historyAt.length = 0;
    this.rateSettled = false;
    this.clearSuspect();
    this.glideStartMs = Number.NaN;
    if (this.playing) {
      this.recordHistory(positionMs, nowMs);
    }
  }

  sample(
    positionMs: number,
    isPlaying: boolean,
    nowMs = performance.now(),
  ): void {
    if (Number.isNaN(this.anchorAtMs)) {
      this.reset(positionMs, nowMs);
      this.playing = isPlaying;
      if (isPlaying) this.recordHistory(positionMs, nowMs);
      return;
    }

    if (isPlaying !== this.playing) {
      this.setPlaying(isPlaying, positionMs, nowMs);
      return;
    }

    if (!isPlaying) {
      this.anchorMs = positionMs;
      this.anchorAtMs = nowMs;
      this.displayedMs = positionMs;
      return;
    }

    const predicted = this.targetAt(nowMs);
    const diff = positionMs - predicted;
    const elapsed = Math.max(0, nowMs - this.anchorAtMs);
    const slack = this.rateSettled ? RATE_SLACK : UNSETTLED_RATE_SLACK;
    const elapsedSlack = elapsed * slack;
    const allowed = OUTLIER_MS + elapsedSlack;

    if (Math.abs(diff) > allowed) {
      if (Number.isNaN(this.suspectAtMs) || this.rejections < MAX_REJECTIONS) {
        this.suspectAtMs = nowMs;
        this.rejections++;
        return;
      }
      // Confirmed discontinuity (seek or stall recovery).
      this.anchorMs = positionMs;
      this.anchorAtMs = nowMs;
      this.historyMs.length = 0;
      this.historyAt.length = 0;
      this.rateSettled = false;
      this.clearSuspect();
      this.recordHistory(positionMs, nowMs);
      this.jumpTo(nowMs);
      return;
    }

    this.clearSuspect();
    this.anchorMs = positionMs;
    this.anchorAtMs = nowMs;
    this.recordHistory(positionMs, nowMs);
    this.learnRate();
  }

  tick(nowMs = performance.now()): number {
    if (Number.isNaN(this.lastTickMs)) {
      this.lastTickMs = nowMs;
      return this.displayedMs;
    }
    const dt = Math.min(250, Math.max(0, nowMs - this.lastTickMs));
    this.lastTickMs = nowMs;
    if (this.playing && dt > 0) {
      this.advance(nowMs, dt);
    }
    return this.displayedMs;
  }

  get currentMs(): number {
    return this.displayedMs;
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  private recordHistory(posMs: number, atMs: number): void {
    this.historyMs.push(posMs);
    this.historyAt.push(atMs);
    if (this.historyMs.length > HISTORY) {
      this.historyMs.shift();
      this.historyAt.shift();
    }
  }

  private learnRate(): void {
    const newest = this.historyAt.length - 1;
    if (newest < 1) return;
    let oldest = 0;
    while (
      oldest < newest &&
      this.historyAt[newest] - this.historyAt[oldest] > RATE_WINDOW_MS
    ) {
      oldest++;
    }
    const span = this.historyAt[newest] - this.historyAt[oldest];
    if (span >= MIN_RATE_SPAN_MS) {
      const measured = (this.historyMs[newest] - this.historyMs[oldest]) / span;
      this.rate = clamp(measured, MIN_RATE, MAX_RATE);
      this.rateSettled = true;
      return;
    }
    const pairSpan = this.historyAt[newest] - this.historyAt[newest - 1];
    if (!this.rateSettled && pairSpan >= MIN_PAIR_SPAN_MS) {
      const measured = clamp(
        (this.historyMs[newest] - this.historyMs[newest - 1]) / pairSpan,
        MIN_RATE,
        MAX_RATE,
      );
      const delta = (measured - this.rate) * PAIR_LEARNING;
      this.rate += delta;
    }
  }

  private clearSuspect(): void {
    this.suspectAtMs = Number.NaN;
    this.rejections = 0;
  }

  private advance(nowMs: number, dt: number): void {
    const target = this.targetAt(nowMs);
    const step = dt * this.rate;
    const error = target - (this.displayedMs + step);

    if (!Number.isNaN(this.glideStartMs)) {
      const progress = (nowMs - this.glideStartMs) / GLIDE_MS;
      if (progress >= 1) {
        this.displayedMs = target;
        this.glideStartMs = Number.NaN;
      } else {
        const remaining = 1 - smoothstep(progress);
        const offset = this.glideOffsetMs * remaining;
        this.displayedMs = target + offset;
      }
    } else if (error <= -LOST_MS || error >= LOST_MS) {
      this.displayedMs = target;
    } else if (error >= GLIDE_FROM_MS) {
      this.startGlide(nowMs - dt, this.displayedMs - (target - step));
      const remaining = 1 - smoothstep(dt / GLIDE_MS);
      const offset = this.glideOffsetMs * remaining;
      this.displayedMs = target + offset;
    } else {
      const weight = dt / (dt + CORRECTION_MS);
      const closing = error * weight;
      const minDelta = -MAX_SLOW * step;
      const maxDelta = MAX_SLEW * step;
      this.displayedMs += step + clamp(closing, minDelta, maxDelta);
    }
  }

  private jumpTo(nowMs: number): void {
    const target = this.targetAt(nowMs);
    const offset = this.displayedMs - target;
    if (Math.abs(offset) > GLIDE_MAX_MS) {
      this.displayedMs = target;
      this.glideStartMs = Number.NaN;
    } else {
      this.startGlide(nowMs, offset);
    }
  }

  private startGlide(startMs: number, offsetMs: number): void {
    this.glideStartMs = startMs;
    this.glideOffsetMs = offsetMs;
  }

  private targetAt(atMs: number): number {
    const elapsed = atMs - this.anchorAtMs;
    const delta = elapsed * this.rate;
    return this.anchorMs + delta;
  }
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

function smoothstep(fraction: number): number {
  const t = clamp(fraction, 0, 1);
  const twiceT = 2 * t;
  const inner = 3 - twiceT;
  const sq = t * t;
  return sq * inner;
}

const OUTLIER_MS = 250;
const RATE_SLACK = 0.2;
const UNSETTLED_RATE_SLACK = 0.75;
const MAX_REJECTIONS = 2;
const MIN_RATE_SPAN_MS = 900;
const RATE_WINDOW_MS = 4000;
const HISTORY = 16;
const MIN_PAIR_SPAN_MS = 300;
const PAIR_LEARNING = 0.5;
const MIN_RATE = 0.25;
const MAX_RATE = 4;
const CORRECTION_MS = 600;
const MAX_SLEW = 0.25;
const MAX_SLOW = 0.5;
const GLIDE_FROM_MS = 300;
const GLIDE_MS = 260;
const GLIDE_MAX_MS = 2000;
const LOST_MS = 3000;
