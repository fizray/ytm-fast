import {
  contextBridge,
  ipcRenderer,
  type IpcRendererEvent,
  webFrame,
} from 'electron';

// @ts-expect-error dummy customElements guard before Polymer loads
globalThis.customElements = { define() {} };

new MutationObserver((mutations, observer) => {
  for (const mutation of mutations) {
    for (const node of mutation.addedNodes) {
      const elem = node as HTMLElement;
      if (elem.tagName !== 'SCRIPT') continue;

      const script = elem as HTMLScriptElement;
      if (
        !script.getAttribute('src')?.endsWith('custom-elements-es5-adapter.js')
      ) {
        continue;
      }

      script.remove();
      observer.disconnect();
      return;
    }
  }
}).observe(document, { subtree: true, childList: true });

interface BootstrapPayload {
  scriptPath: string | null;
  script: string;
  isDev: boolean;
  configSnapshot: Record<string, unknown>;
}

const bootstrap = ipcRenderer.sendSync(
  'peard:get-bootstrap',
) as BootstrapPayload;

const configCache: Record<string, unknown> = bootstrap.configSnapshot ?? {};

const getByPath = (obj: Record<string, unknown>, pathKey: string): unknown => {
  const parts = pathKey.split('.');
  let current: unknown = obj;
  for (const part of parts) {
    if (!current || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
};

ipcRenderer.on(
  'config-changed',
  (_event, id: string, newConfig: Record<string, unknown>) => {
    const pluginsObj = (configCache.plugins ?? {}) as Record<string, unknown>;
    pluginsObj[id] = newConfig;
    configCache.plugins = pluginsObj;
  },
);

contextBridge.exposeInMainWorld('mainConfig', {
  get: (key: string) => getByPath(configCache, key),
  plugins: {
    getPlugins: () =>
      (configCache.plugins ?? {}) as Record<string, Record<string, unknown>>,
    isEnabled: (plugin: string) => {
      const pluginsObj = (configCache.plugins ?? {}) as Record<
        string,
        { enabled?: boolean } | undefined
      >;
      return Promise.resolve(Boolean(pluginsObj[plugin]?.enabled));
    },
  },
});

contextBridge.exposeInMainWorld('isDev', bootstrap.isDev);
contextBridge.exposeInMainWorld('ipcRenderer', {
  on: (
    channel: string,
    listener: (event: IpcRendererEvent, ...args: unknown[]) => void,
  ) => ipcRenderer.on(channel, listener),
  off: (channel: string, listener: (...args: unknown[]) => void) =>
    ipcRenderer.off(channel, listener),
  once: (
    channel: string,
    listener: (event: IpcRendererEvent, ...args: unknown[]) => void,
  ) => ipcRenderer.once(channel, listener),
  send: (channel: string, ...args: unknown[]) =>
    ipcRenderer.send(channel, ...args),
  removeListener: (channel: string, listener: (...args: unknown[]) => void) =>
    ipcRenderer.removeListener(channel, listener),
  removeAllListeners: (channel: string) =>
    ipcRenderer.removeAllListeners(channel),
  invoke: async (channel: string, ...args: unknown[]): Promise<unknown> =>
    ipcRenderer.invoke(channel, ...args),
  sendSync: (channel: string, ...args: unknown[]): unknown =>
    ipcRenderer.sendSync(channel, ...args),
  sendToHost: (channel: string, ...args: unknown[]) =>
    ipcRenderer.sendToHost(channel, ...args),
});
contextBridge.exposeInMainWorld('reload', () =>
  ipcRenderer.send('peard:reload'),
);
contextBridge.exposeInMainWorld(
  'ELECTRON_RENDERER_URL',
  process.env.ELECTRON_RENDERER_URL,
);

if (bootstrap.scriptPath) {
  webFrame.executeJavaScriptInIsolatedWorld(
    0,
    [
      {
        code: bootstrap.script,
        url: bootstrap.scriptPath,
      },
    ],
    true,
  );
} else {
  webFrame.executeJavaScript(bootstrap.script, true);
}
