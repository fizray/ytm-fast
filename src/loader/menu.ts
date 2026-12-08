import { deepmerge } from 'deepmerge-ts';
import { allPlugins } from 'virtual:plugins';

import * as config from '@/config';
import { setApplicationMenu } from '@/menu';
import { LoggerPrefix } from '@/utils';

import type { MenuContext } from '@/types/contexts';
import type { PluginConfig } from '@/types/plugins';
import type { BrowserWindow, MenuItemConstructorOptions } from 'electron';

const menuTemplateMap: Record<string, MenuItemConstructorOptions[]> = {};

const createContext = (
  id: string,
  win: BrowserWindow,
): MenuContext<PluginConfig> => ({
  getConfig: async () =>
    deepmerge(
      (await allPlugins())[id]?.config ?? { enabled: false },
      config.get(`plugins.${id}`) ?? {},
    ) as PluginConfig,
  setConfig: async (newConfig) => {
    config.setPartial(
      `plugins.${id}`,
      newConfig,
      (await allPlugins())[id]?.config,
    );
  },
  window: win,
  refresh: async () => {
    await setApplicationMenu(win);
  },
});

export const forceLoadMenuPlugin = async (id: string, win: BrowserWindow) => {
  try {
    const plugin = (await allPlugins())[id];
    if (!plugin?.menu) return;

    const result = await plugin.menu(createContext(id, win));
    if (result.length > 0) {
      menuTemplateMap[id] = result;
    }
  } catch (err) {
    console.error(
      LoggerPrefix,
      `Failed to initialize plugin "${id}::menu"`,
      err,
    );
  }
};

export const loadAllMenuPlugins = async (win: BrowserWindow) => {
  const pluginConfigs = config.plugins.getPlugins();
  const tasks: Promise<void>[] = [];

  for (const [pluginId, pluginDef] of Object.entries(await allPlugins())) {
    const pluginConfig = deepmerge(
      pluginDef.config ?? { enabled: false },
      pluginConfigs[pluginId] ?? {},
    );

    if (pluginConfig.enabled) {
      tasks.push(forceLoadMenuPlugin(pluginId, win));
    }
  }

  await Promise.allSettled(tasks);
};

export const getMenuTemplate = (
  id: string,
): MenuItemConstructorOptions[] | undefined => menuTemplateMap[id];

export const getAllMenuTemplate = () => menuTemplateMap;
