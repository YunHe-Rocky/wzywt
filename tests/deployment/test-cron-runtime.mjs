import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const repo = resolve(import.meta.dirname, "../..");

for (const [mode, signal] of [
  ["script", "SIGINT"], ["script", "SIGTERM"],
  ["require", "SIGINT"], ["require", "SIGTERM"],
]) {
  test(`configured cron runtime keeps the monitored PID and drains on ${signal} (${mode})`, () => {
    const directory = mkdtempSync(join(tmpdir(), "wzywt-cron-runtime-"));
    try {
      // Only replace the worker that starts database/network jobs. Keep the real
      // production entry, TypeScript loader, path aliases and shutdown handlers.
      writeFileSync(join(directory, "worker.ts"), `
        export function startCronWorker() {
          const signal: NodeJS.Signals = ${JSON.stringify(signal)};
          console.log(JSON.stringify({ event: "started", pid: process.pid }));
          setImmediate(() => process.emit(signal));
          return {
            async stop() {
              await new Promise(resolve => setTimeout(resolve, 25));
              console.log(JSON.stringify({ event: "drained", pid: process.pid }));
            },
          };
        }
      `);
      const tsconfig = join(directory, "tsconfig.json");
      writeFileSync(tsconfig, JSON.stringify({
        compilerOptions: {
          baseUrl: directory,
          paths: { "@/features/cron/worker": ["./worker.ts"] },
        },
      }));
      const configuration = spawnSync(process.execPath, ["-e", `
        const app = require('./ecosystem.config.js').apps[1];
        console.log(JSON.stringify({ script: app.script, args: app.args,
          nodeArgs: app.node_args, interpreter: app.interpreter, role: app.env.APP_ROLE }));
      `], {
        cwd: repo,
        env: { ...process.env, APP_DIR: directory },
        encoding: "utf8", windowsHide: true, timeout: 15_000,
      });
      assert.ifError(configuration.error);
      assert.equal(configuration.status, 0, configuration.stderr);
      const app = JSON.parse(configuration.stdout);
      const argumentsOf = (value) => Array.isArray(value) ? value : value ? value.split(/\s+/) : [];
      // Windows npm .bin shims are not JS files. Resolve the equivalent CLI
      // module so the old production command reproduces its extra child PID.
      const entry = app.script === "node_modules/.bin/tsx"
        ? resolve(repo, "node_modules/tsx/dist/cli.mjs") : resolve(repo, app.script);
      // PM2's fork container requires a CommonJS entry; also exercise that
      // loading path, not just direct Node script execution.
      const entryArguments = mode === "require"
        ? ["-e", "require(process.argv[1])", entry] : [entry];
      const runtime = spawnSync(process.execPath, [
        ...argumentsOf(app.nodeArgs), ...entryArguments, ...argumentsOf(app.args),
      ], {
        cwd: repo,
        env: { ...process.env, NODE_ENV: "production", APP_ROLE: app.role, TSX_TSCONFIG_PATH: tsconfig },
        encoding: "utf8", windowsHide: true, timeout: 15_000,
      });
      assert.ifError(runtime.error);
      const output = runtime.stdout.split(/\r?\n/).filter(line => line.startsWith("{")).map(line => JSON.parse(line));
      const events = output.flatMap(entry => {
        if (entry.event !== "service.output") return [entry];
        try { return [JSON.parse(entry.message)]; } catch { return []; }
      }).filter(entry => ["started", "drained"].includes(entry.event));
      assert.ok(output.some(entry => entry.event === "process.boot" && entry.pid === runtime.pid), `boot identity must be logged before worker imports: ${runtime.stdout} ${runtime.stderr}`);
      assert.equal(output[0]?.event, "process.boot");
      assert.equal(output[0]?.role, "cron");
      assert.equal(events[0]?.event, "started", runtime.stdout + runtime.stderr);
      assert.equal(events[0].pid, runtime.pid,
        "PM2 must monitor the actual cron PID, not a tsx launcher that hides child memory");
      assert.equal(runtime.status, 0, runtime.stderr);
      assert.deepEqual(events, [
        { event: "started", pid: runtime.pid },
        { event: "drained", pid: runtime.pid },
      ], "cron must await worker.stop() before exiting");
      assert.match(runtime.stdout, new RegExp(`Received ${signal}, stopping`));
      assert.equal(app.interpreter, "node", "PM2 must not infer ts-node for the .ts entry");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
}


// Exercise the real source entry and env loader, replacing only jobs that would
// contact a database/network. Each child has its own cwd and @next/env cache.
function environmentRuntime(entry, { args = [], inherited = {}, baseOnly = false } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "wzywt-env-runtime-"));
  try {
    writeFileSync(join(directory, ".env"), "WZYWT_ENV_TEST_SELECTED=base\nWZYWT_ENV_TEST_BASE=shared\nWZYWT_ENV_TEST_PRIORITY=file\n");
    if (!baseOnly) {
      for (const mode of ["development", "production", "test"]) {
        writeFileSync(join(directory, `.env.${mode}`), `WZYWT_ENV_TEST_SELECTED=${mode}\n`);
      }
      writeFileSync(join(directory, ".env.local"), "WZYWT_ENV_TEST_LOCAL=local-file\n");
    }
    const snapshot = `console.log(JSON.stringify({ event: "environment", mode: process.env.NODE_ENV,
      selected: process.env.WZYWT_ENV_TEST_SELECTED, base: process.env.WZYWT_ENV_TEST_BASE,
      priority: process.env.WZYWT_ENV_TEST_PRIORITY, local: process.env.WZYWT_ENV_TEST_LOCAL }));`;
    writeFileSync(join(directory, "worker.ts"), `
      import ${JSON.stringify(pathToFileURL(resolve(repo, "src/features/cron/load-env.ts")).href)};
      export function startCronWorker() {
        ${snapshot}
        setImmediate(() => process.emit("SIGTERM"));
        return { async stop() {} };
      }
    `);
    writeFileSync(join(directory, "sync-dependencies.ts"), `
      export const resourceGovernor = { run: async (_name, run) => run(), stop() {} };
      export const runExclusiveTask = async (_name, _duration, run) => { await run(); return true; };
      export async function syncHeroes() { ${snapshot} return { inserted: 0, updated: 0 }; }
      export const prisma = { async $disconnect() {} };
      export const redis = { disconnect() {} };
    `);
    const tsconfig = join(directory, "tsconfig.json");
    writeFileSync(tsconfig, JSON.stringify({ compilerOptions: {
      baseUrl: directory,
      paths: {
        "@/features/cron/worker": ["./worker.ts"],
        ...Object.fromEntries(["@/lib/resource-governor", "@/features/cron/task-lock",
          "@/features/heroes/server/sync", "@/lib/db", "@/lib/redis"]
          .map(name => [name, ["./sync-dependencies.ts"]])),
      },
    } }));
    const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !key.startsWith("WZYWT_ENV_TEST_") && !["NODE_ENV", "APP_RUNTIME", "__NEXT_PROCESSED_ENV"].includes(key)));
    Object.assign(environment, { TSX_TSCONFIG_PATH: tsconfig, WZYWT_ENV_TEST_PRIORITY: "shell", ...inherited });
    const loader = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
    const runtime = spawnSync(process.execPath, ["--import", loader, resolve(repo, entry), ...args], {
      cwd: directory, env: environment, encoding: "utf8", windowsHide: true, timeout: 15_000,
    });
    assert.ifError(runtime.error);
    return { ...runtime, event: runtime.stdout.split(/\r?\n/).filter(line => line.startsWith("{"))
      .map(line => JSON.parse(line)).find(event => event.event === "environment") };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

for (const entry of ["scripts/cron.ts", "scripts/sync-heroes.ts"]) {
  test(`${entry} loads the selected development, production and test environment before business imports`, () => {
    for (const [args, inherited, mode] of [
      [["--dev"], { NODE_ENV: "production" }, "development"],
      [[], {}, "production"],
      [[], { NODE_ENV: "development" }, "development"],
      [[], { NODE_ENV: "test" }, "test"],
    ]) {
      const result = environmentRuntime(entry, { args, inherited });
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(result.event, {
        event: "environment", mode, selected: mode, base: "shared", priority: "shell",
        ...(mode === "test" ? {} : { local: "local-file" }),
      }, `${entry} selected environment for ${mode}`);
    }
  });

  test(`${entry} supports one shared .env without additional per-mode files`, () => {
    for (const args of [[], ["--dev"]]) {
      const result = environmentRuntime(entry, { args, baseOnly: true });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.event.selected, "base");
      assert.equal(result.event.priority, "shell");
      assert.equal(result.event.mode, args.length ? "development" : "production");
    }
  });

  test(`${entry} rejects unsupported modes and Docker development flags before starting jobs`, () => {
    for (const options of [
      { args: ["--typo"] }, { args: ["--dev", "--dev"] },
      { inherited: { NODE_ENV: "staging" } },
      { args: ["--dev"], inherited: { NODE_ENV: "production", APP_RUNTIME: "docker" } },
    ]) {
      const result = environmentRuntime(entry, options);
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.equal(result.event, undefined, "invalid configuration must not start a job");
      assert.match(result.stderr, /Expected no arguments|NODE_ENV must be|Docker jobs use production/);
    }
  });
}

test("dev:all starts the explicit development cron entry alongside Next development", () => {
  const { scripts } = JSON.parse(readFileSync(resolve(repo, "package.json"), "utf8"));
  assert.match(scripts["dev:all"], /npm run cron:dev/);
  assert.match(scripts["cron:dev"], /scripts\/cron\.ts --dev$/);
});
