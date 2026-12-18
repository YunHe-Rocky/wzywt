import { performance } from "node:perf_hooks";
import process from "node:process";

// Next bundles middleware and route modules separately. Only a validated, public
// budget is shared across those copies. No credentials or SDK live in the bundle.
const key = Symbol.for("wzywt.yunaxis.budget.v1");
const levels = new Set(["normal", "warm", "hot", "critical"]);
const state = Reflect.get(process, key) ?? { owner: null };
Reflect.set(process, key, state);

export function yunaxisBudget() {
  const owner = state.owner;
  return owner && owner.now() < owner.expiresAt ? owner.value : null;
}

function validated(reply) {
  const { level, foregroundScale, backgroundConcurrency, backgroundDelayMs, reclaimIdle } = reply;
  if (!levels.has(level) || !Number.isFinite(foregroundScale) || foregroundScale <= 0 || foregroundScale > 1 ||
    !Number.isSafeInteger(backgroundConcurrency) || backgroundConcurrency < 0 ||
    !/^(0|[1-9]\d{0,4})$/.test(String(backgroundDelayMs)) || Number(backgroundDelayMs) > 60_000 ||
    typeof reclaimIdle !== "boolean") throw new Error("Invalid YunAxis budget");
  return Object.freeze({ level, foregroundScale, backgroundConcurrency, backgroundDelayMs: Number(backgroundDelayMs), reclaimIdle });
}

/**
 * @param {{read: (signal: AbortSignal) => Promise<object>, now?: () => number,
 *          intervalMs?: number, onStatus?: (available: boolean) => void}} options
 */
export function pollYunaxis({ read, now = () => performance.now(), intervalMs = 1_000, onStatus = () => {} }) {
  if (state.owner) throw new Error("YunAxis poller already active");
  const owner = { expiresAt: 0, value: null, now };
  state.owner = owner;
  const lifetime = new AbortController();
  let timer, healthy;
  const poll = async () => {
    let success = false;
    try {
      const reply = validated(await read(lifetime.signal));
      if (lifetime.signal.aborted) return;
      owner.value = reply;
      owner.expiresAt = now() + 5_000;
      success = true;
    } catch { /* A transient failure must not extend the last good budget. */ }
    if (lifetime.signal.aborted) return;
    if (healthy !== success) {
      healthy = success;
      onStatus(success);
    }
    timer = setTimeout(poll, intervalMs);
    timer.unref();
  };
  void poll();
  return () => {
    if (lifetime.signal.aborted) return;
    clearTimeout(timer);
    state.owner = null;
    lifetime.abort();
  };
}
