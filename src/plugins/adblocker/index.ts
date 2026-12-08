import { createPlugin } from '@/utils';

import { renderer } from './renderer';
import style from './style.css?inline';
import { DEFAULT_ADBLOCKER_CONFIG, type AdblockerPluginConfig } from './types';

import type { MenuTemplate } from '@/menu';

export default createPlugin<
  unknown,
  unknown,
  typeof renderer,
  AdblockerPluginConfig
>({
  name: () => 'Adblocker',
  description: () =>
    'Zero-bloat YouTube Music adblocker with network blocking, JSON ad-slot pruning, upsell hiding, and auto-skip failsafe',
  restartNeeded: false,
  config: DEFAULT_ADBLOCKER_CONFIG,
  stylesheets: [style],
  menu: async ({ getConfig, setConfig }): Promise<MenuTemplate> => {
    const cfg = await getConfig();
    return [
      {
        label: 'Block network ad requests',
        type: 'checkbox',
        checked: cfg.blockNetworkAds,
        click(item) {
          setConfig({ blockNetworkAds: item.checked });
        },
      },
      {
        label: 'Strip player ad payloads (JSON pruner)',
        type: 'checkbox',
        checked: cfg.prunePlayerAds,
        click(item) {
          setConfig({ prunePlayerAds: item.checked });
        },
      },
      {
        label: 'Hide Premium upsells & promo banners',
        type: 'checkbox',
        checked: cfg.hideUpsells,
        click(item) {
          setConfig({ hideUpsells: item.checked });
        },
      },
      {
        label: 'Auto-skip fallback ads',
        type: 'checkbox',
        checked: cfg.autoSkipFallback,
        click(item) {
          setConfig({ autoSkipFallback: item.checked });
        },
      },
    ];
  },
  renderer,
});
