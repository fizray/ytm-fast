import { deepmerge } from 'deepmerge-ts';
import { rendererPlugins } from 'virtual:plugins';

import { LoggerPrefix, startPlugin, stopPlugin } from '@/utils';

import type { RendererContext } from '@/types/contexts';
import type { PluginConfig, PluginDef } from '@/types/plugins';

const adoptedSheetMap: Record<string, CSSStyleSheet[]> = {};
const loadedPluginMap: Record<
  string,
  PluginDef<unknown, unknown, unknown>
> = {};

export const createContext = <Config extends PluginConfig>(
  id: string,
): RendererContext<Config> => ({
  getConfig: () =>
    window.ipcRenderer.invoke('peard:get-config', id) as Promise<Config>,
  setConfig: async (newConfig) => {
    await window.ipcRenderer.invoke('peard:set-config', id, newConfig);
  },
  ipc: {
    send: (event: string, ...args: unknown[]) => {
      window.ipcRenderer.send(event, ...args);
    },
    invoke: (event: string, ...args: unknown[]) =>
      window.ipcRenderer.invoke(event, ...args),
    on: (event: string, listener: CallableFunction) => {
      window.ipcRenderer.on(event, (_, ...args: unknown[]) => {
        // oxlint-disable-next-line typescript/no-unsafe-call
        listener(...args);
      });
    },
    removeAllListeners: (event: string) => {
      window.ipcRenderer.removeAllListeners(event);
    },
  },
});

export const forceUnloadRendererPlugin = async (id: string) => {
  const sheets = adoptedSheetMap[id];
  if (sheets?.length) {
    const sheetSet = new Set(sheets);
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter(
      (s) => !sheetSet.has(s),
    );
    delete adoptedSheetMap[id];
  }

  delete loadedPluginMap[id];

  const plugin = (await rendererPlugins())[id];
  if (!plugin) return;

  const hasStopped = await stopPlugin(id, plugin, {
    ctx: 'renderer',
    context: createContext(id),
  });
  if (!hasStopped && !(hasStopped === null && plugin.renderer)) {
    console.error(LoggerPrefix, `Failed to unload plugin "${id}"`);
  }
};

export const forceLoadRendererPlugin = async (id: string) => {
  const plugin = (await rendererPlugins())[id];
  if (!plugin) return;

  const hasEvaled = await startPlugin(id, plugin, {
    ctx: 'renderer',
    context: createContext(id),
  });

  if (
    hasEvaled ||
    plugin.stylesheets ||
    (hasEvaled === null &&
      typeof plugin.renderer !== 'function' &&
      plugin.renderer)
  ) {
    loadedPluginMap[id] = plugin;

    if (plugin.stylesheets?.length) {
      const styleSheetList = plugin.stylesheets.map((style) => {
        const styleSheet = new CSSStyleSheet();
        styleSheet.replaceSync(style);
        return styleSheet;
      });
      adoptedSheetMap[id] = styleSheetList;
      document.adoptedStyleSheets = [
        ...document.adoptedStyleSheets,
        ...styleSheetList,
      ];
    }
  } else {
    console.error(LoggerPrefix, `Failed to initialize plugin "${id}"`);
  }
};

export const loadAllRendererPlugins = async () => {
  const pluginConfigs = window.mainConfig.plugins.getPlugins();
  const tasks: Promise<void>[] = [];

  for (const [pluginId, pluginDef] of Object.entries(await rendererPlugins())) {
    const pluginConfig = deepmerge(
      pluginDef.config,
      pluginConfigs[pluginId] ?? {},
    );

    if (pluginConfig.enabled) {
      tasks.push(forceLoadRendererPlugin(pluginId));
    } else if (loadedPluginMap[pluginId]) {
      tasks.push(forceUnloadRendererPlugin(pluginId));
    }
  }

  await Promise.allSettled(tasks);
};

export const unloadAllRendererPlugins = async () => {
  await Promise.allSettled(
    Object.keys(loadedPluginMap).map((id) => forceUnloadRendererPlugin(id)),
  );
};

export const getLoadedRendererPlugin = (
  id: string,
): PluginDef<unknown, unknown, unknown> | undefined => loadedPluginMap[id];

export const getAllLoadedRendererPlugins = () => loadedPluginMap;
