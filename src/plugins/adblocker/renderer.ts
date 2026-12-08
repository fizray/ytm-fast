import { createRenderer } from '@/utils';

import { installJsonAdPruner, updatePrunerOptions } from './pruner';
import { DEFAULT_ADBLOCKER_CONFIG, type AdblockerPluginConfig } from './types';

let config: AdblockerPluginConfig = { ...DEFAULT_ADBLOCKER_CONFIG };
let playerClassObserver: MutationObserver | null = null;
let fallbackInterval: ReturnType<typeof setInterval> | null = null;
let savedMutedState: boolean | null = null;

const SKIP_BUTTON_SELECTOR =
  '.ytp-ad-skip-button, .ytp-skip-ad-button, .ytp-ad-skip-button-modern, button[class*="skip-ad"]';

function applyCosmeticClasses(): void {
  document.documentElement.classList.toggle(
    'peard-adblock-upsells',
    config.enabled && config.hideUpsells,
  );
}

function handlePotentialAd(): void {
  if (!config.enabled || !config.autoSkipFallback) return;

  const player = document.querySelector<HTMLElement>('.html5-video-player');
  const video = document.querySelector<HTMLVideoElement>('video');
  if (!player || !video) return;

  const isAdShowing =
    player.classList.contains('ad-showing') ||
    player.classList.contains('ad-interrupting');

  if (isAdShowing) {
    if (savedMutedState === null) {
      savedMutedState = video.muted;
    }
    video.muted = true;

    const skipBtn =
      document.querySelector<HTMLButtonElement>(SKIP_BUTTON_SELECTOR);
    if (skipBtn) {
      skipBtn.click();
    }

    if (
      Number.isFinite(video.duration) &&
      video.duration > 0 &&
      video.currentTime < video.duration - 0.1
    ) {
      video.currentTime = video.duration;
    }
    return;
  }

  if (savedMutedState !== null) {
    video.muted = savedMutedState;
    savedMutedState = null;
  }
}

function attachPlayerObserver(): void {
  const player = document.querySelector<HTMLElement>('.html5-video-player');
  if (!player) return;

  playerClassObserver?.disconnect();
  playerClassObserver = new MutationObserver(() => {
    handlePotentialAd();
  });
  playerClassObserver.observe(player, {
    attributes: true,
    attributeFilter: ['class'],
  });
  handlePotentialAd();
}

export const renderer = createRenderer<
  Record<string, unknown>,
  AdblockerPluginConfig
>({
  async start(ctx) {
    config = { ...DEFAULT_ADBLOCKER_CONFIG, ...(await ctx.getConfig()) };
    updatePrunerOptions(config.prunePlayerAds, config.hideUpsells);
    installJsonAdPruner();
    applyCosmeticClasses();
    attachPlayerObserver();

    // Lightweight periodic safety check (only triggers DOM class check if ad slips past pruner)
    fallbackInterval = setInterval(() => {
      if (!playerClassObserver) attachPlayerObserver();
      handlePotentialAd();
    }, 2500);
  },

  onPlayerApiReady() {
    attachPlayerObserver();
  },

  onConfigChange(newConfig) {
    config = { ...DEFAULT_ADBLOCKER_CONFIG, ...newConfig };
    updatePrunerOptions(config.prunePlayerAds, config.hideUpsells);
    applyCosmeticClasses();
  },

  stop() {
    updatePrunerOptions(false, false);
    document.documentElement.classList.remove('peard-adblock-upsells');
    playerClassObserver?.disconnect();
    playerClassObserver = null;
    if (fallbackInterval) {
      clearInterval(fallbackInterval);
      fallbackInterval = null;
    }
    if (savedMutedState !== null) {
      const video = document.querySelector<HTMLVideoElement>('video');
      if (video) video.muted = savedMutedState;
      savedMutedState = null;
    }
  },
});
