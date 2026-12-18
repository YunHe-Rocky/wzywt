import "@/features/cron/load-env";
import { pruneExpiredAuthRecords } from "@/lib/auth-rate-limit";
import { startYunaxis } from "@/lib/yunaxis-client.mjs";
import cron, { type ScheduledTask } from "node-cron";
import { syncHeroes } from "@/features/heroes/server/sync";
import { downloadAllImages } from "@/features/heroes/server/download-images";
import { runQueuedHeroSync } from "@/features/heroes/server/sync-jobs";
import { runMonitorCycle, runQueuedMonitorCycle } from "@/features/monitor/cycle";
import { runExclusiveTask } from "@/features/cron/task-lock";
import { recordCronHeartbeat, recordLocalCronHeartbeat } from "@/features/cron/heartbeat";
import { lockExpiredTournaments } from "@/features/tournaments/server/lockExpiredTournaments";
import { processPendingMediaCleanup } from "@/features/media/server/storage-cleanup";
import { runQueuedMatchRecognitions } from "@/features/matches/server/recognition";
import { prisma } from "@/lib/db";
import { getMediaStorage } from "@/lib/storage";
import { syncItems } from "@/features/equipment/server/sync";
import { refreshOfficialNews } from "@/features/official-news/server/service";
import { shouldBootstrapEquipment } from "@/features/cron/bootstrap-policy";
import { resourceGovernor } from "@/lib/resource-governor";
import { runtimeLog } from "@/lib/runtime-log";

const HERO_SYNC_STAMP_KEY = "cron:hero_sync:last_success";
const HERO_SYNC_RECENT_MS = 6 * 60 * 60 * 1000;

function logError(scope: string, error: unknown): void {
  runtimeLog("cron.operation_failed", { task: scope, error }, "error");
}

async function wasHeroSyncRecent(): Promise<boolean> {
  const row = await prisma.kvCache.findUnique({ where: { key: HERO_SYNC_STAMP_KEY } });
  if (!row) return false;
  const timestamp = Number(row.value);
  return Number.isFinite(timestamp) && Date.now() - timestamp < HERO_SYNC_RECENT_MS;
}

async function recordHeroSyncSuccess(): Promise<void> {
  await prisma.kvCache.upsert({
    where: { key: HERO_SYNC_STAMP_KEY },
    create: { key: HERO_SYNC_STAMP_KEY, value: String(Date.now()) },
    update: { value: String(Date.now()) },
  });
}

async function runHeroSync(label: string, skipWhenRecent = false): Promise<void> {
  try {
    await runExclusiveTask("hero-pipeline", 2 * 60 * 60 * 1000, async () => {
      if (skipWhenRecent && await wasHeroSyncRecent()) {
        console.log(`[hero-sync] skip ${label}: a successful sync ran within 6 hours`);
        return;
      }

      console.log(`[hero-sync] Starting ${label} sync...`);
      const result = await syncHeroes();
      console.log(`[hero-sync] ${label}: ${result.inserted} inserted, ${result.updated} updated`);
      const images = await downloadAllImages();
      console.log(`[hero-sync] ${label}: ${images.heroes} hero + ${images.skins} skin images refreshed`);
      await recordHeroSyncSuccess();
    });
  } catch (error) {
    logError(`hero-sync:${label}`, error);
    throw error;
  }
}

export { runMonitorCycle } from "@/features/monitor/cycle";

async function runEquipmentSync(label: string, emptyOnly = false): Promise<void> {
  await runExclusiveTask("equipment-sync", 30 * 60 * 1000, async () => {
    if (emptyOnly) {
      const existingCount = await prisma.equipment.count();
      if (!shouldBootstrapEquipment(existingCount)) {
        console.log(`[equipment-sync] skip ${label}: ${existingCount} items already exist`);
        return;
      }
    }
    console.log(`[equipment-sync] Starting ${label} sync...`);
    const result = await syncItems();
    if (result.inserted + result.updated === 0) throw new Error("equipment source returned no usable items");
    console.log(`[equipment-sync] ${label}: ${result.inserted} inserted, ${result.updated} updated`);
  });
}

async function runOfficialNewsSync(): Promise<void> {
  await runExclusiveTask("official-news-sync", 2 * 60 * 1000, async () => {
    const result = await refreshOfficialNews();
    console.log(`[official-news-sync] refreshed ${result.items.length} items`);
  });
}

export async function runDeadlineCheck(): Promise<void> {
  try {
    await runExclusiveTask("deadline-check", 2 * 60 * 1000, async () => {
      const locked = await lockExpiredTournaments();
      locked.forEach((tournament) => {
        console.log(
          `[deadline] Tournament ${tournament.id} (${tournament.name}): ${tournament.playerCount} players, `
          + `${tournament.removedTemporaryPlayers} temporary removed, locked`,
        );
      });
    });
  } catch (error) {
    logError("deadline", error);
  }
}

async function runMatchOcr(): Promise<void> {
  await runExclusiveTask("match-ocr", 3 * 60 * 1000, async (lease) => {
    const result = await runQueuedMatchRecognitions(1, { signal: lease.signal });
    if (result.recovered > 0 || result.processed > 0) {
      console.log(`[match-ocr] recovered=${result.recovered} processed=${result.processed}`);
    }
  });
}

async function runMediaCleanup(): Promise<void> {
  await runExclusiveTask("media-cleanup", 4 * 60 * 1000, async () => {
    const result = await processPendingMediaCleanup(getMediaStorage());
    if (result.processed > 0 || result.failed > 0 || result.expiredReservations > 0) {
      console.log(`[media-cleanup] processed=${result.processed} expiredReservations=${result.expiredReservations} failed=${result.failed}`);
    }
  });
}

export interface CronWorker {
  stop(): Promise<void>;
}

export async function startCronWorker(): Promise<CronWorker> {
  const disconnect = await startYunaxis();
  try {
    return registerCronTasks(disconnect);
  } catch (error) {
    disconnect();
    throw error;
  }
}

function registerCronTasks(disconnect: () => void): CronWorker {
  process.env.APP_ROLE = "cron";
  resourceGovernor.start("cron");
  console.log("[cron] Starting cron jobs...");
  const inFlight = new Set<Promise<void>>();
  const lightweightInFlight = new Map<string, Promise<void>>();
  let stopping = false;
  const track = (scope: string, operation: () => Promise<unknown>): Promise<void> => {
    // Deadline checks and heartbeats keep their own small lane even while a
    // heavy task is paused. Other work shares one bounded, coalescing queue.
    const lightweight = scope.startsWith("heartbeat") || scope === "deadline";
    const lightKey = scope.replace(":initial", "");
    if (lightweight && lightweightInFlight.has(lightKey)) {
      // Keep process liveness independent even if the DB heartbeat is stuck.
      if (lightKey === "heartbeat") recordLocalCronHeartbeat();
      return lightweightInFlight.get(lightKey)!;
    }
    const task = (lightweight ? operation() : resourceGovernor.run(scope, operation))
      .then(() => undefined)
      .catch((error) => logError(scope, error))
      .finally(() => { inFlight.delete(task); if (lightweight) lightweightInFlight.delete(lightKey); });
    inFlight.add(task);
    if (lightweight) lightweightInFlight.set(lightKey, task);
    return task;
  };
  const schedule = (scope: string, operation: () => Promise<unknown>) => {
    if (!stopping) void track(scope, operation);
  };
  const tasks: ScheduledTask[] = [
    cron.schedule("0 6 * * *", () => schedule("hero-sync:daily", () => runHeroSync("daily"))),
    cron.schedule("30 6 * * *", () => schedule("equipment-sync:daily", () => runEquipmentSync("daily"))),
    cron.schedule("*/30 * * * *", () => schedule("official-news-sync", runOfficialNewsSync)),
    cron.schedule("*/3 * * * *", () => schedule("monitor", runMonitorCycle)),
    cron.schedule("*/10 * * * * *", () => schedule("monitor:queued", runQueuedMonitorCycle)),
    cron.schedule("* * * * *", () => schedule("deadline", runDeadlineCheck)),
    cron.schedule("*/10 * * * * *", () => schedule("hero-sync:queued", runQueuedHeroSync)),
    cron.schedule("*/10 * * * * *", () => schedule("match-ocr", runMatchOcr)),
    cron.schedule("*/30 * * * * *", () => schedule("heartbeat", recordCronHeartbeat)),
    cron.schedule("*/5 * * * *", () => schedule("media-cleanup", runMediaCleanup)),
    cron.schedule("4,19,34,49 * * * *", () => schedule("auth-cleanup", async () => {
      await runExclusiveTask("auth-cleanup", 60_000, () => pruneExpiredAuthRecords());
    })),
  ];

  void track("heartbeat:initial", recordCronHeartbeat);
  void track("match-ocr:initial", runMatchOcr);
  const initialMonitor = track("monitor:initial", runMonitorCycle);
  void track("official-news-sync:initial", runOfficialNewsSync);
  const initialSyncTimer = setTimeout(
    () => schedule("hero-sync:initial", async () => {
      await initialMonitor;
      await runHeroSync("initial", true);
    }),
    5_000,
  );
  const initialEquipmentSyncTimer = setTimeout(
    () => schedule("equipment-sync:initial", () => runEquipmentSync("initial", true)),
    10_000,
  );
  console.log("[cron] All cron jobs registered");

  return {
    async stop() {
      stopping = true;
      disconnect();
      resourceGovernor.stop();
      clearTimeout(initialSyncTimer);
      clearTimeout(initialEquipmentSyncTimer);
      tasks.forEach((task) => task.stop());
      const draining = Promise.allSettled([...inFlight]);
      let drained = false;
      let drainTimer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([draining.then(() => { drained = true; }),
        new Promise<void>((resolve) => { drainTimer = setTimeout(resolve, 300_000); }),
      ]).finally(() => { if (drainTimer) clearTimeout(drainTimer); });
      if (!drained) console.error(`[cron] forced shutdown with ${inFlight.size} task(s) still active`);
      await prisma.$disconnect();
    },
  };
}
