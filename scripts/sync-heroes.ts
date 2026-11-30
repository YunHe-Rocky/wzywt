import { createRequire } from "node:module";

const { loadEnvConfig } = createRequire(import.meta.url)("@next/env") as typeof import("@next/env");
async function main(): Promise<void> {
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
  loadEnvConfig(process.cwd(), mode === "development");
  process.env.APP_ROLE = "job";
  const { resourceGovernor } = await import("@/lib/resource-governor");
  const { runExclusiveTask } = await import("@/features/cron/task-lock");
  const [{ syncHeroes }, { prisma }, { redis }] = await Promise.all([
    import("@/features/heroes/server/sync"),
    import("@/lib/db"),
    import("@/lib/redis"),
  ]);
  const stop = () => resourceGovernor.stop();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    const completed = await resourceGovernor.run("hero-sync:manual", () => runExclusiveTask("hero-pipeline", 2 * 60 * 60 * 1000, async () => {
      const result = await syncHeroes();
      console.log(`[sync-heroes] ${result.inserted} inserted, ${result.updated} updated`);
    }));
    if (!completed) throw new Error("Another hero sync owns the task lease; retry after it finishes");
  } finally {
    resourceGovernor.stop();
    redis?.disconnect();
    await prisma.$disconnect();
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

void main().catch((error: unknown) => {
  console.error("[sync-heroes] Failed:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
