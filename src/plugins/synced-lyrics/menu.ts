import {
  DEFAULT_ENABLED_PROVIDERS,
  PROVIDER_CATALOG,
  type SyncedLyricsPluginConfig,
} from './types';

import type { MenuTemplate } from '@/menu';
import type { MenuContext } from '@/types/contexts';

export const menu = async ({
  getConfig,
  setConfig,
}: MenuContext<SyncedLyricsPluginConfig>): Promise<MenuTemplate> => {
  const config = await getConfig();
  const enabledProviders = {
    ...DEFAULT_ENABLED_PROVIDERS,
    ...config.enabledProviders,
  };

  return [
    {
      label: 'Prefer word-by-word timing',
      type: 'checkbox',
      checked: config.preferWordSync,
      click(item) {
        setConfig({ preferWordSync: item.checked });
      },
    },
    {
      label: 'Auto-scroll active line',
      type: 'checkbox',
      checked: config.autoScroll,
      click(item) {
        setConfig({ autoScroll: item.checked });
      },
    },
    {
      label: 'Show background vocals',
      type: 'checkbox',
      checked: config.showBackgroundVocals,
      click(item) {
        setConfig({ showBackgroundVocals: item.checked });
      },
    },
    {
      label: 'Show duet alignment',
      type: 'checkbox',
      checked: config.showDuetAlignment,
      click(item) {
        setConfig({ showDuetAlignment: item.checked });
      },
    },
    {
      label: 'Show provider switcher bar',
      type: 'checkbox',
      checked: config.showProviderBar,
      click(item) {
        setConfig({ showProviderBar: item.checked });
      },
    },
    {
      label: 'Providers (Verified)',
      submenu: PROVIDER_CATALOG.map((provider) => ({
        label: provider.wordCapable
          ? `${provider.label} (Word Sync)`
          : `${provider.label} (Line Sync)`,
        type: 'checkbox',
        checked: Boolean(enabledProviders[provider.id]),
        click(item) {
          setConfig({
            enabledProviders: {
              ...enabledProviders,
              [provider.id]: item.checked,
            },
          });
        },
      })),
    },
  ];
};
