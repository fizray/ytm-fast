import crypto from 'node:crypto';

import { BrowserWindow, dialog, net } from 'electron';

import { ScrobblerBase } from './base';

import type { ScrobblerPluginConfig } from '../index';
import type { SetConfType } from '../main';
import type { SongInfo } from '@/providers/song-info';

interface LastFmData {
  method: string;
  timestamp?: number;
}

interface LastFmSongData {
  track?: string;
  duration?: number;
  artist?: string;
  album?: string;
  api_key: string;
  sk?: string;
  format: string;
  method: string;
  timestamp?: number;
  api_sig?: string;
}

export class LastFmScrobbler extends ScrobblerBase {
  mainWindow: BrowserWindow;

  constructor(mainWindow: BrowserWindow) {
    super();
    this.mainWindow = mainWindow;
  }

  override isSessionCreated(config: ScrobblerPluginConfig): boolean {
    return !!config.scrobblers.lastfm.sessionKey;
  }

  override async createSession(
    config: ScrobblerPluginConfig,
    setConfig: SetConfType,
  ): Promise<ScrobblerPluginConfig> {
    const data = {
      api_key: config.scrobblers.lastfm.apiKey,
      format: 'json',
      method: 'auth.getsession',
      token: config.scrobblers.lastfm.token,
    };
    const apiSignature = createApiSig(data, config.scrobblers.lastfm.secret);
    const response = await net.fetch(
      `${config.scrobblers.lastfm.apiRoot}${createQueryString(data, apiSignature)}`,
    );
    const json = (await response.json()) as {
      error?: string;
      session?: { key: string };
    };
    if (json.error) {
      config.scrobblers.lastfm.token = await createToken(config);
      authenticate(config, this.mainWindow).then((ok) => {
        if (ok) {
          this.createSession(config, setConfig);
        } else {
          setConfig(config);
        }
      });
    }
    if (json.session) {
      config.scrobblers.lastfm.sessionKey = json.session.key;
    }
    setConfig(config);
    return config;
  }

  override setNowPlaying(
    songInfo: SongInfo,
    config: ScrobblerPluginConfig,
    setConfig: SetConfType,
  ): void {
    if (!config.scrobblers.lastfm.sessionKey) return;
    this.postSongDataToAPI(
      songInfo,
      config,
      { method: 'track.updateNowPlaying' },
      setConfig,
    );
  }

  override addScrobble(
    songInfo: SongInfo,
    config: ScrobblerPluginConfig,
    setConfig: SetConfType,
  ): void {
    if (!config.scrobblers.lastfm.sessionKey) return;
    const data = {
      method: 'track.scrobble',
      timestamp: Math.trunc(
        (Date.now() - (songInfo.elapsedSeconds ?? 0)) / 1000,
      ),
    };
    this.postSongDataToAPI(songInfo, config, data, setConfig);
  }

  private async postSongDataToAPI(
    songInfo: SongInfo,
    config: ScrobblerPluginConfig,
    data: LastFmData,
    setConfig: SetConfType,
  ): Promise<void> {
    if (!config.scrobblers.lastfm.sessionKey) {
      await this.createSession(config, setConfig);
    }

    const title =
      config.alternativeTitles && songInfo.alternativeTitle !== undefined
        ? songInfo.alternativeTitle
        : songInfo.title;

    const artist =
      config.alternativeArtist && songInfo.tags?.at(0) !== undefined
        ? songInfo.tags?.at(0)
        : songInfo.artist;

    const postData: LastFmSongData = {
      track: title,
      duration: songInfo.songDuration,
      artist,
      ...(songInfo.album ? { album: songInfo.album } : undefined),
      api_key: config.scrobblers.lastfm.apiKey,
      sk: config.scrobblers.lastfm.sessionKey,
      format: 'json',
      ...data,
    };

    postData.api_sig = createApiSig(postData, config.scrobblers.lastfm.secret);
    const formData = createFormData(postData);
    net
      .fetch('https://ws.audioscrobbler.com/2.0/', {
        method: 'POST',
        body: formData,
      })
      .then(async (response) => {
        const json = (await response.json().catch(() => null)) as {
          error?: number;
        } | null;
        if (json?.error === 9) {
          config.scrobblers.lastfm.sessionKey = undefined;
          config.scrobblers.lastfm.token = await createToken(config);
          authenticate(config, this.mainWindow).then((ok) => {
            if (ok) {
              this.createSession(config, setConfig);
            } else {
              setConfig(config);
            }
          });
        }
      })
      .catch(console.error);
  }
}

const createFormData = (parameters: LastFmSongData) => {
  const formData = new URLSearchParams();
  for (const key in parameters) {
    formData.append(key, String(parameters[key as keyof LastFmSongData]));
  }
  return formData;
};

const createQueryString = (
  parameters: Record<string, unknown>,
  apiSignature: string,
) => {
  const queryData: string[] = [];
  parameters.api_sig = apiSignature;
  for (const key in parameters) {
    queryData.push(
      `${encodeURIComponent(key)}=${encodeURIComponent(String(parameters[key]))}`,
    );
  }
  return `?${queryData.join('&')}`;
};

const createApiSig = (parameters: LastFmSongData, secret: string) => {
  let sig = '';
  Object.entries(parameters)
    .sort(([a], [b]) => a.localeCompare(b))
    .forEach(([key, value]) => {
      if (key === 'format') return;
      sig += `${key}${value}`;
    });

  sig += secret;
  return crypto.createHash('md5').update(sig, 'utf-8').digest('hex');
};

const createToken = async ({
  scrobblers: {
    lastfm: { apiKey, apiRoot, secret },
  },
}: ScrobblerPluginConfig) => {
  const data = {
    method: 'auth.gettoken',
    api_key: apiKey,
    format: 'json',
  };
  const apiSignature = createApiSig(data, secret);
  const response = await net.fetch(
    `${apiRoot}${createQueryString(data, apiSignature)}`,
  );
  const json = (await response.json()) as Record<string, string>;
  return json?.token;
};

let pendingAuthPromise: Promise<boolean> | null = null;

const authenticate = (
  config: ScrobblerPluginConfig,
  mainWindow: BrowserWindow,
): Promise<boolean> => {
  if (pendingAuthPromise) {
    return pendingAuthPromise;
  }

  pendingAuthPromise = new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (result: boolean) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const url = `https://www.last.fm/api/auth/?api_key=${config.scrobblers.lastfm.apiKey}&token=${config.scrobblers.lastfm.token}`;
    const browserWindow = new BrowserWindow({
      width: 500,
      height: 600,
      show: false,
      webPreferences: {
        nodeIntegration: false,
      },
      autoHideMenuBar: true,
      parent: mainWindow,
      minimizable: false,
      maximizable: false,
      paintWhenInitiallyHidden: true,
      modal: true,
      center: true,
    });

    browserWindow.loadURL(url).then(() => {
      browserWindow.show();
      browserWindow.webContents.on('did-navigate', async (_, newUrl) => {
        const parsed = URL.parse(newUrl);
        if (parsed?.hostname.endsWith('last.fm')) {
          if (parsed.pathname === '/api/auth') {
            const isApproveScreen =
              (await browserWindow.webContents.executeJavaScript(
                "!!document.getElementsByName('confirm').length",
              )) as boolean;
            if (!isApproveScreen) {
              finish(true);
              browserWindow.close();
            }
          } else if (parsed.pathname === '/api/None') {
            finish(false);
            browserWindow.close();
          }
        }
      });

      browserWindow.on('closed', () => {
        if (!settled) {
          finish(false);
          dialog.showMessageBox({
            title: 'Last.fm Authentication Failed',
            message: 'Could not authenticate with Last.fm.',
            type: 'error',
          });
        }
        pendingAuthPromise = null;
      });
    });
  });

  return pendingAuthPromise;
};
