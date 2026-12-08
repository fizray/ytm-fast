import prompt from 'custom-electron-prompt';
import { type BrowserWindow } from 'electron';

import promptOptions from '@/providers/prompt-options';

import { type ScrobblerPluginConfig } from './index';
import { type SetConfType, backend } from './main';

import type { MenuTemplate } from '@/menu';
import type { MenuContext } from '@/types/contexts';

async function promptLastFmOptions(
  options: ScrobblerPluginConfig,
  setConfig: SetConfType,
  window: BrowserWindow,
) {
  const output = await prompt(
    {
      title: 'Last.fm API Settings',
      label: 'Last.fm API Settings',
      type: 'multiInput',
      multiInputOptions: [
        {
          label: 'Last.fm API Key',
          value: options.scrobblers.lastfm?.apiKey,
          inputAttrs: { type: 'text' },
        },
        {
          label: 'Last.fm API Secret',
          value: options.scrobblers.lastfm?.secret,
          inputAttrs: { type: 'text' },
        },
      ],
      resizable: true,
      height: 360,
      ...promptOptions(),
    },
    window,
  );

  if (output) {
    if (output[0]) options.scrobblers.lastfm.apiKey = output[0];
    if (output[1]) options.scrobblers.lastfm.secret = output[1];
    setConfig(options);
  }
}

async function promptListenbrainzOptions(
  options: ScrobblerPluginConfig,
  setConfig: SetConfType,
  window: BrowserWindow,
) {
  const output = await prompt(
    {
      title: 'ListenBrainz Token',
      label: 'Enter your ListenBrainz user token:',
      type: 'input',
      value: options.scrobblers.listenbrainz?.token,
      ...promptOptions(),
    },
    window,
  );

  if (output) {
    options.scrobblers.listenbrainz.token = output;
    setConfig(options);
  }
}

export const onMenu = async ({
  window,
  getConfig,
  setConfig,
}: MenuContext<ScrobblerPluginConfig>): Promise<MenuTemplate> => {
  const config = await getConfig();

  return [
    {
      label: 'Scrobble other media',
      type: 'checkbox',
      checked: Boolean(config.scrobbleOtherMedia),
      click(item) {
        config.scrobbleOtherMedia = item.checked;
        setConfig(config);
      },
    },
    {
      label: 'Use alternative titles',
      type: 'checkbox',
      checked: Boolean(config.alternativeTitles),
      click(item) {
        config.alternativeTitles = item.checked;
        setConfig(config);
      },
    },
    {
      label: 'Use alternative artist',
      type: 'checkbox',
      checked: Boolean(config.alternativeArtist),
      click(item) {
        config.alternativeArtist = item.checked;
        setConfig(config);
      },
    },
    {
      label: 'Last.fm',
      submenu: [
        {
          label: 'Enabled',
          type: 'checkbox',
          checked: Boolean(config.scrobblers.lastfm?.enabled),
          click(item) {
            config.scrobblers.lastfm.enabled = item.checked;
            backend.toggleScrobblers(config, window);
            setConfig(config);
          },
        },
        {
          label: 'API Settings',
          click() {
            promptLastFmOptions(config, setConfig, window);
          },
        },
      ],
    },
    {
      label: 'ListenBrainz',
      submenu: [
        {
          label: 'Enabled',
          type: 'checkbox',
          checked: Boolean(config.scrobblers.listenbrainz?.enabled),
          click(item) {
            config.scrobblers.listenbrainz.enabled = item.checked;
            backend.toggleScrobblers(config, window);
            setConfig(config);
          },
        },
        {
          label: 'User Token',
          click() {
            promptListenbrainzOptions(config, setConfig, window);
          },
        },
      ],
    },
  ];
};
