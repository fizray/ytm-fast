import PausedTrayIcon from '@assets/tray-paused.png?asset&asarUnpack';
import TrayIcon from '@assets/tray.png?asset&asarUnpack';
import { Menu, nativeImage, screen, Tray } from 'electron';

import { APPLICATION_NAME } from '@/utils';

import * as config from './config';
import { restart } from './providers/app-controls';
import { getSongControls } from './providers/song-controls';
import { registerCallback, SongInfoEvent } from './providers/song-info';

import type { MenuTemplate } from './menu';

let tray: Electron.Tray | undefined;

type TrayEvent = (
  event: Electron.KeyboardEvent,
  bounds: Electron.Rectangle,
) => void;

export const setTrayOnClick = (fn: TrayEvent) => {
  if (!tray) return;
  tray.removeAllListeners('click');
  tray.on('click', fn);
};

export const setTrayOnDoubleClick = (fn: TrayEvent) => {
  if (!tray) return;
  tray.removeAllListeners('double-click');
  tray.on('double-click', fn);
};

export const setUpTray = (_app: Electron.App, win: Electron.BrowserWindow) => {
  if (!config.get('options.tray')) {
    tray = undefined;
    return;
  }

  const { playPause, next, previous } = getSongControls(win);
  const pixelRatio = screen.getPrimaryDisplay().scaleFactor || 1;
  const iconSize = Math.round(16 * pixelRatio);

  const defaultTrayIcon = nativeImage.createFromPath(TrayIcon).resize({
    width: iconSize,
    height: iconSize,
  });
  const pausedTrayIcon = nativeImage.createFromPath(PausedTrayIcon).resize({
    width: iconSize,
    height: iconSize,
  });

  tray = new Tray(defaultTrayIcon);
  tray.setToolTip(APPLICATION_NAME);

  tray.on('click', () => {
    if (config.get('options.trayClickPlayPause')) {
      playPause();
    } else if (win.isVisible()) {
      win.hide();
    } else {
      win.show();
    }
  });

  const template: MenuTemplate = [
    { label: 'Play/Pause', click: playPause },
    { label: 'Next', click: next },
    { label: 'Previous', click: previous },
    {
      label: 'Show window',
      click() {
        win.show();
      },
    },
    { type: 'separator' },
    { label: 'Restart App', click: restart },
    { type: 'separator' },
    { label: 'Exit', role: 'quit' },
  ];

  tray.setContextMenu(Menu.buildFromTemplate(template));

  registerCallback((songInfo, event) => {
    if (event === SongInfoEvent.TimeChanged || !tray) return;

    if (typeof songInfo.isPaused === 'undefined') {
      tray.setImage(defaultTrayIcon);
      return;
    }

    tray.setToolTip(
      `${APPLICATION_NAME}: ${songInfo.artist} - ${songInfo.title}`,
    );
    tray.setImage(songInfo.isPaused ? pausedTrayIcon : defaultTrayIcon);
  });
};
