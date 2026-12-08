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

  const showWindow = () => {
    if (win.isDestroyed()) return;
    if (win.isMinimized()) {
      win.restore();
    }
    if (!win.isVisible()) {
      win.show();
    }
    win.focus();
  };

  tray.on('click', () => {
    if (config.get('options.trayClickPlayPause')) {
      playPause();
    } else if (!win.isDestroyed() && win.isVisible() && !win.isMinimized()) {
      win.hide();
    } else {
      showWindow();
    }
  });

  const template: MenuTemplate = [
    { label: 'Play/Pause', click: playPause },
    { label: 'Next', click: next },
    { label: 'Previous', click: previous },
    {
      label: 'Show window',
      click: showWindow,
    },
    { type: 'separator' },
    { label: 'Restart App', click: restart },
    { type: 'separator' },
    { label: 'Exit', role: 'quit' },
  ];

  tray.setContextMenu(Menu.buildFromTemplate(template));

  registerCallback((songInfo, event) => {
    if (event === SongInfoEvent.TimeChanged || !tray || tray.isDestroyed()) {
      return;
    }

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
