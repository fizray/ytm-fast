import prompt, { type KeybindOptions } from 'custom-electron-prompt';
import { globalShortcut, type MenuItem } from 'electron';

import promptOptions from '@/providers/prompt-options';
import { createPlugin } from '@/utils';

import { overrideListener } from './override';
import { onConfigChange, onPlayerApiReady } from './renderer';
import hudStyle from './volume-hud.css?inline';

export type PreciseVolumePluginConfig = {
  enabled: boolean;
  steps: number;
  arrowsShortcut: boolean;
  globalShortcuts: {
    volumeUp: string;
    volumeDown: string;
  };
  savedVolume: number | undefined;
};

const defaultConfig: PreciseVolumePluginConfig = {
  enabled: true,
  steps: 1,
  arrowsShortcut: true,
  globalShortcuts: {
    volumeUp: '',
    volumeDown: '',
  },
  savedVolume: undefined,
};

export default createPlugin({
  name: () => 'Precise Volume',
  description: () =>
    'Control volume precisely with mousewheel and hotkeys plus a custom HUD',
  restartNeeded: true,
  config: defaultConfig,
  stylesheets: [hudStyle],
  menu: async ({ setConfig, getConfig, window }) => {
    const config = await getConfig();

    function changeOptions(
      changedOptions: Partial<PreciseVolumePluginConfig>,
      options: PreciseVolumePluginConfig,
    ) {
      Object.assign(options, changedOptions);
      setConfig(options);
    }

    const kb = (
      label_: string,
      value_: string,
      default_: string,
    ): KeybindOptions => ({
      value: value_,
      label: label_,
      default: default_ || undefined,
    });

    async function promptVolumeSteps(options: PreciseVolumePluginConfig) {
      const output = await prompt(
        {
          title: 'Volume Steps',
          label: 'Choose volume increase/decrease steps',
          value: options.steps || 1,
          type: 'counter',
          counterOptions: { minimum: 0, maximum: 100, multiFire: true },
          width: 380,
          ...promptOptions(),
        },
        window,
      );

      if (output || output === 0) {
        changeOptions({ steps: output }, options);
      }
    }

    async function promptGlobalShortcuts(
      options: PreciseVolumePluginConfig,
      item: MenuItem,
    ) {
      const output = await prompt(
        {
          title: 'Global Volume Shortcuts',
          label: 'Choose global volume shortcuts:',
          type: 'keybind',
          keybindOptions: [
            kb(
              'Increase Volume',
              'volumeUp',
              options.globalShortcuts?.volumeUp,
            ),
            kb(
              'Decrease Volume',
              'volumeDown',
              options.globalShortcuts?.volumeDown,
            ),
          ],
          ...promptOptions(),
        },
        window,
      );

      if (output) {
        const newGlobalShortcuts = { volumeUp: '', volumeDown: '' };
        for (const { value, accelerator } of output) {
          newGlobalShortcuts[value as keyof typeof newGlobalShortcuts] =
            accelerator;
        }

        changeOptions({ globalShortcuts: newGlobalShortcuts }, options);

        item.checked =
          Boolean(options.globalShortcuts.volumeUp) ||
          Boolean(options.globalShortcuts.volumeDown);
      } else {
        item.checked = !item.checked;
      }
    }

    return [
      {
        label: 'Local arrowkeys controls',
        type: 'checkbox',
        checked: Boolean(config.arrowsShortcut),
        click(item) {
          changeOptions({ arrowsShortcut: item.checked }, config);
        },
      },
      {
        label: 'Global Hotkeys',
        type: 'checkbox',
        checked: Boolean(
          config.globalShortcuts?.volumeUp ||
          config.globalShortcuts?.volumeDown,
        ),
        click: (item) => promptGlobalShortcuts(config, item),
      },
      {
        label: 'Set Custom Volume Steps',
        click: () => promptVolumeSteps(config),
      },
    ];
  },

  async backend({ getConfig, ipc }) {
    const config = await getConfig();

    if (config.globalShortcuts?.volumeUp) {
      globalShortcut.register(config.globalShortcuts.volumeUp, () =>
        ipc.send('changeVolume', true),
      );
    }

    if (config.globalShortcuts?.volumeDown) {
      globalShortcut.register(config.globalShortcuts.volumeDown, () =>
        ipc.send('changeVolume', false),
      );
    }
  },

  renderer: {
    start() {
      overrideListener();
    },
    onPlayerApiReady,
    onConfigChange,
  },
});
