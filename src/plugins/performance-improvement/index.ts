import { createPlugin } from '@/utils';

import { ArtworkEngine } from './scripts/artwork-engine';
import {
  injectPreconnectHints,
  patchTelemetryBeacon,
} from './scripts/dom-accelerator';
import domBoostCss from './scripts/dom-boost.css?inline';
import {
  injectNavCache,
  setNavCacheEnabled,
  warmCoreNavigationTabs,
} from './scripts/nav-cache';
import smoothImagesCss from './scripts/smooth-images.css?inline';

export interface PerformancePluginConfig {
  enabled: boolean;
  domBoost: boolean;
  hdArtwork: boolean;
  smoothImages: boolean;
  blockTelemetry: boolean;
  navCache: boolean;
}

const defaultConfig: PerformancePluginConfig = {
  enabled: true,
  domBoost: true,
  hdArtwork: true,
  smoothImages: true,
  blockTelemetry: true,
  navCache: true,
};

const createSheet = (css: string): CSSStyleSheet => {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  return sheet;
};

let domBoostSheet: CSSStyleSheet | null = null;
let smoothImagesSheet: CSSStyleSheet | null = null;
let artworkEngine: ArtworkEngine | null = null;

const syncStyleSheets = (config: PerformancePluginConfig) => {
  const activeSet = new Set(document.adoptedStyleSheets);

  if (config.domBoost) {
    domBoostSheet ??= createSheet(domBoostCss);
    activeSet.add(domBoostSheet);
  } else if (domBoostSheet) {
    activeSet.delete(domBoostSheet);
  }

  if (config.smoothImages) {
    smoothImagesSheet ??= createSheet(smoothImagesCss);
    activeSet.add(smoothImagesSheet);
  } else if (smoothImagesSheet) {
    activeSet.delete(smoothImagesSheet);
  }

  document.adoptedStyleSheets = Array.from(activeSet);
};

export default createPlugin({
  name: () => 'Performance Improvement',
  description: () =>
    'Windows high-FPS engine: DOM/CSS containment, instant SWR navigation cache, telemetry blocking, smooth image loading, and external HD artwork',
  restartNeeded: true,
  config: defaultConfig,
  menu: async ({ getConfig, setConfig }) => {
    const config = await getConfig();

    return [
      {
        label: 'Aggressive DOM & CSS Boost',
        type: 'checkbox',
        checked: Boolean(config.domBoost),
        click(item) {
          setConfig({ domBoost: item.checked });
        },
      },
      {
        label: 'Instant Navigation Cache (SWR + Prefetch)',
        type: 'checkbox',
        checked: Boolean(config.navCache),
        click(item) {
          setConfig({ navCache: item.checked });
        },
      },
      {
        label: 'HD Artwork (iTunes / Deezer + HiDPI)',
        type: 'checkbox',
        checked: Boolean(config.hdArtwork),
        click(item) {
          setConfig({ hdArtwork: item.checked });
        },
      },
      {
        label: 'Smooth Image Loading',
        type: 'checkbox',
        checked: Boolean(config.smoothImages),
        click(item) {
          setConfig({ smoothImages: item.checked });
        },
      },
      {
        label: 'Block Telemetry & Ad Tracking',
        type: 'checkbox',
        checked: Boolean(config.blockTelemetry),
        click(item) {
          setConfig({ blockTelemetry: item.checked });
        },
      },
    ];
  },
  renderer: {
    async start({ getConfig }) {
      const config = await getConfig();

      syncStyleSheets(config);
      injectPreconnectHints();
      injectNavCache(config.navCache);

      if (config.blockTelemetry) {
        patchTelemetryBeacon();
      }

      if (config.hdArtwork || config.smoothImages) {
        artworkEngine = new ArtworkEngine({
          hdArtwork: config.hdArtwork,
          smoothImages: config.smoothImages,
        });
        artworkEngine.startObserver();
      }
    },

    onPlayerApiReady(playerApi) {
      artworkEngine?.attachPlayer(playerApi);
      warmCoreNavigationTabs();
    },

    onConfigChange(newConfig) {
      syncStyleSheets(newConfig);
      setNavCacheEnabled(newConfig.navCache);
      artworkEngine?.updateOptions({
        hdArtwork: newConfig.hdArtwork,
        smoothImages: newConfig.smoothImages,
      });
    },

    stop() {
      setNavCacheEnabled(false);
      artworkEngine?.stop();
      artworkEngine = null;

      const toRemove = new Set<CSSStyleSheet>();
      if (domBoostSheet) toRemove.add(domBoostSheet);
      if (smoothImagesSheet) toRemove.add(smoothImagesSheet);
      if (toRemove.size > 0) {
        document.adoptedStyleSheets = document.adoptedStyleSheets.filter(
          (sheet) => !toRemove.has(sheet),
        );
      }
    },
  },
});
