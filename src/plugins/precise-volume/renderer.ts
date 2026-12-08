import { debounce } from '@/providers/decorators';

import { type PreciseVolumePluginConfig } from './index';

import type { RendererContext } from '@/types/contexts';
import type { MusicPlayer } from '@/types/music-player';

function $<E extends Element = Element>(selector: string) {
  return document.querySelector<E>(selector);
}

let api: MusicPlayer;
let options: PreciseVolumePluginConfig;

export const moveVolumeHud = debounce((showVideo: boolean) => {
  const volumeHud = $<HTMLElement>('#volumeHud');
  if (!volumeHud) return;

  const player = $('ytmusic-player');
  const video = $('video');
  volumeHud.style.top =
    showVideo && player && video
      ? `${(player.clientHeight - video.clientHeight) / 2}px`
      : '0';
}, 250);

export const onPlayerApiReady = async (
  playerApi: MusicPlayer,
  context: RendererContext<PreciseVolumePluginConfig>,
) => {
  options = await context.getConfig();
  api = playerApi;

  const writeOptions = debounce(() => {
    context.setConfig(options);
  }, 1000);

  const hideVolumeHud = debounce((volumeHud: HTMLElement) => {
    volumeHud.style.opacity = '0';
  }, 2000);

  const hideVolumeSlider = debounce((slider: HTMLElement) => {
    slider.classList.remove('on-hover');
  }, 2500);

  let cachedVolumeHud: HTMLElement | null = null;
  let cachedVolumeSlider: HTMLInputElement | null = null;
  let cachedExpandSlider: HTMLInputElement | null = null;

  const getVolumeHud = () => {
    if (!cachedVolumeHud?.isConnected) {
      cachedVolumeHud = $<HTMLElement>('#volumeHud');
    }
    return cachedVolumeHud;
  };

  function injectVolumeHud(noVid: boolean) {
    if (noVid) {
      $('.center-content.ytmusic-nav-bar')?.insertAdjacentHTML(
        'beforeend',
        '<span id="volumeHud" style="top: 18px; right: 60px; font-size: xx-large;"></span>',
      );
    } else {
      $('#song-video')?.insertAdjacentHTML(
        'afterend',
        '<span id="volumeHud" style="top: 12px; left: 16px; font-size: xxx-large; font-weight: 600; text-shadow: 0 2px 10px rgba(0, 0, 0, 0.72), 0 1px 3px rgba(0, 0, 0, 0.9);"></span>',
      );
    }
    cachedVolumeHud = $<HTMLElement>('#volumeHud');
  }

  function showVolumeHud(volume: number) {
    const volumeHud = getVolumeHud();
    if (!volumeHud) return;

    volumeHud.textContent = `${volume}%`;
    volumeHud.style.opacity = '1';
    hideVolumeHud(volumeHud);
  }

  function saveVolume(volume: number) {
    options.savedVolume = volume;
    writeOptions();
  }

  function updateVolumeSlider() {
    const savedVolume = options.savedVolume ?? 0;
    const displayValue = String(
      savedVolume > 0 && savedVolume < 5 ? 5 : savedVolume,
    );

    if (!cachedVolumeSlider?.isConnected) {
      cachedVolumeSlider = $<HTMLInputElement>('#volume-slider');
    }
    if (!cachedExpandSlider?.isConnected) {
      cachedExpandSlider = $<HTMLInputElement>('#expand-volume-slider');
    }

    if (cachedVolumeSlider) cachedVolumeSlider.value = displayValue;
    if (cachedExpandSlider) cachedExpandSlider.value = displayValue;
  }

  function showVolumeSlider() {
    if (!cachedVolumeSlider?.isConnected) {
      cachedVolumeSlider = $<HTMLInputElement>('#volume-slider');
    }
    if (!cachedVolumeSlider) return;

    cachedVolumeSlider.classList.add('on-hover');
    hideVolumeSlider(cachedVolumeSlider);
  }

  const tooltipTargets = [
    '#volume-slider',
    'yt-icon-button.volume',
    '#expand-volume-slider',
    '#expand-volume',
  ];

  function setTooltip(volume: number) {
    const label = `${volume}%`;
    for (const target of tooltipTargets) {
      const el = $<HTMLElement>(target);
      if (el) el.title = label;
    }
  }

  function setVolume(value: number) {
    api.setVolume(value);
    saveVolume(value);
    updateVolumeSlider();
    setTooltip(value);
    showVolumeSlider();
    showVolumeHud(value);
  }

  function changeVolume(toIncrease: boolean) {
    const steps = Number(options.steps || 1);
    setVolume(
      toIncrease
        ? Math.min(api.getVolume() + steps, 100)
        : Math.max(api.getVolume() - steps, 0),
    );
  }

  function setupSliderObserver() {
    const slider = $('#volume-slider');
    if (!slider) return;

    const sliderObserver = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        if (mutation.target.nodeName === 'TP-YT-PAPER-SLIDER') {
          const target = mutation.target as HTMLInputElement;
          const targetValueNumeric = Number(target.value);
          if (
            mutation.oldValue !== target.value &&
            (typeof options.savedVolume !== 'number' ||
              Math.abs(options.savedVolume - targetValueNumeric) > 4)
          ) {
            setTooltip(targetValueNumeric);
            saveVolume(targetValueNumeric);
          }
        }
      }
    });

    sliderObserver.observe(slider, {
      attributeFilter: ['value'],
      attributeOldValue: true,
    });
  }

  function setupPlaybar() {
    const playerbar = $<HTMLElement>('ytmusic-player-bar');
    if (!playerbar) return;

    playerbar.addEventListener('wheel', (event) => {
      event.preventDefault();
      changeVolume(event.deltaY < 0);
    });

    playerbar.addEventListener(
      'mouseenter',
      () => playerbar.classList.add('on-hover'),
      { passive: true },
    );
    playerbar.addEventListener(
      'mouseleave',
      () => playerbar.classList.remove('on-hover'),
      { passive: true },
    );

    setupSliderObserver();
  }

  function setupVideoPlayerOnwheel() {
    const panel = $<HTMLElement>('#main-panel');
    if (!panel) return;

    panel.addEventListener('wheel', (event) => {
      event.preventDefault();
      changeVolume(event.deltaY < 0);
    });
  }

  function setupLocalArrowShortcuts() {
    if (!options.arrowsShortcut) return;

    window.addEventListener('keydown', (event) => {
      if ($<HTMLElement & { opened: boolean }>('ytmusic-search-box')?.opened) {
        return;
      }

      if (event.code === 'ArrowUp') {
        event.preventDefault();
        changeVolume(true);
      } else if (event.code === 'ArrowDown') {
        event.preventDefault();
        changeVolume(false);
      }
    });
  }

  context.ipc.on('changeVolume', (toIncrease: boolean) =>
    changeVolume(toIncrease),
  );
  context.ipc.on('setVolume', (value: number) => setVolume(value));

  if (typeof options.savedVolume === 'number') {
    setTooltip(options.savedVolume);
    if (api.getVolume() !== options.savedVolume) {
      setVolume(options.savedVolume);
    }
  }

  setupPlaybar();
  setupLocalArrowShortcuts();

  const mainPanel = $('#main-panel');
  const noVid = mainPanel
    ? getComputedStyle(mainPanel).display === 'none'
    : false;
  injectVolumeHud(noVid);

  if (!noVid) {
    setupVideoPlayerOnwheel();
    const videoMode = () =>
      api.getPlayerResponse()?.videoDetails?.musicVideoType !==
      'MUSIC_VIDEO_TYPE_ATV';
    $('video')?.addEventListener(
      'peard:src-changed',
      () => moveVolumeHud(videoMode()),
      { passive: true },
    );
  }
};

export const onConfigChange = (config: PreciseVolumePluginConfig) => {
  options = config;
};
