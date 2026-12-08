import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';

import ErrorHtmlAsset from '@assets/error.html?asset';
import { deepmerge } from 'deepmerge-ts';
import {
  BrowserWindow,
  app,
  screen,
  globalShortcut,
  session,
  shell,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  protocol,
  type BrowserWindowConstructorOptions,
} from 'electron';
import unhandled from 'electron-unhandled';
import { deepEqual } from 'fast-equals';
import { allPlugins, mainPlugins } from 'virtual:plugins';

import * as config from '@/config';
import { store } from '@/config/store';
import {
  forceLoadMainPlugin,
  forceUnloadMainPlugin,
  getAllLoadedMainPlugins,
  loadAllMainPlugins,
} from '@/loader/main';
import { setApplicationMenu } from '@/menu';
import musicPlayerCss from '@/music-player.css?inline';
import { fileExists, injectCSS, injectCSSAsFile } from '@/plugins/utils/main';
import { restart, setupAppControls } from '@/providers/app-controls';
import { setupHdArtworkProvider } from '@/providers/hd-artwork';
import { setupMemoryOptimizer } from '@/providers/memory-optimizer';
import {
  APP_PROTOCOL,
  handleProtocol,
  setupProtocolHandler,
} from '@/providers/protocol-handler';
import { setupSongInfo } from '@/providers/song-info';
import { setUpTray } from '@/tray';
import { APPLICATION_NAME, isDev, LoggerPrefix } from '@/utils';
import { isTesting } from '@/utils/testing';

import type { PluginConfig } from '@/types/plugins';

unhandled({
  logger: console.error,
  showDialog: false,
});

let mainWindow: Electron.BrowserWindow | null = null;

const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.exit();
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'http',
    privileges: {
      standard: true,
      bypassCSP: true,
      allowServiceWorkers: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
      codeCache: true,
    },
  },
  {
    scheme: 'https',
    privileges: {
      standard: true,
      bypassCSP: true,
      allowServiceWorkers: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
      codeCache: true,
    },
  },
  { scheme: 'mailto', privileges: { standard: true } },
]);

// Windows high-performance Chromium switches
const disableHardwareAcceleration = config.get(
  'options.disableHardwareAcceleration',
);

if (disableHardwareAcceleration) {
  app.disableHardwareAcceleration();
} else {
  // Use native Windows D3D11 without --enable-zero-copy / --ignore-gpu-blocklist
  // which can stall Windows swapchain presentation until a mouse click occurs
  app.commandLine.appendSwitch('use-angle', 'd3d11');
  app.commandLine.appendSwitch('enable-gpu-rasterization');
  app.commandLine.appendSwitch('enable-oop-rasterization');
  app.commandLine.appendSwitch('enable-accelerated-2d-canvas');
  app.commandLine.appendSwitch('enable-accelerated-video-decode');
}

app.commandLine.appendSwitch(
  'enable-features',
  [
    'OverlayScrollbar',
    'ParallelDownloading',
    'CanvasOopRasterization',
    'MemoryPurgeInBackground',
    'ForwardMemoryPressureToBlinkIsolates',
    'ReleaseResourceDecodedDataOnMemoryPressure',
    'ReleaseResourceStrongReferencesOnMemoryPressure',
    'UseEcoQoSForBackgroundProcess',
  ].join(','),
);
app.commandLine.appendSwitch('disable-features', 'FluentScrollbar');
app.commandLine.appendSwitch(
  'js-flags',
  '--max-semi-space-size=4 --heap-growing-percent=25 --flush-baseline-code --flush-code-based-on-tab-visibility',
);
app.commandLine.appendSwitch('num-raster-threads', '2');

const proxySetting = config.get('options.proxy');
if (proxySetting) {
  app.commandLine.appendSwitch('proxy-server', proxySetting);
}

const icon = 'assets/generated/icons/win/icon.ico';

const TITLEBAR_OVERLAY: Electron.TitleBarOverlay = {
  color: '#00000000',
  symbolColor: '#e4e4e7',
  height: 36,
};

const BLOCKED_AD_PATTERNS = [
  'https://*.doubleclick.net/*',
  'https://*.googlesyndication.com/*',
  'https://*.googleadservices.com/*',
  'https://adservice.google.com/*',
  'https://adservice.google.co.id/*',
  'https://music.\u0079\u006f\u0075\u0074\u0075\u0062\u0065.com/pagead/*',
  'https://music.\u0079\u006f\u0075\u0074\u0075\u0062\u0065.com/api/stats/ads*',
  'https://music.\u0079\u006f\u0075\u0074\u0075\u0062\u0065.com/get_midroll_info*',
  'https://music.\u0079\u006f\u0075\u0074\u0075\u0062\u0065.com/youtubei/v1/player/ad_break*',
  'https://www.\u0079\u006f\u0075\u0074\u0075\u0062\u0065.com/pagead/*',
  'https://www.\u0079\u006f\u0075\u0074\u0075\u0062\u0065.com/api/stats/ads*',
  'https://www.\u0079\u006f\u0075\u0074\u0075\u0062\u0065.com/get_midroll_info*',
  'https://www.\u0079\u006f\u0075\u0074\u0075\u0062\u0065.com/youtubei/v1/player/ad_break*',
];

const BLOCKED_TELEMETRY_PATTERNS = [
  'https://*.google-analytics.com/*',
  'https://play.google.com/log*',
  'https://www.gstatic.com/cv/js/sender/*',
  'https://music.\u0079\u006f\u0075\u0074\u0075\u0062\u0065.com/youtubei/v1/log_event*',
  'https://music.\u0079\u006f\u0075\u0074\u0075\u0062\u0065.com/api/stats/qoe*',
  'https://music.\u0079\u006f\u0075\u0074\u0075\u0062\u0065.com/api/stats/atr*',
  'https://music.\u0079\u006f\u0075\u0074\u0075\u0062\u0065.com/pcs/activeview*',
  'https://music.\u0079\u006f\u0075\u0074\u0075\u0062\u0065.com/ptracking*',
  'https://www.\u0079\u006f\u0075\u0074\u0075\u0062\u0065.com/ptracking*',
  'https://www.\u0079\u006f\u0075\u0074\u0075\u0062\u0065.com/api/stats/qoe*',
  'https://www.\u0079\u006f\u0075\u0074\u0075\u0062\u0065.com/api/stats/atr*',
];

const AD_URL_RE =
  /(?:doubleclick\.net|googlesyndication\.com|googleadservices\.com|adservice\.google\.|\/pagead\/|\/api\/stats\/ads|\/get_midroll_info|\/youtubei\/v1\/player\/ad_break)/i;

const readBlockAdsFlag = (): boolean => {
  const adConfig = config.get('plugins.adblocker') as
    | { enabled?: boolean; blockNetworkAds?: boolean }
    | undefined;
  return adConfig?.enabled !== false && adConfig?.blockNetworkAds !== false;
};

const readBlockTelemetryFlag = (): boolean => {
  const perfConfig = config.get('plugins.performance-improvement') as
    | { enabled?: boolean; blockTelemetry?: boolean }
    | undefined;
  return perfConfig?.enabled !== false && perfConfig?.blockTelemetry !== false;
};

let cachedBlockAds = readBlockAdsFlag();
let cachedBlockTelemetry = readBlockTelemetryFlag();

function onClosed() {
  mainWindow = null;
}

ipcMain.handle('peard:get-main-plugin-names', async () =>
  Object.keys(await mainPlugins()),
);

const initHook = async (win: BrowserWindow) => {
  const allPluginStubs = await allPlugins();

  ipcMain.handle(
    'peard:get-config',
    (_, id: string) =>
      deepmerge(
        allPluginStubs[id]?.config ?? { enabled: false },
        config.get(`plugins.${id}`) ?? {},
      ) as PluginConfig,
  );
  ipcMain.handle('peard:set-config', (_, name: string, obj: object) =>
    config.setPartial(`plugins.${name}`, obj, allPluginStubs[name]?.config),
  );

  ipcMain.on('peard:popup-menu', (_event, pos?: { x?: number; y?: number }) => {
    const appMenu = Menu.getApplicationMenu();
    if (!appMenu || win.isDestroyed()) return;
    appMenu.popup({
      window: win,
      x: typeof pos?.x === 'number' ? Math.round(pos.x) : 12,
      y: typeof pos?.y === 'number' ? Math.round(pos.y) : 44,
    });
  });

  config.watch((newValue, oldValue) => {
    cachedBlockAds = readBlockAdsFlag();
    cachedBlockTelemetry = readBlockTelemetryFlag();

    const newPluginConfigList = (newValue?.plugins ?? {}) as Record<
      string,
      unknown
    >;
    const oldPluginConfigList = (oldValue?.plugins ?? {}) as Record<
      string,
      unknown
    >;

    Object.entries(newPluginConfigList).forEach(([id, newPluginConfig]) => {
      if (!allPluginStubs[id]) return;

      const isEqual = deepEqual(oldPluginConfigList[id], newPluginConfig);
      if (isEqual) return;

      const oldConfig = oldPluginConfigList[id] as PluginConfig | undefined;
      const mergedConfig = deepmerge(
        allPluginStubs[id].config ?? { enabled: false },
        newPluginConfig ?? {},
      ) as PluginConfig;

      if (mergedConfig.enabled !== oldConfig?.enabled) {
        if (mergedConfig.enabled) {
          win.webContents.send('plugin:enable', id);
          ipcMain.emit('plugin:enable', id);
          forceLoadMainPlugin(id, win);
        } else {
          win.webContents.send('plugin:unload', id);
          ipcMain.emit('plugin:unload', id);
          forceUnloadMainPlugin(id, win);
        }

        if (allPluginStubs[id]?.restartNeeded) {
          showNeedToRestartDialog(id);
        }
      }

      const mainPlugin = getAllLoadedMainPlugins()[id];
      if (
        mainPlugin &&
        mergedConfig.enabled &&
        typeof mainPlugin.backend !== 'function'
      ) {
        mainPlugin.backend?.onConfigChange?.call(
          mainPlugin.backend,
          mergedConfig,
        );
      }

      win.webContents.send('config-changed', id, mergedConfig);
    });
  });
};

const showNeedToRestartDialog = async (id: string) => {
  const plugin = (await allPlugins())[id];
  const pluginName = plugin?.name?.() ?? id;

  const dialogOptions: Electron.MessageBoxOptions = {
    type: 'info',
    buttons: ['Restart Now', 'Later'],
    title: 'Restart Required',
    message: `"${pluginName}" needs to restart`,
    detail: `"${pluginName}" plugin requires a restart to take effect`,
    defaultId: 0,
    cancelId: 1,
  };

  const dialogOutput = mainWindow
    ? await dialog.showMessageBox(mainWindow, dialogOptions)
    : await dialog.showMessageBox(dialogOptions);

  if (dialogOutput.response === 0) {
    restart();
  }
};

function initTheme(win: BrowserWindow) {
  injectCSS(win.webContents, musicPlayerCss);
  const themes: string[] = config.get('options.themes');
  if (Array.isArray(themes)) {
    for (const cssFile of themes) {
      fileExists(
        cssFile,
        () => {
          injectCSSAsFile(win.webContents, cssFile);
        },
        () => {
          console.warn(
            LoggerPrefix,
            `CSS file "${cssFile}" does not exist, ignoring`,
          );
        },
      );
    }
  }

  if (isDev()) {
    win.webContents.once('did-finish-load', () => {
      win.webContents.openDevTools();
    });
  }
}

let cachedRendererScriptInfo: { scriptPath: string; scriptUrl: string } | null =
  null;
let prewarmedRendererPayload: [string | null, string] | null = null;

function resolveRendererScriptInfo(): {
  scriptPath: string;
  scriptUrl: string;
} {
  if (cachedRendererScriptInfo) {
    return cachedRendererScriptInfo;
  }

  const rendererPath = path.join(__dirname, '..', 'renderer');
  const indexHtml = fs.readFileSync(
    path.join(rendererPath, 'index.html'),
    'utf-8',
  );
  const srcMatch = /<script[^>]+src=["']([^"']+)["']/i.exec(indexHtml);
  const scriptRelPath = srcMatch?.[1] ?? './ytm-fast.iife.js';
  const scriptPath = path.join(rendererPath, scriptRelPath);

  cachedRendererScriptInfo = {
    scriptPath,
    scriptUrl: url.pathToFileURL(scriptPath).toString(),
  };
  return cachedRendererScriptInfo;
}

function getRendererScriptPayload(): [string | null, string] {
  if (isDev() && process.env.ELECTRON_RENDERER_URL) {
    return [
      null,
      `
      (async () => {
        if (document.readyState === 'loading') {
          await new Promise((resolve) => document.addEventListener('DOMContentLoaded', resolve, { once: true }));
        }
        const viteScript = document.createElement('script');
        viteScript.type = 'module';
        viteScript.src = '${process.env.ELECTRON_RENDERER_URL}/@vite/client';
        const rendererScript = document.createElement('script');
        rendererScript.type = 'module';
        rendererScript.src = '${process.env.ELECTRON_RENDERER_URL}/renderer.ts';
        document.body.append(viteScript, rendererScript);
      })();
      0
    `,
    ];
  }

  if (prewarmedRendererPayload) {
    return prewarmedRendererPayload;
  }

  const { scriptPath, scriptUrl } = resolveRendererScriptInfo();
  const scriptString = fs.readFileSync(scriptPath, 'utf-8');
  return [scriptUrl, `${scriptString};0`];
}

function setupNetworkOptimization() {
  const defaultSession = session.defaultSession;

  defaultSession.webRequest.onBeforeRequest(
    { urls: [...BLOCKED_AD_PATTERNS, ...BLOCKED_TELEMETRY_PATTERNS] },
    (details, callback) => {
      const isAdUrl = AD_URL_RE.test(details.url);
      callback({
        cancel: isAdUrl ? cachedBlockAds : cachedBlockTelemetry,
      });
    },
  );

  defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const headers = details.responseHeaders;
    if (headers && details.url.startsWith('https://')) {
      delete headers['content-security-policy-report-only'];
      delete headers['Content-Security-Policy-Report-Only'];
      delete headers['content-security-policy'];
      delete headers['Content-Security-Policy'];

      if (
        !headers['access-control-allow-origin'] &&
        !headers['Access-Control-Allow-Origin']
      ) {
        headers['access-control-allow-origin'] = [
          'https://music.\u0079\u006f\u0075\u0074\u0075\u0062\u0065.com',
        ];
      }
    }

    callback({ cancel: false, responseHeaders: headers });
  });
}

async function createMainWindow() {
  const windowSize = config.get('window-size');
  const windowMaximized = config.get('window-maximized');
  const windowPosition: Electron.Point = config.get('window-position');
  const appVisible = config.get('options.appVisible');

  const electronWindowSettings: BrowserWindowConstructorOptions = {
    icon,
    width: windowSize.width,
    height: windowSize.height,
    minWidth: 325,
    minHeight: 425,
    backgroundColor: '#030303',
    show: appVisible,
    frame: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: TITLEBAR_OVERLAY,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      preload: path.join(__dirname, '..', 'preload', 'preload.cjs'),
      spellcheck: false,
      backgroundThrottling: true,
      ...(isTesting() ? undefined : { sandbox: false }),
    },
  };

  if (windowPosition && windowPosition.x !== -1 && windowPosition.y !== -1) {
    const { x: windowX, y: windowY } = windowPosition;
    const display = screen.getDisplayNearestPoint(windowPosition);
    const primaryDisplay = screen.getPrimaryDisplay();

    const scaleFactor = primaryDisplay.scaleFactor / display.scaleFactor;
    const scaledWidth = Math.floor(windowSize.width * scaleFactor);
    const scaledHeight = Math.floor(windowSize.height * scaleFactor);

    const halfWidth = scaledWidth / 2;
    const halfHeight = scaledHeight / 2;
    const offscreen =
      windowX + halfWidth < display.bounds.x - 8 ||
      windowX + halfWidth > display.bounds.x + display.bounds.width ||
      windowY < display.bounds.y - 8 ||
      windowY + halfHeight > display.bounds.y + display.bounds.height;

    if (!offscreen) {
      electronWindowSettings.width = scaledWidth;
      electronWindowSettings.height = scaledHeight;
      electronWindowSettings.x = windowX;
      electronWindowSettings.y = windowY;
    }
  }

  setupNetworkOptimization();

  const win = new BrowserWindow(electronWindowSettings);
  if (windowMaximized) {
    win.maximize();
  }
  if (config.get('options.alwaysOnTop')) {
    win.setAlwaysOnTop(true);
  }

  // Start fetching YouTube Music immediately before plugins, tray, or menu init
  const urlToLoad = config.get('options.resumeOnStart')
    ? config.get('url')
    : config.defaultConfig.url;

  initTheme(win);
  win.webContents.loadURL(urlToLoad);

  await initHook(win);

  win.on('closed', onClosed);

  const savedTimeouts: Record<
    string,
    ReturnType<typeof setTimeout> | undefined
  > = {};

  function lateSave(
    key: string,
    value: unknown,
    fn: (key: string, value: unknown) => void = config.set,
  ) {
    if (savedTimeouts[key]) {
      clearTimeout(savedTimeouts[key]);
    }

    savedTimeouts[key] = setTimeout(() => {
      fn(key, value);
      savedTimeouts[key] = undefined;
    }, 600);
  }

  win.on('move', () => {
    if (win.isMaximized()) return;
    const [x, y] = win.getPosition();
    lateSave('window-position', { x, y });
  });

  let winWasMaximized: boolean;
  win.on('resize', () => {
    const [width, height] = win.getSize();
    const isMaximized = win.isMaximized();

    if (winWasMaximized !== isMaximized) {
      winWasMaximized = isMaximized;
      config.set('window-maximized', isMaximized);
    }

    if (isMaximized) return;
    lateSave('window-size', { width, height });
  });

  app.on('render-process-gone', (_event, _webContents, details) => {
    showUnresponsiveDialog(win, details);
  });

  win.webContents.on('dom-ready', () => {
    const zoom = win.webContents.getZoomFactor();
    win.setTitleBarOverlay({
      ...TITLEBAR_OVERLAY,
      height: Math.max(28, Math.floor((TITLEBAR_OVERLAY.height ?? 36) * zoom)),
    });
  });

  win.webContents.on('will-redirect', (event) => {
    const parsed = URL.parse(event.url);
    if (
      parsed &&
      parsed.hostname.endsWith(
        '\u0079\u006f\u0075\u0074\u0075\u0062\u0065.com',
      ) &&
      parsed.pathname === '/premium'
    ) {
      event.preventDefault();
      win.webContents.loadURL(
        'https://accounts.google.com/ServiceLogin?ltmpl=music&service=\u0079\u006f\u0075\u0074\u0075\u0062\u0065&continue=https%3A%2F%2Fwww.\u0079\u006f\u0075\u0074\u0075\u0062\u0065.com%2Fsignin%3Faction_handle_signin%3Dtrue%26next%3Dhttps%253A%252F%252Fmusic.\u0079\u006f\u0075\u0074\u0075\u0062\u0065.com%252F',
      );
    }
  });

  return win;
}

app.once('browser-window-created', (_event, win) => {
  if (config.get('options.overrideUserAgent')) {
    const originalUserAgent = win.webContents.userAgent;
    const windowsUserAgent =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36';

    win.webContents.userAgent = windowsUserAgent;
    app.userAgentFallback = windowsUserAgent;

    win.webContents.session.webRequest.onBeforeSendHeaders((details, cb) => {
      if (
        win.webContents.getURL().startsWith('https://accounts.google.com') &&
        details.url.startsWith('https://accounts.google.com')
      ) {
        details.requestHeaders['User-Agent'] = originalUserAgent;
      }
      cb({ requestHeaders: details.requestHeaders });
    });
  }

  setupSongInfo(win);
  setupAppControls();
  setupHdArtworkProvider();

  win.webContents.on(
    'did-fail-load',
    (
      _event,
      errorCode,
      errorDescription,
      validatedURL,
      isMainFrame,
      frameProcessId,
      frameRoutingId,
    ) => {
      if (
        errorCode !== -3 &&
        isMainFrame &&
        !URL.parse(validatedURL)?.hostname?.includes('doubleclick.net')
      ) {
        const log = JSON.stringify(
          {
            error: 'did-fail-load',
            errorCode,
            errorDescription,
            validatedURL,
            isMainFrame,
            frameProcessId,
            frameRoutingId,
          },
          null,
          '\t',
        );
        if (isDev()) console.log(log);
        win.webContents.send('log', log);
        win.webContents.loadFile(ErrorHtmlAsset);
      }
    },
  );

  win.webContents.on('will-prevent-unload', (event) => {
    event.preventDefault();
  });

  const customWindowTitle = config.get('options.customWindowTitle');
  if (customWindowTitle) {
    win.on('page-title-updated', (event) => {
      event.preventDefault();
      win.setTitle(customWindowTitle);
    });
  }
});

app.on('window-all-closed', () => {
  app.quit();
  globalShortcut.unregisterAll();
});

const runDeferredWindowsStartup = (win: BrowserWindow) => {
  const appID = 'com.github.fizray.ytm-fast';
  app.setAppUserModelId(appID);

  app.setLoginItemSettings({
    openAtLogin: config.get('options.startAtLogin'),
  });

  if (config.get('options.autoResetAppCache')) {
    setTimeout(() => {
      session.defaultSession.clearCache();
    }, 20_000);
  }

  const appLocation = process.execPath;
  const appData = app.getPath('appData');
  if (
    !isDev() &&
    !isTesting() &&
    !appLocation.startsWith(path.join(appData, '..', 'Local', 'Temp'))
  ) {
    const shortcutPath = path.join(
      appData,
      'Microsoft',
      'Windows',
      'Start Menu',
      'Programs',
      `${APPLICATION_NAME}.lnk`,
    );
    try {
      const shortcutDetails = shell.readShortcutLink(shortcutPath);
      if (
        shortcutDetails.target !== appLocation ||
        shortcutDetails.appUserModelId !== appID
      ) {
        // oxlint-disable-next-line typescript/only-throw-error
        throw 'needUpdate';
      }
    } catch (error) {
      shell.writeShortcutLink(
        shortcutPath,
        error === 'needUpdate' ? 'update' : 'create',
        {
          target: appLocation,
          cwd: path.dirname(appLocation),
          description: `${APPLICATION_NAME} Desktop App - Windows High-Performance Edition`,
          appUserModelId: appID,
        },
      );
    }
  }

  if (isDev()) {
    import('electron-debug').then(({ default: electronDebug }) => {
      electronDebug({ showDevTools: false });
    });
  }

  if (!isDev() && config.get('options.autoUpdates')) {
    import('electron-updater').then(({ default: electronUpdater }) => {
      electronUpdater.autoUpdater.autoDownload = false;
      electronUpdater.autoUpdater.checkForUpdatesAndNotify();
      electronUpdater.autoUpdater.on('update-available', () => {
        const downloadLink =
          'https://github.com/fizray/ytm-fast/releases/latest';
        const dialogOptions: Electron.MessageBoxOptions = {
          type: 'info',
          buttons: ['OK', 'Download', 'Disable Updates'],
          title: 'Update Available',
          message: 'A new version is available',
          detail: `A new version is available and can be downloaded at ${downloadLink}`,
          defaultId: 1,
          cancelId: 0,
        };

        const dialogPromise = !win.isDestroyed()
          ? dialog.showMessageBox(win, dialogOptions)
          : dialog.showMessageBox(dialogOptions);

        dialogPromise.then((dialogOutput) => {
          if (dialogOutput.response === 1) {
            shell.openExternal(downloadLink);
          } else if (dialogOutput.response === 2) {
            config.set('options.autoUpdates', false);
          }
        });
      });
    });
  }
};

app.whenReady().then(async () => {
  // Force dark Windows 11 DWM chrome, dark menus, and dark native controls
  nativeTheme.themeSource = 'dark';

  if (!isDev()) {
    try {
      prewarmedRendererPayload = getRendererScriptPayload();
    } catch {}
  }

  ipcMain.on('peard:get-bootstrap', (event) => {
    const [scriptPath, script] = getRendererScriptPayload();
    event.returnValue = {
      scriptPath,
      script,
      isDev: isDev(),
      configSnapshot: store.store,
    };
  });

  mainWindow = await createMainWindow();

  const releasePrewarmedPayload = () => {
    prewarmedRendererPayload = null;
  };
  mainWindow.webContents.once('did-finish-load', releasePrewarmedPayload);
  mainWindow.once('hide', releasePrewarmedPayload);

  // Initialize plugins, menu, tray, and protocol after loadURL is already in flight
  Promise.allSettled([
    loadAllMainPlugins(mainWindow),
    setApplicationMenu(mainWindow),
  ]);
  setUpTray(app, mainWindow);
  setupProtocolHandler(mainWindow);
  setupMemoryOptimizer(mainWindow);

  app.on('second-instance', (_, commandLine) => {
    const uri = `${APP_PROTOCOL}://`;
    const protocolArgv = commandLine.find((arg) => arg.startsWith(uri));
    if (protocolArgv) {
      const lastIndex = protocolArgv.endsWith('/') ? -1 : undefined;
      const command = protocolArgv.slice(uri.length, lastIndex);
      const splited = decodeURIComponent(command).split(' ');
      handleProtocol(splited.shift()!, ...splited);
      return;
    }

    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    if (!mainWindow.isVisible()) mainWindow.show();
    mainWindow.focus();
  });

  let forceQuit = false;
  app.on('before-quit', () => {
    forceQuit = true;
  });

  if (config.get('options.tray')) {
    mainWindow.on('close', (event) => {
      if (!forceQuit) {
        event.preventDefault();
        mainWindow?.hide();
      }
    });
  }

  // Defer slow Windows COM shell shortcut, registry login-item, and updater checks
  const winRef = mainWindow;
  setTimeout(() => {
    if (!winRef.isDestroyed()) {
      runDeferredWindowsStartup(winRef);
    }
  }, 2500);
});

function showUnresponsiveDialog(
  win: BrowserWindow,
  details: Electron.RenderProcessGoneDetails,
) {
  if (details) {
    console.error(
      LoggerPrefix,
      `Unresponsive Error!\n${JSON.stringify(details, null, '\t')}`,
    );
  }

  dialog
    .showMessageBox(win, {
      type: 'error',
      title: 'Window Unresponsive',
      message: 'The Application is Unresponsive',
      detail: 'Please choose what to do:',
      buttons: ['Wait', 'Relaunch', 'Quit'],
      cancelId: 0,
    })
    .then((result) => {
      if (result.response === 1) restart();
      else if (result.response === 2) app.quit();
    });
}
