/**
 * Which app version is live in the App Store right now.
 *
 * A new mode (like "What Would You Do?") is hidden from older builds while its
 * app version is still in review: they could only answer it with "please
 * update", and there would be no update yet. Once the store serves that
 * version, older builds see the mode as a normal category, and starting it
 * tells them to update, which nudges them to the new build.
 *
 * The live version comes from Apple's public lookup API, cached and refreshed
 * in the background. Unknown (lookup never answered) counts as "not released",
 * so a failing lookup only keeps the mode hidden, as before.
 */

const APP_STORE_ID = "6754946265";
const LOOKUP_URL = `https://itunes.apple.com/lookup?id=${APP_STORE_ID}&country=us`;
const REFRESH_MS = 10 * 60 * 1000;
const RETRY_MS = 60 * 1000;
const TIMEOUT_MS = 5000;

/** The first app version that can play each mode added after 1.0.17. */
export const MODE_FIRST_VERSION: Record<string, string> = {
  scenario: "1.1.0",
};

export const compareVersions = (a: string, b: string): number => {
  const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
};

type FetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<{
  ok: boolean;
  json: () => Promise<any>;
}>;

let liveVersion: string | null = null;
let nextRefreshAt = 0;
let refreshing: Promise<unknown> | null = null;

/** Asks Apple for the live version; keeps the last known one on any failure. */
export async function refreshStoreVersion(fetchImpl: FetchLike = fetch as any): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(LOOKUP_URL, { signal: controller.signal });
    if (!res.ok) throw new Error("lookup failed");
    const data = await res.json();
    const version = data?.results?.[0]?.version;
    if (typeof version !== "string" || !/^\d+(\.\d+)*$/.test(version)) {
      throw new Error("no version in lookup");
    }
    liveVersion = version;
    nextRefreshAt = Date.now() + REFRESH_MS;
  } catch {
    nextRefreshAt = Date.now() + RETRY_MS;
  } finally {
    clearTimeout(timer);
  }
  return liveVersion;
}

/**
 * The live store version as last seen (null until the first lookup answers).
 * STORE_VERSION_OVERRIDE (e.g. "1.1.0" or "0") pins it for tests or as a kill switch.
 */
export function storeVersion(): string | null {
  const override = process.env.STORE_VERSION_OVERRIDE;
  if (override) return override;
  if (Date.now() >= nextRefreshAt && !refreshing) {
    refreshing = refreshStoreVersion().finally(() => {
      refreshing = null;
    });
  }
  return liveVersion;
}

/** True once the store serves a build that can play `mode`. */
export function modeReleased(mode: string, version: string | null = storeVersion()): boolean {
  const first = MODE_FIRST_VERSION[mode];
  if (!first) return true;
  return version !== null && compareVersions(version, first) >= 0;
}

/** Test helper. */
export function resetStoreVersionForTests(version: string | null = null): void {
  liveVersion = version;
  nextRefreshAt = version === null ? 0 : Date.now() + REFRESH_MS;
  refreshing = null;
}
