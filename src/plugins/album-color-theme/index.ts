import { FastAverageColor } from 'fast-average-color';

import { createPlugin } from '@/utils';

import style from './style.css?inline';

type Config = {
  enabled: boolean;
  ratio: number;
  enableSeekbar: boolean;
};

type Rgba = [number, number, number, number];
type Rgb = [number, number, number];

const relativeLuminance = ([r, g, b]: Rgb): number => {
  const toLinear = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const rLum = 0.2126 * toLinear(r);
  const gLum = 0.7152 * toLinear(g);
  const bLum = 0.0722 * toLinear(b);
  return rLum + gLum + bLum;
};

const darkenRgb = ([r, g, b]: Rgb, amount: number): Rgb => {
  const factor = Math.max(0, 1 - amount);
  return [
    Math.round(r * factor),
    Math.round(g * factor),
    Math.round(b * factor),
  ];
};

const lerp = (from: number, to: number, t: number): number => {
  const delta = (to - from) * t;
  return from + delta;
};

const mixSrgb = (base: Rgba, accent: Rgb, ratio: number): string => {
  const t = Math.min(1, Math.max(0, ratio));
  const r = Math.round(lerp(base[0], accent[0], t));
  const g = Math.round(lerp(base[1], accent[1], t));
  const b = Math.round(lerp(base[2], accent[2], t));
  const a = lerp(base[3], 1, t);
  return a >= 0.999
    ? `rgb(${r},${g},${b})`
    : `rgba(${r},${g},${b},${a.toFixed(3)})`;
};

const toFastSampleUrl = (url: string): string => {
  if (url.includes('googleusercontent.com') || url.includes('ggpht.com')) {
    return url.replace(/=w\d+-h\d+[^&]*/, '=w64-h64-l80-rj');
  }
  return url;
};

const VARIABLE_BASES: [string, Rgba, boolean, number][] = [
  ['--ytmusic-color-black1', [33, 33, 33, 1], false, 1],
  ['--ytmusic-color-black2', [24, 24, 24, 1], false, 1],
  ['--ytmusic-color-black3', [3, 3, 3, 1], false, 1],
  ['--ytmusic-color-black4', [3, 3, 3, 1], false, 1],
  ['--ytmusic-color-blackpure', [0, 0, 0, 1], false, 1],
  ['--dark-theme-background-color', [33, 33, 33, 1], false, 1],
  ['--ytmusic-general-background-c', [3, 3, 3, 1], true, 1],
  ['--ytmusic-brand-background-solid', [3, 3, 3, 1], true, 1],
  ['--ytmusic-nav-bar', [3, 3, 3, 1], true, 1],
  ['--ytmusic-player-bar-background', [22, 22, 22, 1], false, 0.85],
  ['--ytmusic-menu-popup-background', [33, 33, 33, 1], false, 1],
  ['--ytmusic-footer-background', [24, 24, 24, 1], false, 1],
  ['--ytmusic-multiselect-form-footer-background', [24, 24, 24, 1], false, 1],
  ['--ytmusic-horizontal-action-card-background', [0, 0, 0, 1], false, 1],
  ['--ytmusic-static-brand-black', [33, 33, 33, 1], false, 1],
  ['--ytmusic-text-primary-inverse', [3, 3, 3, 1], false, 1],
  ['--yt-sys-color-baseline--base-background', [15, 15, 15, 1], false, 1],
  ['--yt-sys-color-baseline--raised-background', [33, 33, 33, 1], false, 1],
  ['--yt-sys-color-baseline--menu-background', [40, 40, 40, 1], false, 1],
  ['--yt-sys-color-baseline--static-brand-black', [33, 33, 33, 1], false, 1],
  ['--yt-sys-color-baseline--overlay-background-solid', [0, 0, 0, 1], false, 1],
  [
    '--yt-sys-color-baseline--overlay-background-heavy',
    [0, 0, 0, 0.8],
    false,
    1,
  ],
  [
    '--yt-sys-color-baseline--overlay-background-medium',
    [0, 0, 0, 0.6],
    false,
    1,
  ],
  [
    '--yt-sys-color-baseline--overlay-background-medium-light',
    [0, 0, 0, 0.3],
    false,
    1,
  ],
  [
    '--yt-sys-color-baseline--overlay-background-light',
    [0, 0, 0, 0.1],
    false,
    1,
  ],
  ['--yt-deprecated-general-background-a', [24, 24, 24, 1], false, 1],
  ['--yt-deprecated-general-background-b', [15, 15, 15, 1], false, 1],
  ['--yt-deprecated-general-background-c', [3, 3, 3, 1], false, 1],
  ['--yt-spec-snackbar-background', [3, 3, 3, 1], false, 1],
  ['--yt-spec-filled-button-text', [3, 3, 3, 1], false, 1],
  ['--yt-deprecated-black-1', [40, 40, 40, 1], false, 1],
  ['--yt-deprecated-black-2', [31, 31, 31, 1], false, 1],
  ['--yt-deprecated-black-3', [22, 22, 22, 1], false, 1],
  ['--yt-deprecated-black-4', [13, 13, 13, 1], false, 1],
  ['--yt-deprecated-black-pure', [0, 0, 0, 1], false, 1],
  ['--yt-deprecated-black-pure-alpha-5', [0, 0, 0, 0.05], false, 1],
  ['--yt-deprecated-black-pure-alpha-10', [0, 0, 0, 0.1], false, 1],
  ['--yt-deprecated-black-pure-alpha-15', [0, 0, 0, 0.15], false, 1],
  ['--yt-deprecated-black-pure-alpha-30', [0, 0, 0, 0.3], false, 1],
  ['--yt-deprecated-black-pure-alpha-60', [0, 0, 0, 0.6], false, 1],
  ['--yt-deprecated-black-pure-alpha-80', [0, 0, 0, 0.8], false, 1],
  ['--yt-deprecated-black-1-alpha-98', [40, 40, 40, 0.98], false, 1],
  ['--yt-deprecated-black-1-alpha-95', [40, 40, 40, 0.95], false, 1],
  ['--paper-toast-background-color', [50, 50, 50, 1], false, 1],
  ['--ytmusic-search-background', [3, 3, 3, 1], false, 1],
  ['--paper-slider-knob-color', [255, 0, 51, 1], false, 1],
  ['--paper-dialog-background-color', [33, 33, 33, 1], false, 1],
  ['--paper-progress-active-color-1', [255, 0, 51, 1], false, 1.75],
  ['--paper-progress-active-color-2', [255, 39, 145, 1], false, 1.75],
  [
    '--yt-sys-color-baseline--inverted-background',
    [243, 243, 243, 1],
    false,
    1.75,
  ],
  ['background', [3, 3, 3, 1], true, 1],
  ['--ytmusic-background', [3, 3, 3, 1], true, 1],
  ['--ytmusic-detail-header', [3, 3, 3, 1], true, 1],
];

const buildConcretePaletteCss = (
  color: Rgb,
  darkColor: Rgb,
  ratio: number,
): string => {
  const lines = [':root {'];
  for (const [variable, base, isDark, mult] of VARIABLE_BASES) {
    const accent = isDark ? darkColor : color;
    const mixed = mixSrgb(base, accent, ratio * mult);
    lines.push(`  ${variable}: ${mixed} !important;`);
  }
  lines.push('}');
  return lines.join('\n');
};

const defaultConfig: Config = {
  enabled: true,
  ratio: 0.5,
  enableSeekbar: true,
};

let paletteSheet: CSSStyleSheet | null = null;
let currentColor: Rgb = [0, 0, 0];
let currentDarkColor: Rgb = [0, 0, 0];
let currentRatio = defaultConfig.ratio;
let fastAverageColor: FastAverageColor | null = null;
let lastSampledUrl = '';
const colorCache = new Map<string, { color: Rgb; darkColor: Rgb }>();
let dataChangeListener: ((event: Event) => void) | null = null;

const applyPalette = () => {
  if (!paletteSheet) {
    paletteSheet = new CSSStyleSheet();
    document.adoptedStyleSheets = [
      ...document.adoptedStyleSheets,
      paletteSheet,
    ];
  }
  paletteSheet.replaceSync(
    buildConcretePaletteCss(currentColor, currentDarkColor, currentRatio),
  );
};

export default createPlugin({
  name: () => 'Album Color Theme',
  description: () =>
    'Applies a dynamic theme and visual effects based on the album color palette',
  restartNeeded: false,
  config: defaultConfig,
  stylesheets: [style],
  menu: async ({ getConfig, setConfig }) => {
    const ratioList = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1];
    const config = await getConfig();

    return [
      {
        label: 'Color mix ratio',
        submenu: ratioList.map((ratio) => ({
          label: `${Math.round(ratio * 100)}%`,
          type: 'radio',
          checked: config.ratio === ratio,
          click() {
            setConfig({ ratio });
          },
        })),
      },
      {
        label: 'Enable seekbar theming',
        type: 'checkbox',
        checked: config.enableSeekbar,
        click(item) {
          setConfig({ enableSeekbar: item.checked });
        },
      },
    ];
  },
  renderer: {
    async onPlayerApiReady(playerApi, { getConfig }) {
      const config = await getConfig();
      currentRatio = config.ratio;
      document.body.classList.toggle(
        'seekbar-theme',
        Boolean(config.enableSeekbar),
      );
      applyPalette();

      fastAverageColor = new FastAverageColor();

      const applyFromUrl = async (rawUrl: string) => {
        const sampleUrl = toFastSampleUrl(rawUrl);
        if (sampleUrl === lastSampledUrl) return;
        lastSampledUrl = sampleUrl;

        const cached = colorCache.get(sampleUrl);
        if (cached) {
          currentColor = cached.color;
          currentDarkColor = cached.darkColor;
          applyPalette();
          return;
        }

        const albumColor = await fastAverageColor
          ?.getColorAsync(sampleUrl, {
            algorithm: 'dominant',
            step: 4,
          })
          .catch(() => null);

        if (lastSampledUrl !== sampleUrl) return;

        if (albumColor) {
          const base: Rgb = [
            albumColor.value[0],
            albumColor.value[1],
            albumColor.value[2],
          ];
          let color = darkenRgb(base, 0.15);
          let darkColor = darkenRgb(base, 0.3);

          let guard = 0;
          while (relativeLuminance(color) > 0.5 && guard < 12) {
            color = darkenRgb(color, 0.08);
            darkColor = darkenRgb(darkColor, 0.08);
            guard++;
          }

          if (colorCache.size > 200) {
            const firstKey = colorCache.keys().next().value;
            if (firstKey !== undefined) colorCache.delete(firstKey);
          }
          colorCache.set(sampleUrl, { color, darkColor });

          currentColor = color;
          currentDarkColor = darkColor;
        } else {
          currentColor = [0, 0, 0];
          currentDarkColor = [0, 0, 0];
        }

        applyPalette();
      };

      const scheduleSample = (rawUrl: string) => {
        const idle =
          window.requestIdleCallback ??
          ((cb: () => void) => setTimeout(cb, 16));
        idle(() => {
          applyFromUrl(rawUrl);
        });
      };

      dataChangeListener = (event: Event) => {
        const customEvent = event as CustomEvent<{ name?: string }>;
        if (customEvent.detail?.name !== 'dataloaded') return;
        const thumbnail = playerApi
          .getPlayerResponse()
          ?.videoDetails?.thumbnail?.thumbnails?.at(0);
        if (thumbnail?.url) {
          scheduleSample(thumbnail.url);
        }
      };

      document.addEventListener('videodatachange', dataChangeListener, {
        passive: true,
      });

      const initialThumb = playerApi
        .getPlayerResponse()
        ?.videoDetails?.thumbnail?.thumbnails?.at(0);
      if (initialThumb?.url) {
        scheduleSample(initialThumb.url);
      }
    },

    onConfigChange(config: Config) {
      currentRatio = config.ratio;
      document.body.classList.toggle(
        'seekbar-theme',
        Boolean(config.enableSeekbar),
      );
      applyPalette();
    },

    stop() {
      if (dataChangeListener) {
        document.removeEventListener('videodatachange', dataChangeListener);
        dataChangeListener = null;
      }
      fastAverageColor?.destroy();
      fastAverageColor = null;
      lastSampledUrl = '';
      if (paletteSheet) {
        document.adoptedStyleSheets = document.adoptedStyleSheets.filter(
          (sheet) => sheet !== paletteSheet,
        );
        paletteSheet = null;
      }
      document.body.classList.remove('seekbar-theme');
    },
  },
});
