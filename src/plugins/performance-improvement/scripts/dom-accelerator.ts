const PRECONNECT_ORIGINS = [
  'https://lh3.googleusercontent.com',
  'https://i.ytimg.com',
  'https://yt3.ggpht.com',
  'https://is1-ssl.mzstatic.com',
  'https://e-cdns-images.dzcdn.net',
];

const BLOCKED_BEACON_SUBSTRINGS = [
  '/youtubei/v1/log_event',
  '/api/stats/qoe',
  '/ptracking',
  '/pagead/',
  '/pcs/activeview',
  'doubleclick.net',
  'google-analytics.com',
  'googlesyndication.com',
];

let preconnectInstalled = false;
let beaconPatched = false;

export const injectPreconnectHints = () => {
  if (preconnectInstalled) return;
  const head = document.head;
  if (!head) return;
  preconnectInstalled = true;

  const fragment = document.createDocumentFragment();
  for (const origin of PRECONNECT_ORIGINS) {
    if (head.querySelector(`link[rel="preconnect"][href="${origin}"]`)) {
      continue;
    }

    const preconnect = document.createElement('link');
    preconnect.rel = 'preconnect';
    preconnect.href = origin;
    preconnect.crossOrigin = 'anonymous';
    fragment.appendChild(preconnect);

    const dns = document.createElement('link');
    dns.rel = 'dns-prefetch';
    dns.href = origin;
    fragment.appendChild(dns);
  }
  head.appendChild(fragment);
};

export const patchTelemetryBeacon = () => {
  if (beaconPatched) return;
  const nativeSendBeacon = navigator.sendBeacon?.bind(navigator);
  if (!nativeSendBeacon) return;
  beaconPatched = true;

  navigator.sendBeacon = (
    url: string | URL,
    data?: BodyInit | null,
  ): boolean => {
    const target = typeof url === 'string' ? url : url.toString();
    for (const pattern of BLOCKED_BEACON_SUBSTRINGS) {
      if (target.includes(pattern)) {
        return true;
      }
    }
    return nativeSendBeacon(url, data);
  };
};
