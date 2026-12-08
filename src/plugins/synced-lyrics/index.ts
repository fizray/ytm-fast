import { createPlugin } from '@/utils';

import { backend } from './backend';
import { menu } from './menu';
import { renderer } from './renderer';
import style from './style.css?inline';
import { DEFAULT_CONFIG } from './types';

export default createPlugin({
  name: () => 'Synced Lyrics',
  description: () =>
    'Word-by-word and syllable-synced lyrics inspired by BitChord with verified providers and anti-gibberish filtering',
  restartNeeded: false,
  config: DEFAULT_CONFIG,
  stylesheets: [style],
  backend,
  menu,
  renderer,
});
