import { type BrowserWindow } from 'electron';

import { LikeType } from '@/types/datahost-get-state';

type ArgsType<T> = T | string[] | undefined;

const parseNumberFromArgsType = (args: ArgsType<number>) => {
  if (typeof args === 'number') return args;
  if (Array.isArray(args)) return Number(args[0]);
  return null;
};

export const getSongControls = (win: BrowserWindow) => ({
  previous: () => win.webContents.send('peard:previous-video'),
  next: () => win.webContents.send('peard:next-video'),
  play: () => win.webContents.send('peard:play'),
  pause: () => win.webContents.send('peard:pause'),
  playPause: () => win.webContents.send('peard:toggle-play'),
  like: () => win.webContents.send('peard:update-like', LikeType.Like),
  dislike: () => win.webContents.send('peard:update-like', LikeType.Dislike),
  seekTo: (seconds: ArgsType<number>) => {
    const secondsNumber = parseNumberFromArgsType(seconds);
    if (secondsNumber !== null) {
      win.webContents.send('peard:seek-to', secondsNumber);
    }
  },
  goBack: (seconds: ArgsType<number>) => {
    const secondsNumber = parseNumberFromArgsType(seconds);
    if (secondsNumber !== null) {
      win.webContents.send('peard:seek-by', -secondsNumber);
    }
  },
  goForward: (seconds: ArgsType<number>) => {
    const secondsNumber = parseNumberFromArgsType(seconds);
    if (secondsNumber !== null) {
      win.webContents.send('peard:seek-by', secondsNumber);
    }
  },
  setVolume: (volume: ArgsType<number>) => {
    const volumeNumber = parseNumberFromArgsType(volume);
    if (volumeNumber !== null) {
      win.webContents.send('peard:update-volume', volumeNumber);
    }
  },
  muteUnmute: () => win.webContents.send('peard:toggle-mute'),
});
