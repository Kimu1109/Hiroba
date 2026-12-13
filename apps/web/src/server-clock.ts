/**
 * The server's clock (D65): timers show "server now − startedAt", so every
 * device shows the same time however wrong its own clock is.
 *
 * The offset is measured a few times (keeping the fastest round trip, whose
 * midpoint is the best guess) on first use and every 5 minutes.
 */
import { togetherApi } from "./api.ts";

let offset = 0;
let measuring: Promise<void> | null = null;
let last = 0;

async function measure() {
  let best = Infinity;
  for (let i = 0; i < 3; i++) {
    const t0 = Date.now();
    try {
      const { now } = await togetherApi.time();
      const t1 = Date.now();
      if (t1 - t0 < best) {
        best = t1 - t0;
        offset = now - (t0 + t1) / 2;
      }
    } catch {
      return; // offline (or the local bench board): keep the device's clock
    }
  }
  last = Date.now();
}

/** Start (or refresh) the measurement; cheap to call often. */
export function syncClock(): Promise<void> {
  if (!measuring || Date.now() - last > 5 * 60_000) measuring = measure();
  return measuring;
}

/** Now, on the server's clock (ms). */
export const serverNow = () => Date.now() + offset;
