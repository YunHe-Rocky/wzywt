import type { CronWorker } from "@/features/cron/worker";

let worker: CronWorker | null = null;
let stopping = false;
let disconnect: (() => void) | undefined;

async function bootstrap(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== "--dev")) {
    throw new Error("Expected no arguments or --dev for local development");
  }
  const dev = args[0] === "--dev";
  if (dev && process.env.APP_RUNTIME === "docker") {
    throw new Error("Docker jobs use production runtime; --dev is only for local source development");
  }
  const mode = dev ? "development" : process.env.NODE_ENV || "production";
  if (!["development", "production", "test"].includes(mode)) {
    throw new Error("NODE_ENV must be development, production or test");
  }
  // Decide before loading env files or importing modules that construct clients.
  Object.assign(process.env, { NODE_ENV: mode });
  const { startCronWorker } = await import("@/features/cron/worker");
  const { startYunaxis } = await import("./runtime/yunaxis.mjs");
  disconnect = await startYunaxis();
  worker = startCronWorker();
}

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (stopping) return;
  stopping = true;
  disconnect?.();
  console.log(`[cron] Received ${signal}, stopping...`);
  try {
    await worker?.stop();
    process.exit(0);
  } catch (error) {
    console.error("[cron] shutdown failed", error instanceof Error ? error.message : error);
    process.exit(1);
  }
}

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

void bootstrap().catch((error) => {
  disconnect?.();
  console.error("[cron] bootstrap failed", error instanceof Error ? error.message : error);
  process.exit(1);
});
