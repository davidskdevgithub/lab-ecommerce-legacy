import type { BrowserContext, Page } from "@playwright/test";

export const BASE_URL = (process.env.BASE_URL || "http://localhost:3000").replace(/\/$/, "");
export const API_URL = (process.env.API_URL || "http://localhost:8080").replace(/\/$/, "");
export const SYNTHETIC_TRAFFIC_KEY =
  process.env.SYNTHETIC_TRAFFIC_KEY || "dev-synthetic-key-change-me";
export const ENFORCE_MOBILE_SMOKE = process.env.ENFORCE_MOBILE_SMOKE === "1";
export const ENFORCE_A11Y_GATE = process.env.ENFORCE_A11Y_GATE === "1";

export async function attachSyntheticRouting(context: BrowserContext): Promise<void> {
  const trustedOrigins = new Set<string>();
  for (const raw of [BASE_URL, API_URL]) {
    try {
      trustedOrigins.add(new URL(raw).origin);
    } catch {
      // Ignore malformed URLs
    }
  }

  await context.route("**/*", async (route) => {
    const req = route.request();
    try {
      if (trustedOrigins.has(new URL(req.url()).origin)) {
        await route.continue({
          headers: {
            ...req.headers(),
            "x-synthetic-traffic-key": SYNTHETIC_TRAFFIC_KEY,
          },
        });
        return;
      }
    } catch {
      // Ignore non-HTTP URLs
    }
    await route.continue();
  });
}

export interface Http5xxEntry {
  status: number;
  url: string;
}

export function trackUnexpectedHttp5xx(page: Page): Http5xxEntry[] {
  const failures: Http5xxEntry[] = [];
  page.on("response", (res) => {
    if (res.status() >= 500) {
      failures.push({ status: res.status(), url: res.url() });
    }
  });
  return failures;
}

export const ALLOW_REMOTE_SYNTHETIC_CLEANUP =
  process.env.ALLOW_REMOTE_SYNTHETIC_CLEANUP === "1";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export function isLoopbackUrl(rawUrl: string): boolean {
  try {
    return LOOPBACK_HOSTS.has(new URL(rawUrl).hostname.toLowerCase());
  } catch {
    return false;
  }
}

export async function cleanupSyntheticData(): Promise<{
  ok: boolean;
  status: number;
  body: string;
}> {
  if (!isLoopbackUrl(API_URL) && !ALLOW_REMOTE_SYNTHETIC_CLEANUP) {
    return {
      ok: true,
      status: 0,
      body: `skipped (non-loopback API_URL=${API_URL}; set ALLOW_REMOTE_SYNTHETIC_CLEANUP=1 to override)`,
    };
  }

  const res = await fetch(`${API_URL}/api/synthetic/cleanup`, {
    method: "DELETE",
    headers: {
      "x-synthetic-traffic-key": SYNTHETIC_TRAFFIC_KEY,
    },
  });
  const body = await res.text();
  return { ok: res.ok, status: res.status, body };
}
