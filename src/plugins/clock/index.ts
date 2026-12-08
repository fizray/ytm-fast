import { type MenuTemplate } from '@/menu';
import { createPlugin } from '@/utils';

import style from './style.css?inline';
import { type ClockPluginConfig } from './types';

const defaultConfig: ClockPluginConfig = {
  enabled: false,
  displaySeconds: false,
  hour12: false,
};

let displaySeconds = defaultConfig.displaySeconds;
let hour12 = defaultConfig.hour12;
let timer: ReturnType<typeof setTimeout> | null = null;
let clockElement: HTMLHeadingElement | null = null;
let formatter: Intl.DateTimeFormat | null = null;

const rebuildFormatter = () => {
  formatter = new Intl.DateTimeFormat('en-US', {
    hour12,
    hour: 'numeric',
    minute: '2-digit',
    second: displaySeconds ? '2-digit' : undefined,
  });
};

const clearTickTimer = () => {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
};

const scheduleNextTick = () => {
  clearTickTimer();
  if (document.hidden) return;

  const now = new Date();
  if (clockElement && formatter) {
    clockElement.textContent = formatter.format(now);
  }

  const msToNextMinute = (60 - now.getSeconds()) * 1000;
  const delay = displaySeconds
    ? 1000 - now.getMilliseconds() + 10
    : msToNextMinute - now.getMilliseconds() + 50;

  timer = setTimeout(scheduleNextTick, delay);
};

const handleVisibilityChange = () => {
  if (document.hidden) {
    clearTickTimer();
  } else {
    scheduleNextTick();
  }
};

export default createPlugin({
  name: () => 'Clock',
  description: () => 'Add a lightweight clock to the navigation bar',
  restartNeeded: false,
  config: defaultConfig,
  stylesheets: [style],
  menu: async ({ getConfig, setConfig }): Promise<MenuTemplate> => {
    const config = await getConfig();

    return [
      {
        label: 'Format',
        submenu: [
          {
            label: 'Display seconds',
            type: 'checkbox',
            checked: config.displaySeconds,
            click(item) {
              setConfig({ displaySeconds: item.checked });
            },
          },
          {
            label: '24-hour format',
            type: 'checkbox',
            checked: !config.hour12,
            click(item) {
              setConfig({ hour12: !item.checked });
            },
          },
        ],
      },
    ];
  },
  renderer: {
    async start({ getConfig }) {
      const config = await getConfig();
      displaySeconds = config.displaySeconds;
      hour12 = config.hour12;

      clockElement?.remove();
      const heading = document.createElement('h1');
      heading.className = 'clock';
      clockElement = heading;

      rebuildFormatter();
      document.addEventListener('visibilitychange', handleVisibilityChange, {
        passive: true,
      });
      scheduleNextTick();

      document.querySelector('.center-content')?.append(heading);
    },

    onConfigChange(newConfig) {
      displaySeconds = newConfig.displaySeconds;
      hour12 = newConfig.hour12;
      rebuildFormatter();
      scheduleNextTick();
    },

    stop() {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      clearTickTimer();
      clockElement?.remove();
      clockElement = null;
    },
  },
});
