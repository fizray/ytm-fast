import '@total-typescript/ts-reset';

import type * as config from './config';
import type { VideoDataChanged } from '@/types/video-data-changed';
import type { ipcRenderer as electronIpcRenderer } from 'electron';
import type { trustedTypes } from 'trusted-types';

declare global {
  interface Compressor {
    audioSource: MediaElementAudioSourceNode;
    audioContext: AudioContext;
  }

  interface DocumentEventMap {
    'peard:audio-can-play': CustomEvent<Compressor>;
    'videodatachange': CustomEvent<VideoDataChanged>;
  }

  interface Window {
    trustedTypes?: typeof trustedTypes;
    ipcRenderer: typeof electronIpcRenderer;
    mainConfig: typeof config;
    isDev: boolean;
    ELECTRON_RENDERER_URL: string | undefined;
    _lact: number;
    navigation: Navigation;
    reload: () => void;
  }
}
