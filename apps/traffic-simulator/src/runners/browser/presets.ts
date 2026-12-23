import type { DeviceProfile, NetworkProfile } from "../../types.ts";

export const NETWORK_PRESETS: Record<
  Exclude<NetworkProfile, "none">,
  { offline: boolean; downloadThroughput: number; uploadThroughput: number; latency: number }
> = {
  "4g": {
    offline: false,
    downloadThroughput: Math.floor((4.0 * 1024 * 1024) / 8), // Fast 4G (~4 Mbps)
    uploadThroughput: Math.floor((1.5 * 1024 * 1024) / 8),
    latency: 80,
  },
  "slow-4g": {
    offline: false,
    downloadThroughput: Math.floor((1.6 * 1024 * 1024) / 8), // Slow 4G (~1.6 Mbps)
    uploadThroughput: Math.floor((750 * 1024) / 8),
    latency: 150,
  },
};

export const DEVICE_PRESETS: Record<
  DeviceProfile,
  { viewport: { width: number; height: number }; isMobile: boolean; hasTouch: boolean }
> = {
  desktop: {
    viewport: { width: 1366, height: 860 },
    isMobile: false,
    hasTouch: false,
  },
  mobile: {
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  },
};
