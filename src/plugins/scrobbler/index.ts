import { createPlugin } from '@/utils';

import { backend } from './main';
import { onMenu } from './menu';

export interface ScrobblerPluginConfig {
  enabled: boolean;
  scrobbleOtherMedia: boolean;
  alternativeTitles: boolean;
  alternativeArtist: boolean;
  scrobblers: {
    lastfm: {
      enabled: boolean;
      token: string | undefined;
      sessionKey: string | undefined;
      apiRoot: string;
      apiKey: string;
      secret: string;
    };
    listenbrainz: {
      enabled: boolean;
      token: string | undefined;
      apiRoot: string;
    };
  };
}

export const defaultConfig: ScrobblerPluginConfig = {
  enabled: false,
  scrobbleOtherMedia: true,
  alternativeTitles: true,
  alternativeArtist: true,
  scrobblers: {
    lastfm: {
      enabled: false,
      token: undefined,
      sessionKey: undefined,
      apiRoot: 'https://ws.audioscrobbler.com/2.0/',
      apiKey: '04d76faaac8726e60988e14c105d421a',
      secret: 'a5d2a36fdf64819290f6982481eaffa2',
    },
    listenbrainz: {
      enabled: false,
      token: undefined,
      apiRoot: 'https://api.listenbrainz.org/1/',
    },
  },
};

export default createPlugin({
  name: () => 'Scrobbler',
  description: () => 'Add scrobbling support for Last.fm and ListenBrainz',
  restartNeeded: true,
  config: defaultConfig,
  menu: onMenu,
  backend,
});
