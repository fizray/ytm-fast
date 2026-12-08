import { registerWindowDefaultTrustedTypePolicy } from '@/utils/trusted-types';

import {
  createContext,
  forceLoadRendererPlugin,
  forceUnloadRendererPlugin,
  getAllLoadedRendererPlugins,
  getLoadedRendererPlugin,
  loadAllRendererPlugins,
} from './loader/renderer';
import { startingPages } from './providers/extracted-data';
import { setupSongInfo } from './providers/song-info-front';

import type { MusicPlayer } from '@/types/music-player';
import type { MusicPlayerAppElement } from '@/types/music-player-app-element';
import type { PluginConfig } from '@/types/plugins';

let api: (Element & MusicPlayer) | null = null;
let isPluginLoaded = false;
let isApiLoaded = false;
let firstDataLoaded = false;

let sharedAudioContext: AudioContext | null = null;
let audioGraphRequested = false;
const videoAudioGraphMap = new WeakMap<HTMLVideoElement, Compressor>();
const videoAudioListenersAttached = new WeakSet<HTMLVideoElement>();

function dispatchAudioCanPlay(graph: Compressor) {
  document.dispatchEvent(
    new CustomEvent('peard:audio-can-play', {
      detail: graph,
    }),
  );
}

function ensureAudioGraph(): Compressor | null {
  audioGraphRequested = true;

  const video = document.querySelector('video');
  if (!video) return null;

  let graph = videoAudioGraphMap.get(video);
  if (!graph) {
    sharedAudioContext ??= new AudioContext({ latencyHint: 'playback' });
    const audioSource = sharedAudioContext.createMediaElementSource(video);
    audioSource.connect(sharedAudioContext.destination);
    graph = {
      audioContext: sharedAudioContext,
      audioSource,
    };
    videoAudioGraphMap.set(video, graph);
  }

  if (!videoAudioListenersAttached.has(video)) {
    videoAudioListenersAttached.add(video);
    const capturedGraph = graph;
    const onCanPlayThrough = () => {
      if (audioGraphRequested) {
        dispatchAudioCanPlay(capturedGraph);
      }
    };

    video.addEventListener(
      'loadstart',
      () => {
        video.addEventListener('canplaythrough', onCanPlayThrough, {
          once: true,
          passive: true,
        });
      },
      { passive: true },
    );
  }

  dispatchAudioCanPlay(graph);
  return graph;
}

registerWindowDefaultTrustedTypePolicy();

async function listenForApiLoad() {
  if (!isApiLoaded) {
    api = document.querySelector('#movie_player');
    if (api) {
      isApiLoaded = true;
      await onApiLoaded();
    }
  }
}

function mountMenuButton() {
  if (document.getElementById('peard-menu-btn')) return;

  const rightContent = document.querySelector<HTMLElement>(
    'ytmusic-nav-bar > .right-content',
  );
  if (!rightContent) return;

  const btn = document.createElement('button');
  btn.id = 'peard-menu-btn';
  btn.type = 'button';
  btn.title = 'App Menu (Alt+M)';
  btn.setAttribute('aria-label', 'App Menu');

  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '18');
  svg.setAttribute('height', '18');
  svg.setAttribute('fill', 'currentColor');

  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute(
    'd',
    'M19.14 12.94c.04-.31.06-.63.06-.94s-.02-.63-.06-.94l2.03-1.58a.49.49 0 0 0 .12-.61l-1.92-3.32a.49.49 0 0 0-.59-.22l-2.39.96a7.04 7.04 0 0 0-1.62-.94l-.36-2.54a.48.48 0 0 0-.48-.41h-3.84a.48.48 0 0 0-.48.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96a.49.49 0 0 0-.59.22L2.74 8.87a.48.48 0 0 0 .12.61l2.03 1.58c-.04.31-.06.63-.06.94s.02.63.06.94l-2.03 1.58a.49.49 0 0 0-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.48-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32a.49.49 0 0 0-.12-.61l-2.01-1.58zM12 15.6A3.6 3.6 0 1 1 12 8.4a3.6 3.6 0 0 1 0 7.2z',
  );
  svg.appendChild(path);
  btn.appendChild(svg);

  btn.addEventListener(
    'click',
    () => {
      const rect = btn.getBoundingClientRect();
      window.ipcRenderer.send('peard:popup-menu', {
        x: rect.left,
        y: rect.bottom + 6,
      });
    },
    { passive: true },
  );

  rightContent.prepend(btn);
}

async function onApiLoaded() {
  document.documentElement.setAttribute('data-os', 'Windows');
  mountMenuButton();

  window.addEventListener('keydown', (event) => {
    if (event.altKey && event.key.toLowerCase() === 'm') {
      event.preventDefault();
      window.ipcRenderer.send('peard:popup-menu', { x: 16, y: 48 });
    }
  });

  document
    .querySelector('button.video-button.ytmusic-av-toggle')
    ?.addEventListener(
      'click',
      () => window.dispatchEvent(new Event('resize')),
      { passive: true },
    );

  window.ipcRenderer.on('peard:previous-video', () => {
    document
      .querySelector<HTMLElement>('.previous-button.ytmusic-player-bar')
      ?.click();
  });
  window.ipcRenderer.on('peard:next-video', () => {
    document
      .querySelector<HTMLElement>('.next-button.ytmusic-player-bar')
      ?.click();
  });
  window.ipcRenderer.on('peard:play', () => {
    api?.playVideo();
  });
  window.ipcRenderer.on('peard:pause', () => {
    api?.pauseVideo();
  });
  window.ipcRenderer.on('peard:toggle-play', () => {
    if (api?.getPlayerState() === 2) api?.playVideo();
    else api?.pauseVideo();
  });
  window.ipcRenderer.on('peard:seek-to', (_, t: number) => api?.seekTo(t));
  window.ipcRenderer.on('peard:seek-by', (_, t: number) => api?.seekBy(t));
  window.ipcRenderer.on(
    'peard:update-like',
    (_, status: 'LIKE' | 'DISLIKE' = 'LIKE') => {
      document
        .querySelector<
          HTMLElement & { updateLikeStatus: (status: string) => void }
        >('#like-button-renderer')
        ?.updateLikeStatus(status);
    },
  );
  window.ipcRenderer.on('peard:update-volume', (_, volume: number) => {
    document
      .querySelector<HTMLElement & { updateVolume: (volume: number) => void }>(
        'ytmusic-player-bar',
      )
      ?.updateVolume(volume);
  });
  window.ipcRenderer.on('peard:toggle-mute', () => {
    document
      .querySelector<HTMLElement & { onVolumeClick: () => void }>(
        'ytmusic-player-bar',
      )
      ?.onVolumeClick();
  });

  if (audioGraphRequested || getLoadedRendererPlugin('audio-compressor')) {
    ensureAudioGraph();
  }

  await Promise.allSettled(
    Object.entries(getAllLoadedRendererPlugins()).map(async ([id, plugin]) => {
      if (typeof plugin.renderer !== 'function') {
        await plugin.renderer?.onPlayerApiReady?.call(
          plugin.renderer,
          api!,
          createContext(id),
        );
      }
    }),
  );

  if (firstDataLoaded) {
    document.dispatchEvent(
      new CustomEvent('videodatachange', { detail: { name: 'dataloaded' } }),
    );
  }

  window.ipcRenderer.send('peard:player-api-loaded');

  const startingPage: string = window.mainConfig.get('options.startingPage');
  if (startingPage && startingPages[startingPage]) {
    document
      .querySelector<MusicPlayerAppElement>('ytmusic-app')
      ?.navigate(startingPages[startingPage]);
  }

  const tweakStyles: string[] = [];

  if (window.mainConfig.get('options.removeUpgradeButton')) {
    const itemsSelector = 'ytmusic-guide-section-renderer #items';
    let selector = 'ytmusic-guide-entry-renderer:last-child';

    const upgradeBtnIcon = document.querySelector<SVGGElement>(
      'iron-iconset-svg[name="yt-sys-icons"] #\u0079\u006f\u0075\u0074\u0075\u0062\u0065_music_monochrome',
    );
    if (upgradeBtnIcon?.firstChild) {
      const pathEl = upgradeBtnIcon.firstChild as SVGPathElement;
      const data = pathEl.getAttribute('d')?.substring(0, 15);
      if (data) {
        selector = `ytmusic-guide-entry-renderer:has(> tp-yt-paper-item > yt-icon path[d^="${data}"])`;
      }
    }

    tweakStyles.push(`${itemsSelector} ${selector} { display: none; }`);
  }

  const likeButtonsOptions: string = window.mainConfig.get(
    'options.likeButtons',
  );
  if (likeButtonsOptions) {
    tweakStyles.push(`
      ytmusic-player-bar[is-mweb-player-bar-modernization-enabled] .middle-controls-buttons.ytmusic-player-bar, #like-button-renderer {
        display: ${likeButtonsOptions === 'hide' ? 'none' : 'inherit'} !important;
      }
      ytmusic-player-bar[is-mweb-player-bar-modernization-enabled] .middle-controls.ytmusic-player-bar {
        justify-content: ${likeButtonsOptions === 'hide' ? 'flex-start' : 'space-between'} !important;
      }`);
  }

  if (window.mainConfig.get('options.swapLikeButtonsOrder')) {
    tweakStyles.push(`
      #like-button-renderer {
        display: inline-flex;
        flex-direction: row-reverse;
      }`);
  }

  if (tweakStyles.length > 0) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(tweakStyles.join('\n'));
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  }
}

const main = async () => {
  document.addEventListener(
    'peard:request-audio-context',
    () => {
      ensureAudioGraph();
    },
    { passive: true },
  );

  await loadAllRendererPlugins();
  isPluginLoaded = true;

  window.ipcRenderer.on('plugin:unload', async (_event, id: string) => {
    if (id === 'audio-compressor') {
      audioGraphRequested = false;
    }
    await forceUnloadRendererPlugin(id);
  });
  window.ipcRenderer.on('plugin:enable', async (_event, id: string) => {
    await forceLoadRendererPlugin(id);
    if (id === 'audio-compressor') {
      ensureAudioGraph();
    }
    if (api) {
      const plugin = getLoadedRendererPlugin(id);
      if (plugin && typeof plugin.renderer !== 'function') {
        await plugin.renderer?.onPlayerApiReady?.call(
          plugin.renderer,
          api,
          createContext(id),
        );
      }
    }
  });

  window.ipcRenderer.on(
    'config-changed',
    (_event, id: string, newConfig: PluginConfig) => {
      const plugin = getAllLoadedRendererPlugins()[id];
      if (plugin && typeof plugin.renderer !== 'function') {
        plugin.renderer?.onConfigChange?.call(plugin.renderer, newConfig);
      }
    },
  );

  await listenForApiLoad();

  // Keep player active without "Are you still there?" popup
  setInterval(() => {
    window._lact = Date.now();
  }, 900_000);

  if (window.isDev) {
    window.ipcRenderer.on('log', (_event, log: string) => {
      console.log(JSON.parse(log));
    });
  }
};

const initObserver = async () => {
  if (document.readyState === 'loading') {
    await new Promise<void>((resolve) => {
      document.addEventListener('DOMContentLoaded', () => resolve(), {
        once: true,
      });
    });
  }

  const existing = document.querySelector<Element & MusicPlayer>(
    '#movie_player',
  );
  if (existing) {
    attachPlayer(existing);
    return;
  }

  const observer = new MutationObserver(() => {
    const playerApi = document.querySelector<Element & MusicPlayer>(
      '#movie_player',
    );
    if (playerApi) {
      observer.disconnect();
      attachPlayer(playerApi);
    }
  });

  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
};

const attachPlayer = (playerApi: Element & MusicPlayer) => {
  setupSongInfo(playerApi);

  const dataLoadedListener = (name: string) => {
    if (!firstDataLoaded && name === 'dataloaded') {
      firstDataLoaded = true;
      playerApi.removeEventListener('videodatachange', dataLoadedListener);
    }
  };
  playerApi.addEventListener('videodatachange', dataLoadedListener);

  if (isPluginLoaded && !isApiLoaded) {
    api = playerApi;
    isApiLoaded = true;
    onApiLoaded();
  }
};

initObserver().then(main);
