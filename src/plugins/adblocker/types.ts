export interface AdblockerPluginConfig {
  enabled: boolean;
  blockNetworkAds: boolean;
  prunePlayerAds: boolean;
  hideUpsells: boolean;
  autoSkipFallback: boolean;
}

export const DEFAULT_ADBLOCKER_CONFIG: AdblockerPluginConfig = {
  enabled: true,
  blockNetworkAds: true,
  prunePlayerAds: true,
  hideUpsells: true,
  autoSkipFallback: true,
};
