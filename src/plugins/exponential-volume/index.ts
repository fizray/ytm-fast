import { createPlugin } from '@/utils';

import type { MusicPlayer } from '@/types/music-player';

export default createPlugin({
  name: () => 'Exponential Volume',
  description: () =>
    'Makes the volume slider exponential for finer control at lower volumes',
  restartNeeded: true,
  config: {
    enabled: true,
  },
  renderer: {
    onPlayerApiReady(playerApi) {
      const syncVolume = (api: MusicPlayer, retries = 0) => {
        if (api.getPlayerState() === 3 && retries < 60) {
          requestAnimationFrame(() => syncVolume(api, retries + 1));
          return;
        }
        api.setVolume(api.getVolume());
      };

      const EXPONENT = 3;
      const storedOriginalVolumes = new WeakMap<HTMLMediaElement, number>();
      const propertyDescriptor = Object.getOwnPropertyDescriptor(
        HTMLMediaElement.prototype,
        'volume',
      );

      if (!propertyDescriptor?.get || !propertyDescriptor?.set) return;

      Object.defineProperty(HTMLMediaElement.prototype, 'volume', {
        get(this: HTMLMediaElement) {
          const lowVolume = (propertyDescriptor.get?.call(this) as number) ?? 0;
          const calculatedOriginalVolume = lowVolume ** (1 / EXPONENT);
          const storedOriginalVolume = storedOriginalVolumes.get(this) ?? 0;

          return Math.abs(storedOriginalVolume - calculatedOriginalVolume) <
            0.01
            ? storedOriginalVolume
            : calculatedOriginalVolume;
        },
        set(this: HTMLMediaElement, originalVolume: number) {
          storedOriginalVolumes.set(this, originalVolume);
          propertyDescriptor.set?.call(this, originalVolume ** EXPONENT);
        },
      });

      syncVolume(playerApi);
    },
  },
});
