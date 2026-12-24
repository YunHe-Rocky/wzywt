import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { mkdtemp, unlink, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pollYunaxis, yunaxisBudget } from "../../src/lib/yunaxis-budget.mjs";
import { startYunaxis } from "../../src/lib/yunaxis-client.mjs";
import { ResourceGovernor } from "../../src/lib/resource-governor.ts";

process.env.DATABASE_URL = "";
process.env.RESOURCE_GOVERNOR_ENABLED = "1";
process.env.RESOURCE_EXTERNAL_CONCURRENCY = "8";
const sample = { level: "hot", foregroundScale: 0.25, backgroundConcurrency: 1, backgroundDelayMs: "25", reclaimIdle: true };

test("one outstanding read, expiry, invalid replies, rollback and late replies", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0, reads = 0, resolve, signal;
  const stop = pollYunaxis({ now: () => now, read: s => {
    reads++; signal = s;
    return new Promise(done => { resolve = done; });
  } });
  t.after(stop);
  assert.throws(() => pollYunaxis({ read: async () => sample }), /already active/);
  t.mock.timers.tick(20_000);
  assert.equal(reads, 1);
  resolve(sample);
  await tick();
  assert.equal(yunaxisBudget().backgroundDelayMs, 25);
  t.mock.timers.tick(1_000);
  assert.equal(reads, 2);
  now = 4_999;
  resolve({ ...sample, foregroundScale: 2 });
  await tick();
  assert.equal(yunaxisBudget().foregroundScale, 0.25);
  now = 5_000;
  assert.equal(yunaxisBudget(), null);
  t.mock.timers.tick(1_000);
  stop(); stop();
  assert.ok(signal.aborted);
  resolve(sample);
  await tick();
  assert.equal(yunaxisBudget(), null);
});

// The machine may itself be under pressure while building an image. Exercise
// both local budgets explicitly so disconnect never masks a genuine local cap.
for (const used of [0.25, 0.9]) test("YunAxis disconnect respects local memory usage " + used, async t => {
  const total = 4 * 1024 ** 3, available = Math.round(total * (1 - used));
  const governor = new ResourceGovernor({ capacity: () => ({
    total, available, used: total - available, hostTotal: total, hostAvailable: available, source: "host",
  }) });
  const stop = pollYunaxis({ read: async () => sample });
  t.after(() => { stop(); governor.stop(); });
  await tick();
  const first = governor.acquireRequest(), second = governor.acquireRequest();
  assert.ok(first && second);
  assert.equal(governor.acquireRequest(), null);
  assert.equal(governor.concurrency(), 1);
  assert.equal(governor.snapshot().effectiveScale, 0.25);
  stop();
  const third = governor.acquireRequest();
  if (used === 0.25) {
    assert.ok(third);
    assert.equal(governor.snapshot().activeRequests, 3);
    third();
  } else {
    assert.equal(third, null);
    assert.equal(governor.snapshot().effectiveScale, 0.25);
    assert.equal(governor.snapshot().activeRequests, 2);
  }
  first(); second();
  assert.equal(governor.snapshot().activeRequests, 0);
});

test("SDK loads only when configured, reader identity has a deadline and closes once", async () => {
  await startYunaxis({}, () => assert.fail("disabled integration loaded SDK"));
  await assert.rejects(startYunaxis({ WZYWT_YUNAXIS_PROJECT: "bad project" }), /requires/);
  const root = await mkdtemp(join(tmpdir(), "axis-test-"));
  const token = join(root, "reader");
  let closed = 0, signal;
  class Reader {
    constructor(options) {
      assert.deepEqual(options, { target: "unix:/run/axis.sock", bearerToken: "test-token", timeoutMs: 500 });
    }
    async budget(request, options) {
      assert.deepEqual(request, { project: "wzywt" });
      signal = options.signal;
      return sample;
    }
    close() { closed++; }
  }
  try {
    await writeFile(token, "test-token\n", { flag: "wx" });
    const stop = await startYunaxis({ WZYWT_YUNAXIS_SOCKET: "/run/axis.sock",
      WZYWT_YUNAXIS_TOKEN_FILE: token, WZYWT_YUNAXIS_PROJECT: "wzywt" }, async () => Reader);
    await tick();
    assert.equal(yunaxisBudget().level, "hot");
    stop(); stop();
    assert.equal(closed, 1);
    assert.ok(signal.aborted);
  } finally { await unlink(token); await rmdir(root); }
});
