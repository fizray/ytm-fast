const AD_ARRAY_KEYS = ['adPlacements', 'playerAds', 'adSlots'] as const;
const AD_DELETE_KEYS = [
  'adBreakHeartbeatParams',
  'adBreakParams',
  'adSafetyReason',
] as const;

const UPSELL_KEYS = new Set([
  'mealbarPromoRenderer',
  'statementBannerRenderer',
  'upsellDialogRenderer',
  'musicPromoBannerRenderer',
  'promotedSparklesWebRenderer',
  'adSlotRenderer',
]);

let pruneEnabled = true;
let upsellPruneEnabled = true;
let installed = false;

function hasAnyAdKey(obj: Record<string, unknown>): boolean {
  return (
    'adPlacements' in obj ||
    'playerAds' in obj ||
    'adSlots' in obj ||
    'adBreakHeartbeatParams' in obj ||
    'adBreakParams' in obj ||
    'playerResponse' in obj ||
    'auxiliaryUi' in obj ||
    'onResponseReceivedActions' in obj ||
    'frameworkUpdates' in obj
  );
}

export function pruneAdData(value: unknown, depth = 0): void {
  if (!value || typeof value !== 'object' || depth > 8) return;

  if (Array.isArray(value)) {
    for (let i = value.length - 1; i >= 0; i--) {
      const item = value[i];
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        const rec = item as Record<string, unknown>;
        if (upsellPruneEnabled) {
          let isPromo = false;
          for (const key of UPSELL_KEYS) {
            if (key in rec) {
              isPromo = true;
              break;
            }
          }
          if (isPromo) {
            value.splice(i, 1);
            continue;
          }
        }
        if (depth < 6) pruneAdData(rec, depth + 1);
      }
    }
    return;
  }

  const obj = value as Record<string, unknown>;

  for (const key of AD_ARRAY_KEYS) {
    if (Array.isArray(obj[key]) && obj[key].length > 0) {
      obj[key] = [];
    }
  }

  for (const key of AD_DELETE_KEYS) {
    if (key in obj) {
      delete obj[key];
    }
  }

  if (upsellPruneEnabled) {
    for (const key of UPSELL_KEYS) {
      if (key in obj) {
        delete obj[key];
      }
    }
  }

  if ('playerResponse' in obj) {
    pruneAdData(obj.playerResponse, depth + 1);
  }
  if ('auxiliaryUi' in obj) {
    pruneAdData(obj.auxiliaryUi, depth + 1);
  }
  if ('messageRenderers' in obj) {
    pruneAdData(obj.messageRenderers, depth + 1);
  }
  if ('onResponseReceivedActions' in obj) {
    pruneAdData(obj.onResponseReceivedActions, depth + 1);
  }
  if ('contents' in obj && depth < 4) {
    pruneAdData(obj.contents, depth + 1);
  }
}

export function updatePrunerOptions(
  pruneAds: boolean,
  hideUpsells: boolean,
): void {
  pruneEnabled = pruneAds;
  upsellPruneEnabled = hideUpsells;
}

export function installJsonAdPruner(): void {
  if (installed) return;
  installed = true;

  // Prune any already-hydrated YouTube Music globals
  const win = window as unknown as Record<string, unknown>;
  if (pruneEnabled) {
    if (win.ytInitialPlayerResponse) pruneAdData(win.ytInitialPlayerResponse);
    if (win.ytInitialData) pruneAdData(win.ytInitialData);
  }

  // Hook Response.prototype.json (fast path for /youtubei/v1/player, /next, /browse)
  // oxlint-disable-next-line typescript/unbound-method
  const nativeResponseJson = Response.prototype.json;
  Response.prototype.json = async function patchedJson(
    this: Response,
  ): Promise<unknown> {
    const data: unknown = await nativeResponseJson.call(this);
    if (
      pruneEnabled &&
      data &&
      typeof data === 'object' &&
      !Array.isArray(data)
    ) {
      const rec = data as Record<string, unknown>;
      if (hasAnyAdKey(rec)) {
        pruneAdData(rec);
      }
    }
    return data;
  };

  // Hook JSON.parse for inline/XHR player responses (zero overhead when string has no ad keys)
  const nativeJsonParse = JSON.parse.bind(JSON);
  JSON.parse = ((
    text: string,
    reviver?: (this: unknown, key: string, value: unknown) => unknown,
  ): unknown => {
    const parsed: unknown = nativeJsonParse(text, reviver);
    if (
      pruneEnabled &&
      typeof text === 'string' &&
      text.length > 200 &&
      (text.includes('"adPlacements"') ||
        text.includes('"playerAds"') ||
        text.includes('"adSlots"') ||
        (upsellPruneEnabled && text.includes('PromoRenderer')))
    ) {
      pruneAdData(parsed);
    }
    return parsed;
  }) as typeof JSON.parse;
}
