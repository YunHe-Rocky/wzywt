// node --expose-gc --import tsx tests/integration/benchmark-lease-reads.mjs
import assert from "node:assert/strict";
import { ResourceScheduler } from "../../src/features/resource-scheduler/server/scheduler.ts";

const count = 1_000, reads = 10_000;
const scheduler = new ResourceScheduler({ autoSweep: false });
scheduler.registerResource({
  name: "fixture", scope: "user", maxAgeMs: 60_000, idleTtlMs: 30_000,
  loader: async ({ userId }) => ({ data: userId, version: "1" }),
});
scheduler.registerPage({ name: "fixture", requiresAuth: true, resources: [{ name: "fixture", mode: "immediate" }] });
const ids = [];
for (let userId = 1; userId <= count; userId++) ids.push((await scheduler.acquirePage("fixture", userId)).lease.id);
const before = process.memoryUsage();
const cpu = process.cpuUsage(), start = performance.now();
for (let i = 0; i < reads; i++) {
  const userId = i % count + 1;
  const result = await scheduler.getResource(ids[userId - 1], "fixture", { userId });
  assert.equal(result.data, userId);
}
const durationMs = performance.now() - start, used = process.cpuUsage(cpu);
for (let i = 0; i < count; i++) scheduler.releaseLease(ids[i], { userId: i + 1 });
const reclaimed = await scheduler.sweep(true);
assert.equal(reclaimed.remainingEntries, 0);
assert.equal(scheduler.snapshots().leases.length, 0);
scheduler.close();
global.gc?.();
const after = process.memoryUsage();
console.log(JSON.stringify({ node: process.version, count, reads, durationMs, cpuMs: (used.user + used.system) / 1e3,
  rssBefore: before.rss, rssAfter: after.rss, heapBefore: before.heapUsed, heapAfter: after.heapUsed, reclaimed }));
