import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { chmodSync, copyFileSync, existsSync, statSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createManager, parseArguments } from "../../scripts/compose.mjs";
import { loadDockerConfig, normalizeDockerConfig } from "../../scripts/compose/compose-config.mjs";
import { resolveServices } from "../../scripts/compose/compose-services.mjs";
import { probeOcr } from "../../docker/probe-ocr.mjs";
import { parseComposeModel } from "../../scripts/compose/compose-runtime.mjs";
import { composeBackup, cleanupTarget, fileDigest, runComposeCleanup } from "../../scripts/compose/compose-clean-test-data.mjs";

const writeConfig = (file, config) => writeFileSync(file, Object.entries(config)
  .map(([key, value]) => key + "=" + JSON.stringify(typeof value === "boolean" ? (value ? "1" : "0") : String(value)).replaceAll("$", "\\$")).join("\n") + "\n");
const readConfig = loadDockerConfig;
const fixtures = [];
afterEach(() => {
  for (const root of fixtures.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture({ failure, targetObjects = 0, emptyDump = false, version = "2.30.1", running = "mysql\nredis\nweb\ncron\n", containerStates, psFormat = "array", invalidSecret = false, entryFailure = false, storageMode, daemonMiB = 8192, oldLimits = false, environment = {}, runningMysqlDatabase } = {}) {
  const root = mkdtempSync(join(tmpdir(), "wzywt compose test "));
  fixtures.push(root);
  copyFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../.env.example"), join(root, ".env.example"));
  writeConfig(join(root, ".env"), {});
  const calls = [];
  const logs = [];
  const model = {
    name: "wzywt", services: {
      mysql: { environment: { MYSQL_DATABASE: "wzywt", MYSQL_USER: "wzywt", MYSQL_PASSWORD: "a".repeat(64), MYSQL_ROOT_PASSWORD: "b".repeat(64) } },
      web: { environment: { MYSQL_HOST: "mysql", MYSQL_PORT: "3306", MYSQL_DATABASE: "wzywt", MYSQL_USER: "wzywt", MYSQL_PASSWORD: "a".repeat(64), SESSION_SECRET: invalidSecret ? "short" : "c".repeat(64), PUBLIC_ORIGIN: "http://localhost:8001", DEPLOY_ENVIRONMENT: "local", MATCH_OCR_ENDPOINT: "", MATCH_OCR_INTERNAL_HOST: "ocr", MATCH_OCR_TOKEN: "d".repeat(64) } },
      ocr: { environment: { OCR_TOKEN: "d".repeat(64) } },
    },
  };
  const limits = { mysql: [1024, 1, 256], redis: [768, 0.5, 128], web: [1024, 2, 256], cron: [768, 1, 128],
    ocr: [2048, 2, 128], migrate: [512, 1, 128], "storage-init": [128, 0.5, 64], "mysql-client": [256, 1, 64] };
  for (const [name, [memory, cpus, pids_limit]] of Object.entries(limits)) {
    model.services[name] ||= { environment: {} };
    Object.assign(model.services[name], { mem_limit: memory * 1_048_576, cpus, pids_limit });
  }
  model.services.mysql.command = ["mysqld", "--innodb-buffer-pool-size=256M", "--max-connections=50"];
  model.services.redis.command = ["redis-server", "--maxmemory", "256mb"];
  for (const service of ["web", "cron", "storage-init"]) {
    model.services[service].volumes = [["media", "/app/data/media"], ["hero-images", "/app/public/heroes/images"], ["hero-skins", "/app/public/heroes/skins"]]
      .map(([source, target]) => ({ type: "volume", source, target, read_only: service === "web" && source !== "media" }));
  }
  model.services.mysql.volumes = [{ type: "volume", source: "mysql-data", target: "/var/lib/mysql", read_only: false }];
  model.services.redis.volumes = [{ type: "volume", source: "redis-data", target: "/data", read_only: false }];
  const startedDatastores = new Set();
  if (storageMode === "rclone") {
    writeConfig(join(root, ".env"), {"STORAGE_MODE": "rclone", "OSS_MOUNT_PATH": "/mnt/oss"});
    for (const service of ["web", "cron", "storage-init"]) {
      model.services[service] ||= { environment: {} };
      model.services[service].volumes = [["media", "/app/data/media"], ["heroes/images", "/app/public/heroes/images"], ["heroes/skins", "/app/public/heroes/skins"]].map(([part, target]) => ({
        type: "bind", source: `/mnt/oss/wzywt/${part}`, target, read_only: service === "web" && part !== "media", bind: { create_host_path: false },
      }));
    }
    Object.assign(model.services["storage-init"], { user: "1000:1000", environment: { STORAGE_MANAGE_PERMISSIONS: "0" } });
  }
  const run = (args, options) => {
    const index = args.indexOf("-f");
    let command = index < 0 ? args : args.slice(index + 2);
    while (command[0] === "-f") command = command.slice(2);
    while (command[0] === "--profile") command = command.slice(2);
    calls.push({ args, command, options });
    if (failure?.(command)) throw new Error("simulated Docker failure");
    if (args[0] === "compose" && args[1] === "version") return version;
    if (args[0] === "info" && args.includes("{{.MemTotal}}")) return String(daemonMiB * 1_048_576);
    if (args[0] === "inspect") {
      const service = model.services[args[1]];
      return JSON.stringify({ Memory: oldLimits ? 0 : service.mem_limit, NanoCpus: oldLimits ? 0 : service.cpus * 1e9, PidsLimit: oldLimits ? 0 : service.pids_limit });
    }
    if (args[0] === "context") return "unix:///var/run/docker.sock";
    if (command.join(" ") === "config --environment") {
      const file = args[args.indexOf("--env-file") + 1];
      return Object.entries(readConfig(file)).map(([key, value]) => `${key}=${value}`).join("\n");
    }
    if (command.join(" ") === "config --format json") return JSON.stringify(model);
    if (command[0] === "up") for (const name of ["mysql", "redis"]) if (command.includes(name)) startedDatastores.add(name);
    if (command[0] === "ps" && command.includes("--format")) {
      const states = [...(containerStates || running.trim().split(/\r?\n/).filter(Boolean).map((Service) => ({ Service, State: "running" })))];
      for (const name of startedDatastores) if (!states.some(row => row.Service === name)) states.push({ Service: name, State: "running" });
      const identified = states.map(row => ({ ID: row.Service, ...row }));
      return psFormat === "ndjson" ? identified.map((row) => JSON.stringify(row)).join("\n") : JSON.stringify(identified);
    }
    if (command.some(arg => arg.includes("information_schema.routines"))) return String(targetObjects) + "\n";
    if (command.some(arg => arg.includes("_prisma_migrations"))) return "3\n";
    if (options.outputFile) {
      const dumping = command.some(value => value.includes("mysqldump"));
      let payload = "successful backup payload\n";
      if (dumping && runningMysqlDatabase) {
        const selected = command.includes("mysql-client")
          ? parseComposeModel(options.input).services["mysql-client"].environment.MYSQL_DATABASE
          : command.some(value => value.includes('--databases "$1"')) ? command.at(-1) : runningMysqlDatabase;
        payload = `-- dump database=${selected}\n`;
      }
      writeFileSync(options.outputFile, dumping && emptyDump ? "" : payload);
    }
    return "";
  };
  const manage = createManager({ root, run, environment, ...(storageMode ? {
    checkMount: () => calls.push({ command: ["check-mount"], args: [], options: {} }),
    prepare: () => calls.push({ command: ["prepare-storage"], args: [], options: {} }),
  } : {}), log: (message) => logs.push(message), verifyEntry: async (origin, release) => {
    calls.push({ args: [], command: ["verify-entry", origin, release], options: {} });
    if (entryFailure) throw new Error("desktop/mobile entry mismatch");
  } });
  return { root, manage: (...args) => manage(parseArguments(args)), calls, logs, model };
}

const commands = (calls) => calls.map(({ command }) => command.join(" "));
const resumeCommand = "up -d --no-deps --no-recreate --no-build --pull never --wait --wait-timeout 180";
function manifest(root) {
  const backups = join(root, "data/docker-backups");
  return join(backups, readdirSync(backups)[0], "manifest.json");
}

test("Podman init selects the engine and independent reflinks without replacing the original config", async () => {
  const f = fixture();
  const path = join(f.root, ".env.podman.local");
  await f.manage("init", "--engine", "podman", "--env-file", path);
  assert.equal(readConfig(path).CONTAINER_ENGINE, "podman");
  assert.equal(readConfig(path).COMPOSE_BACKUP_REUSE, "reflink");
  assert.deepEqual(readConfig(join(f.root, ".env")), {});
  assert.throws(() => parseArguments(["init", "--engine", "remote"]), /engine/);
});

test("prepare starts only storage and the empty datastores before a first import", async () => {
  const f = fixture({ running: "" });
  await f.manage("prepare");
  const ops = commands(f.calls);
  assert.ok(ops.some(s => s.endsWith("mysql redis")));
  assert.ok(ops.some(s => s.endsWith("storage-init")));
  assert.ok(!ops.some(s => /mysqldump|run .* migrate$|up .* web/.test(s)));
  await assert.rejects(fixture({ running: "", targetObjects: 1 }).manage("prepare"), /not empty/);
});

test("backup verification works offline and detects same-length corruption", async () => {
  const f = fixture();
  await f.manage("backup");
  const dir = dirname(manifest(f.root));
  const n = f.calls.length;
  await f.manage("verify-backup", "--from", dir);
  assert.equal(f.calls.length, n);
  const sql = join(dir, "database.sql");
  writeFileSync(sql, Buffer.alloc(statSync(sql).size));
  await assert.rejects(f.manage("verify-backup", "--from", dir), /database.sql/);
});

test("init creates independent random secrets and refuses to overwrite existing credentials", async () => {
  const f = fixture();
  rmSync(join(f.root, ".env"));
  await f.manage("init", "--ocr");
  const contents = readFileSync(join(f.root, ".env"), "utf8");
  const config = readConfig(join(f.root, ".env"));
  for (const value of Object.values(config)) assert.doesNotMatch(value, /__GENERATE_/);
  assert.equal(config.MATCH_OCR_ENDPOINT, "http://ocr:8010/recognize");
  const secrets = ["MYSQL_PASSWORD", "MYSQL_ROOT_PASSWORD", "SESSION_SECRET", "MATCH_OCR_TOKEN"].map(key => config[key]);
  for (const value of secrets) assert.match(value, /^[a-f0-9]{64}$/);
  assert.equal(secrets.length, 4);
  assert.equal(new Set(secrets).size, 4);
  await assert.rejects(f.manage("init"), /already exists/);
  assert.equal(readFileSync(join(f.root, ".env"), "utf8"), contents);
  assert.equal(f.calls.length, 0);
});

test("argument parser rejects accidental destructive flags and malformed options", () => {
  assert.throws(() => parseArguments(["down", "--volumes"]), /Unknown argument/);
  assert.throws(() => parseArguments(["up", "--env-file"]), /requires a path/);
  assert.throws(() => parseArguments(["up", "--config", "obsolete.js"]), /Unknown argument|--env-file/);
  assert.throws(() => parseArguments(["migrate-config"]), /--from/);
  assert.throws(() => parseArguments(["logs", "unknown-service"]), /Unknown argument/);
});

test("selected dotenv config is resolved by Compose and feeds one runtime override through validation, deployment and backup streams", async () => {
  const f = fixture();
  const secret = 'fixture$secret:${HOME} # "quoted"';
  const file = join(f.root, ".env.custom settings.local");
  writeConfig(file, { MYSQL_PASSWORD: secret, WEB_MEMORY_LIMIT: "768m", RESOURCE_EXTERNAL_RPS: 12 });
  await f.manage("update", "--env-file", file);
  const resolveCall = f.calls.find(({ command }) => command.join(" ") === "config --environment");
  assert.ok(resolveCall.args.includes(file), "Compose resolves the explicitly selected env file");
  const calls = f.calls.filter(({ options }) => options.input !== undefined);
  const input = calls[0].options.input;
  const model = parseComposeModel(input);
  assert.equal(model.services.web.environment.MYSQL_PASSWORD, secret);
  assert.equal(model.services.web.environment.RESOURCE_EXTERNAL_RPS, "12");
  assert.equal(model.services.web.mem_limit, "768m");
  assert.equal(model.services.web.restart, undefined, "normal deployment retains its base service restart policy");
  for (const call of calls) {
    assert.ok(!call.args.includes(file), "the selected file is parsed once by the deployment adapter");
    assert.ok(call.args.some((value, index) => value === "-f" && call.args[index + 1] === "-"));
    assert.equal(call.options.input, input);
    assert.equal(call.options.environment.WZYWT_COMPOSE_MANAGED, "1");
    assert.ok(!call.args.some(value => value.includes(secret)));
  }
  assert.equal(calls.filter(call => call.options.outputFile).length, 3);
  assert.ok(!f.logs.some(message => message.includes(secret)));
});

test("preflight rejects outdated Compose and invalid secrets before mutation", async () => {
  const old = fixture({ version: "2.27.0" });
  await assert.rejects(old.manage("up"), />=2.28/);
  assert.equal(old.calls.length, 1);
  const broken = fixture({ version: "2.30.0" });
  await assert.rejects(broken.manage("up"), /2\.30\.0.*2\.30\.1/);
  assert.equal(broken.calls.length, 1, "known broken Compose fails before any mutation");
  const invalid = fixture({ invalidSecret: true });
  await assert.rejects(invalid.manage("up"), /SESSION_SECRET/);
  assert.ok(!commands(invalid.calls).some((command) => /^(build|up|stop|run) /.test(command)));
  assert.ok(!existsSync(join(invalid.root, ".cache/compose-deploy.lock")));
});

test("capacity preflight rejects oversubscription before build/stop and includes optional OCR and one-shot jobs", async () => {
  const small = fixture({ daemonMiB: 4_096 });
  await assert.rejects(small.manage("update"), /Memory budget exceeds/);
  assert.ok(!commands(small.calls).some(command => /^(build|up|stop|run) /.test(command)));
  const optional = fixture({ daemonMiB: 6_144 });
  writeConfig(join(optional.root, ".env"), {"OCR_MODE": "container"});
  optional.model.services.web.environment.MATCH_OCR_ENDPOINT = "http://ocr:8010/recognize";
  await assert.rejects(optional.manage("check"), /Memory budget exceeds/);
  const job = fixture({ daemonMiB: 5_120 });
  await assert.rejects(job.manage("sync-heroes"), /Memory budget exceeds/);
  assert.ok(!commands(job.calls).some(command => command.startsWith("run ")));
});

test("data service overhead and existing live limits are checked without recreating datastores", async () => {
  const insufficient = fixture();
  insufficient.model.services.redis.mem_limit = 256 * 1_048_576;
  await assert.rejects(insufficient.manage("update"), /AOF\/process overhead/);
  assert.ok(!commands(insufficient.calls).some(command => command.startsWith("build ")));
  const existing = fixture({ oldLimits: true });
  await assert.rejects(existing.manage("update"), /old or missing container limits/);
  assert.ok(!commands(existing.calls).some(command => command.startsWith("stop ")));
  assert.ok(commands(existing.calls).includes("up -d --no-recreate --wait --wait-timeout 180 mysql redis"));
});

test("capacity headroom includes same-host external services and rejects missing/invalid limits", async () => {
  const external = fixture();
  writeConfig(join(external.root, ".env"), {"COMPOSE_EXTERNAL_MEMORY_MB": "4096"});
  await assert.rejects(external.manage("check"), /Memory budget exceeds/);
  const missing = fixture(); delete missing.model.services.cron.mem_limit;
  await assert.rejects(missing.manage("check"), /cron.mem_limit/);
  const mysql = fixture(); mysql.model.services.mysql.command = ["mysqld", "--innodb-buffer-pool-size=1g", "--max-connections=1000"];
  await assert.rejects(mysql.manage("check"), /MYSQL_MEMORY_LIMIT/);
});

test("the documented smaller fresh-deployment profile fits 4 GiB without removing the reserve", async () => {
  const f = fixture({ daemonMiB: 4096 });
  for (const [name, memory] of Object.entries({ web: 768, cron: 512, mysql: 768, redis: 512 })) f.model.services[name].mem_limit = memory * 1_048_576;
  f.model.services.redis.command = ["redis-server", "--maxmemory", "128mb"];
  await f.manage("check");
  assert.ok(f.logs.some(line => line.includes("4096 MiB / 4096 MiB")));
  assert.ok(!commands(f.calls).some(command => /^(build|up|stop|run) /.test(command)));
});

test("import preview uses read-only mounts, apply backs up and resumes only original writers", async () => {
  const f = fixture({ running: "mysql\nredis\nweb\n" });
  mkdirSync(join(f.root, "legacy"));
  await f.manage("import-local", "--from", "legacy");
  const preview = commands(f.calls);
  assert.ok(preview.some(command => command.includes(":/import/media:ro") && command.endsWith("--dry-run")));
  assert.ok(!preview.some(command => command.startsWith("stop ")));
  f.calls.length = 0;
  await f.manage("import-local", "--from", "legacy", "--apply");
  const actions = commands(f.calls);
  const stop = actions.indexOf("stop web");
  const backup = actions.findIndex(command => command.includes("hero") && command.includes("tar"));
  const apply = actions.findIndex(command => command.endsWith("import-local.mjs --apply"));
  assert.ok(stop > 0 && stop < backup && backup < apply);
  const verify = actions.findIndex(command => command.endsWith("docker/verify-media.mjs"));
  assert.ok(verify > apply);
  assert.ok(actions.indexOf(resumeCommand + " web") > verify);
  assert.ok(!actions.includes("run --rm --no-deps migrate"));
});

test("trusted SQL is streamed after backup only to a fresh, stopped container target", async () => {
  const args = ["import-local", "--from", "legacy", "--database", "native dump.sql"];
  const setup = options => {
    const f = fixture(options);
    mkdirSync(join(f.root, "legacy"));
    writeFileSync(join(f.root, "native dump.sql"), "-- MySQL dump 10.13\n-- Dump completed on 2026-01-01 01:02:03\n");
    return f;
  };
  const busy = setup({});
  await assert.rejects(busy.manage(...args, "--apply"), /writers to be stopped/);
  const running = "mysql\nredis\n";
  const occupied = setup({ running, targetObjects: 1 });
  await assert.rejects(occupied.manage(...args, "--apply"), /not empty/);
  assert.ok(!occupied.calls.some(call => call.options.inputFile || call.options.outputFile));

  const f = setup({ running });
  await f.manage(...args);
  assert.ok(!f.calls.some(call => call.options.inputFile || call.options.outputFile));
  f.calls.length = 0;
  await f.manage(...args, "--apply");
  const restore = f.calls.findIndex(call => call.options.inputFile);
  const steps = commands(f.calls);
  assert.ok(restore > steps.findIndex(step => step.includes("mysqldump")));
  assert.ok(steps.findIndex(step => step.endsWith("import-local.mjs --apply")) > restore);
  assert.equal(f.calls[restore].options.inputFile, join(f.root, "native dump.sql"));
  assert.ok(steps[restore].includes("--binary-mode") && !steps[restore].includes("native dump.sql"));
  assert.ok(!steps.some(step => step.startsWith("up ")));
  const interrupted = setup({ running, failure: cmd => cmd.some(s => s.includes("--binary-mode")) });
  await assert.rejects(interrupted.manage(...args, "--apply"), /Writers remain stopped/);
  assert.ok(!commands(interrupted.calls).some(step => step.endsWith("import-local.mjs --apply")));
});

test("a broken media reference prevents resuming both imported and upgraded stacks", async () => {
  for (const args of [["up", "--verify-media"], ["update", "--verify-media"], ["import-local", "--from", "legacy", "--apply"]]) {
    const f = fixture({ failure: cmd => cmd.includes("docker/verify-media.mjs") });
    mkdirSync(join(f.root, "legacy"));
    await assert.rejects(f.manage(...args), /Writers remain stopped|Deployment stopped/);
    const calls = commands(f.calls);
    const verify = calls.findIndex(line => line.endsWith("docker/verify-media.mjs"));
    assert.ok(verify > calls.indexOf("stop web cron"));
    if (args[0] !== "import-local") assert.ok(verify > calls.indexOf("run --rm --no-deps migrate"));
    assert.ok(!calls.some(line => line.startsWith("up ") && line.includes("web")));
  }
});

test("interrupted import retains backup and does not restart writers", async () => {
  const f = fixture({ failure: cmd => cmd.includes("--apply") });
  mkdirSync(join(f.root, "legacy"));
  await assert.rejects(f.manage("import-local", "--from", "legacy", "--apply"), /Writers remain stopped/);
  assert.equal(JSON.parse(readFileSync(manifest(f.root), "utf8")).complete, true);
  assert.ok(!commands(f.calls).some(command => command.startsWith("up ")));
});

test("update gates migration on completed SQL and media backups, then waits for app health", async () => {
  const f = fixture();
  await f.manage("update");
  const calls = commands(f.calls);
  const build = calls.findIndex((command) => command.startsWith("build "));
  const stop = calls.indexOf("stop web cron");
  const dump = calls.findIndex((command) => command.includes("mysqldump"));
  const media = calls.findIndex((command) => command.includes("--entrypoint tar"));
  const migrate = calls.indexOf("run --rm --no-deps migrate");
  const activate = calls.findIndex((command) => command.startsWith("up -d --no-deps --wait"));
  assert.ok(build < stop && stop < dump && dump < media && media < migrate && migrate < activate);
  assert.ok(calls.includes("up -d --no-recreate --wait --wait-timeout 180 mysql redis"));
  assert.ok(calls.indexOf("verify-entry http://localhost:8001 local") > activate);
  assert.equal(JSON.parse(readFileSync(manifest(f.root), "utf8")).complete, true);
  const backup = JSON.parse(readFileSync(manifest(f.root), "utf8"));
  assert.deepEqual(backup.files, ["database.sql", "media.tar.gz", "hero-assets.tar.gz"]);
  assert.equal(backup.remoteUploadVerified, false);
  assert.ok(calls.some(command => command.endsWith("web -C /app/public/heroes -czf - images skins")));
  assert.ok(!calls.some((command) => command.startsWith("start ")));
  assert.ok(!existsSync(join(f.root, ".cache/compose-deploy.lock")));
  assert.ok(!f.calls.some(({ args }) => args.includes("--volumes")));
});

test("desktop/mobile entry failure does not report success and stops application writers", async () => {
  const f = fixture({ entryFailure: true });
  await assert.rejects(f.manage("update"), /desktop\/mobile entry mismatch/);
  assert.equal(commands(f.calls).at(-1), "stop web cron");
  assert.ok(!f.logs.some(message => message.includes("Deployment completed")));
  assert.equal(JSON.parse(readFileSync(manifest(f.root), "utf8")).complete, true);
});

test("origin, cookie and OCR policy errors are rejected before build or downtime", async () => {
  for (const override of [
    { PUBLIC_ORIGIN: "http://localhost:8001/incorrect-path" },
    { DEPLOY_ENVIRONMENT: "production", PUBLIC_ORIGIN: "https://example.com", TRUSTED_PROXY_CIDRS: "" },
    { DEPLOY_ENVIRONMENT: "production", PUBLIC_ORIGIN: "https://example.com", TRUSTED_PROXY_CIDRS: "0.0.0.0/0" },
    { PUBLIC_ORIGIN: "https://example.com", SESSION_COOKIE_SECURE: "0" },
    { SESSION_COOKIE_SECURE: "false" },
    { MATCH_OCR_ENDPOINT: "http://untrusted.example/recognize" },
  ]) {
    const f = fixture();
    Object.assign(f.model.services.web.environment, override);
    await assert.rejects(f.manage("update"));
    assert.ok(!commands(f.calls).some((command) => /^(build|up|stop|run) /.test(command)));
  }
});

test("build failure leaves running applications untouched", async () => {
  const f = fixture({ failure: (command) => command[0] === "build" });
  await assert.rejects(f.manage("update"), /simulated/);
  assert.ok(!commands(f.calls).some((command) => /^(up|stop|run) /.test(command)));
});

test("managed check rejects conflicting container MySQL settings even before starting a service", async () => {
  for (const setting of [{ MYSQL_HOST: "host-machine" }, { MYSQL_PORT: "3308" }]) {
    const f = fixture();
    writeConfig(join(f.root, ".env"), { MYSQL_MODE: "container", ...setting });
    await assert.rejects(f.manage("check"), /MYSQL_MODE=container requires MYSQL_HOST=mysql and MYSQL_PORT=3306/);
    assert.ok(!commands(f.calls).some(command => /^(build|up|stop|run) /.test(command)));
  }
});

test("SQL backup failure blocks migration and resumes only previously running writers", async () => {
  const f = fixture({ running: "mysql\nredis\nweb\n", failure: (command) => command.some(value => value.includes("mysqldump")) });
  await assert.rejects(f.manage("update"), /simulated/);
  const calls = commands(f.calls);
  assert.ok(!calls.includes("run --rm --no-deps migrate"));
  assert.ok(calls.includes(`${resumeCommand} web`));
  assert.ok(!existsSync(manifest(f.root)));
});

test("empty backup and media backup failure each block migration", async () => {
  for (const options of [{ emptyDump: true }, { failure: (command) => command.includes("--entrypoint") }]) {
    const f = fixture(options);
    await assert.rejects(f.manage("update"));
    assert.ok(!commands(f.calls).includes("run --rm --no-deps migrate"));
    assert.ok(commands(f.calls).includes(`${resumeCommand} web cron`));
    assert.ok(!existsSync(manifest(f.root)));
  }
});

test("migration failure keeps writers stopped and reports backup location", async () => {
  const f = fixture({ failure: (command) => command.at(-1) === "migrate" && command[0] === "run" });
  await assert.rejects(f.manage("update"), /after migration began.*\n|Backup:/);
  const calls = commands(f.calls);
  assert.ok(!calls.some((command) => command.startsWith("up -d --no-deps") || command.startsWith("start ")));
  assert.equal(calls.at(-1), "stop web cron");
  assert.ok(existsSync(manifest(f.root)));
});

test("activation health failure stops both writers without touching database volumes", async () => {
  const f = fixture({ failure: (command) => command[0] === "up" && command.includes("--no-deps") });
  await assert.rejects(f.manage("up"), /after migration began/);
  assert.equal(commands(f.calls).at(-1), "stop web cron");
  assert.ok(!commands(f.calls).some((command) => command.startsWith("down") || command.startsWith("start ")));
});

test("backup resumes existing containers without rebuilding or migrating", async () => {
  const f = fixture();
  await f.manage("backup", "--backup-dir", "data/docker-backups/custom backups");
  const calls = commands(f.calls);
  assert.equal(calls.at(-1), `${resumeCommand} web cron`);
  assert.ok(!calls.some((command) => command.startsWith("build ") || command.endsWith(" migrate")));
  assert.equal(readdirSync(join(f.root, "data/docker-backups/custom backups")).length, 1);
});

test("local backup reuse compares fresh exports, leaves SQL independent and refuses corrupted history", async () => {
  const f = fixture();
  writeConfig(join(f.root, ".env"), { COMPOSE_BACKUP_REUSE: "hardlink" });
  const runBackup = async () => {
    await f.manage("backup");
    const path = f.logs.filter(line => line.startsWith("[compose] Backup completed: ")).at(-1).slice("[compose] Backup completed: ".length);
    return { path, manifest: JSON.parse(readFileSync(join(path, "manifest.json"), "utf8")) };
  };
  const first = await runBackup();
  const media = join(first.path, "media.tar.gz");
  const art = join(first.path, "hero-assets.tar.gz");
  assert.equal(first.manifest.archives["media.tar.gz"].method, "independent");
  assert.equal(first.manifest.archives["media.tar.gz"].sha256, fileDigest(media));
  chmodSync(art, 0o600);
  writeFileSync(art, Buffer.alloc(statSync(art).size, 97));
  chmodSync(art, 0o400);
  const second = await runBackup();
  assert.equal(second.manifest.archives["media.tar.gz"].method, "hardlink");
  assert.equal(statSync(media).nlink, 2);
  assert.equal(statSync(join(second.path, "database.sql")).nlink, 1);
  assert.equal(second.manifest.archives["hero-assets.tar.gz"].method, "independent");
  assert.notEqual(fileDigest(art), fileDigest(join(second.path, "hero-assets.tar.gz")));
  assert.ok(!readdirSync(second.path).some(name => name.endsWith(".partial")));
});

test("reflink backup falls back to an ordinary copy on unsupported filesystems", async () => {
  const f = fixture();
  writeConfig(join(f.root, ".env"), { COMPOSE_BACKUP_REUSE: "reflink" });
  await f.manage("backup");
  await f.manage("backup");
  const root = join(f.root, "data/docker-backups");
  assert.equal(readdirSync(root).length, 2);
  for (const backup of readdirSync(root)) {
    assert.equal(statSync(join(root, backup, "media.tar.gz")).nlink, 1);
    assert.equal(readFileSync(join(root, backup, "media.tar.gz"), "utf8"), "successful backup payload\n");
  }
});

test("unknown backup modes fail before stopping writers", async () => {
  const f = fixture();
  writeConfig(join(f.root, ".env"), { COMPOSE_BACKUP_REUSE: "always" });
  await assert.rejects(f.manage("update"), /COMPOSE_BACKUP_REUSE/);
  assert.ok(!commands(f.calls).some(command => command.startsWith("stop ")));
});

test("config backup directory applies to updates and backups; CLI takes precedence", async () => {
  const f = fixture();
  writeConfig(join(f.root, ".env"), {"COMPOSE_BACKUP_DIR": "data/docker-backups/configured backups"});
  await f.manage("update");
  assert.equal(readdirSync(join(f.root, "data/docker-backups/configured backups")).length, 1);
  assert.deepEqual(readdirSync(join(f.root, "data/docker-backups")), ["configured backups"]);
  await f.manage("backup", "--backup-dir", "data/docker-backups/cli backups");
  assert.equal(readdirSync(join(f.root, "data/docker-backups/cli backups")).length, 1);
});

test("crawler archive failure blocks migration and resumes previous writers", async () => {
  const f = fixture({ failure: command => command.includes("/app/public/heroes") });
  await assert.rejects(f.manage("update"), /simulated/);
  assert.ok(!commands(f.calls).includes("run --rm --no-deps migrate"));
  assert.equal(commands(f.calls).at(-1), `${resumeCommand} web cron`);
  assert.ok(!existsSync(manifest(f.root)));
});

test("missing OSS mount blocks deployment but down remains usable", async () => {
  const f = fixture();
  writeConfig(join(f.root, ".env"), {"STORAGE_MODE": "rclone", "OSS_MOUNT_PATH": "/mnt/oss"});
  const run = (args) => {
    f.calls.push({ args, command: args, options: {} });
    if (args[0] === "compose" && args[1] === "version") return "2.30.1";
    if (args.includes("--environment")) return "STORAGE_MODE=rclone\nOSS_MOUNT_PATH=/mnt/oss\n";
    return "";
  };
  const manage = createManager({ root: f.root, run, environment: {},
    checkMount: () => { throw new Error("OSS mount unavailable"); } });
  await assert.rejects(manage(parseArguments(["update"])), /OSS mount unavailable/);
  assert.ok(!f.calls.some(({ args }) => args.includes("build") || args.includes("stop")));
  await manage(parseArguments(["down"]));
  assert.equal(f.calls.at(-1).args.at(-1), "down");
  assert.ok(f.calls.at(-1).args.includes(join(f.root, "compose.oss.yaml")));
});

test("rclone preflight and hero sync select the overlay and pass derived paths to Compose", async () => {
  const f = fixture({ storageMode: "rclone" });
  await f.manage("check");
  const config = f.calls.find(({ command }) => command.join(" ") === "config --format json");
  assert.ok(config.args.includes(join(f.root, "compose.oss.yaml")));
  assert.equal(config.options.environment.OSS_DATA_PATH, "/mnt/oss/wzywt");
  assert.ok(!commands(f.calls).some(command => /^(build|up|stop|run) /.test(command)));
  await f.manage("sync-heroes");
  const calls = commands(f.calls);
  assert.ok(calls.indexOf("prepare-storage") < calls.indexOf("run --rm --no-deps storage-init"));
  assert.equal(calls.at(-1), "run --rm --no-deps cron sync-heroes");
});

test("backup stops a restarting cron and resumes it, accepting array and NDJSON state output", async () => {
  for (const psFormat of ["array", "ndjson"]) {
    const f = fixture({ psFormat, containerStates: [
      { Service: "mysql", State: "running" },
      { Service: "web", State: "running" },
      { Service: "cron", State: "restarting" },
    ] });
    await f.manage("backup");
    const calls = commands(f.calls);
    assert.ok(calls.indexOf("stop web cron") < calls.findIndex((command) => command.includes("mysqldump")));
    assert.equal(calls.at(-1), `${resumeCommand} web cron`);
  }
});

test("failed update backup resumes restarting cron but does not start intentionally stopped web", async () => {
  const f = fixture({ failure: (command) => command.some(value => value.includes("mysqldump")), containerStates: [
    { Service: "mysql", State: "running" },
    { Service: "web", State: "exited" },
    { Service: "cron", State: "restarting" },
  ] });
  await assert.rejects(f.manage("update"), /simulated/);
  const calls = commands(f.calls);
  assert.ok(calls.includes("stop web cron"));
  assert.equal(calls.at(-1), `${resumeCommand} cron`);
  assert.ok(!calls.includes("run --rm --no-deps migrate"));
});

test("backup does not start intentionally stopped writers or accept a restarting MySQL", async () => {
  const stopped = fixture({ containerStates: [
    { Service: "mysql", State: "running" },
    { Service: "web", State: "exited" },
    { Service: "cron", State: "exited" },
  ] });
  await stopped.manage("backup");
  assert.ok(commands(stopped.calls).includes("stop web cron"));
  assert.ok(!commands(stopped.calls).some((command) => command.startsWith("up ")));
  const restarting = fixture({ containerStates: [{ Service: "mysql", State: "restarting" }] });
  await assert.rejects(restarting.manage("backup"), /MySQL is not running/);
  assert.ok(!commands(restarting.calls).some((command) => /^(stop|exec|run|up) /.test(command)));
});

test("down preserves volumes and works with credentials that fail update validation", async () => {
  const f = fixture({ invalidSecret: true });
  await f.manage("down");
  assert.equal(commands(f.calls).at(-1), "down");
  const args = f.calls.at(-1).args;
  assert.ok(args.includes("ocr-container") && args.includes("mysql-container"));
  assert.ok(!commands(f.calls).includes("config --format json"));
});

test("existing lock prevents concurrent mutation; paths containing spaces stay single arguments", async () => {
  const f = fixture();
  mkdirSync(join(f.root, ".cache/compose-deploy.lock"), { recursive: true });
  await assert.rejects(f.manage("update"), /Another operation holds/);
  assert.ok(!commands(f.calls).some((command) => /^(build|up|stop|run) /.test(command)));
  const config = f.calls.find(({ command }) => command[0] === "config");
  assert.ok(config.args.includes(f.root), "the project directory with spaces stays a single argument");
  assert.ok(existsSync(join(f.root, ".cache/compose-deploy.lock")));
});

test("optional OCR requires endpoint and participates only when requested", async () => {
  const f = fixture();
  await assert.rejects(f.manage("up", "--ocr"), /MATCH_OCR_ENDPOINT/);
  f.model.services.web.environment.MATCH_OCR_ENDPOINT = "http://ocr:8010/recognize";
  await f.manage("up", "--ocr");
  assert.ok(commands(f.calls).some((command) => command.startsWith("build ") && command.endsWith(" ocr")));
  assert.ok(commands(f.calls).some((command) => command.startsWith("up -d --no-deps --wait --wait-timeout 600") && command.endsWith(" ocr")));
});

test("optional OCR rejects short or mismatched service tokens before mutation", async () => {
  for (const token of ["x".repeat(16), "x".repeat(64)]) {
    const f = fixture();
    Object.assign(f.model.services.web.environment, { MATCH_OCR_ENDPOINT: "http://ocr:8010/recognize", MATCH_OCR_TOKEN: token });
    await assert.rejects(f.manage("up", "--ocr"), /MATCH_OCR_TOKEN|same OCR token/);
    assert.ok(!commands(f.calls).some((command) => /^(build|up|stop|run) /.test(command)));
  }
});

function externalMysql(f, extra = {}) {
  writeConfig(join(f.root, ".env"), { MYSQL_MODE: "external", ...extra });
  Object.assign(f.model.services.web.environment, {
    MYSQL_HOST: "host-machine", MYSQL_PORT: "3306", MYSQL_DATABASE: "existing_db",
    MYSQL_USER: "existing_user", MYSQL_PASSWORD: "existing-secret",
  });
  delete f.model.services.mysql;
}

test("service choices derive defaults and support mixed deployments from selected configuration", () => {
  const choose = (config, options = {}) => resolveServices(config, options);
  assert.equal(choose({}).mysql, "container");
  assert.equal(choose({}).ocr, "off");
  assert.equal(choose({}, { ocr: true }).ocr, "container");
  assert.equal(choose({ MATCH_OCR_ENDPOINT: "http://ocr:8010/recognize" }).ocr, "container");
  const selected = choose({ MYSQL_MODE: "external", OCR_MODE: "external", MATCH_OCR_ENDPOINT: "http://host-machine:8011/recognize" });
  assert.equal(selected.environment.MYSQL_HOST, "host-machine");
  assert.equal(selected.environment.MATCH_OCR_INTERNAL_HOST, "host-machine");
  assert.equal(choose({ MYSQL_MODE: "external", OCR_MODE: "container" }).ocr, "container");
  assert.equal(choose({ MYSQL_MODE: "external", MYSQL_HOST: "10.0.0.4", MYSQL_PORT: "3307" }).environment.MYSQL_PORT, "3307");
  assert.equal(choose({ MYSQL_MODE: "external" }, { environment: { MYSQL_MODE: "container" } }).mysql, "external");
  for (const config of [{ MYSQL_MODE: "typo" }, { OCR_MODE: "typo" }, { OCR_MODE: "external" },
    { OCR_MODE: "off", MATCH_OCR_ENDPOINT: "https://ocr.example/recognize" },
    { MYSQL_MODE: "external", MYSQL_HOST: "localhost" },
    { OCR_MODE: "external", MATCH_OCR_ENDPOINT: "http://127.0.0.1:8010/recognize" },
    { OCR_MODE: "container", MATCH_OCR_ENDPOINT: "https://ocr.example/recognize" }]) {
    assert.throws(() => choose(config), undefined, JSON.stringify(config));
  }
  assert.throws(() => choose({ OCR_MODE: "external", MATCH_OCR_ENDPOINT: "https://ocr.example/recognize" }, { ocr: true }), /conflicts/);
});

test("external MySQL checks connectivity before downtime and backs up the selected database without root/server operations", async () => {
  const f = fixture({ running: "redis\nweb\ncron\n" });
  externalMysql(f);
  await f.manage("update");
  const calls = commands(f.calls);
  const probe = calls.findIndex(command => command.includes("SELECT 1"));
  const dump = calls.findIndex(command => command.includes("mysqldump"));
  assert.ok(probe < calls.indexOf("stop web cron") && calls.indexOf("stop web cron") < dump);
  assert.ok(calls[dump].startsWith("run --rm --no-deps -T mysql-client"));
  assert.ok(!calls.some(command => command.includes("MYSQL_ROOT_PASSWORD") || command.startsWith("exec -T mysql")));
  assert.ok(calls.includes("up -d --no-recreate --wait --wait-timeout 180 redis"));
  assert.ok(!f.calls.some(({ args }) => args.includes("--profile") && args.includes("mysql-container")));
  assert.ok(calls.indexOf("run --rm --no-deps migrate") > dump);
  assert.equal(JSON.parse(readFileSync(manifest(f.root), "utf8")).mysqlMode, "external");
});

test("unreachable external MySQL leaves writers running; dump failure/empty dump blocks migration and resumes writers", async () => {
  const unreachable = fixture({ running: "web\ncron\n", failure: command => command.some(value => value.includes("SELECT 1")) });
  externalMysql(unreachable);
  await assert.rejects(unreachable.manage("update"), /simulated/);
  assert.ok(!commands(unreachable.calls).some(command => command.startsWith("stop ")));
  for (const options of [{ emptyDump: true }, { failure: command => command.some(value => value.includes("mysqldump")) }]) {
    const f = fixture({ running: "web\ncron\n", ...options });
    externalMysql(f);
    await assert.rejects(f.manage("update"));
    assert.ok(!commands(f.calls).includes("run --rm --no-deps migrate"));
    assert.equal(commands(f.calls).at(-1), `${resumeCommand} web cron`);
  }
});

test("explicit container OCR works without repeated flags and external OCR is never built or started", async () => {
  const internal = fixture();
  writeConfig(join(internal.root, ".env"), {"OCR_MODE": "container"});
  internal.model.services.web.environment.MATCH_OCR_ENDPOINT = "http://ocr:8010/recognize";
  await internal.manage("up");
  assert.ok(commands(internal.calls).some(command => command.startsWith("build ") && command.endsWith(" ocr")));
  const external = fixture();
  writeConfig(join(external.root, ".env"), {"OCR_MODE": "external", "MATCH_OCR_ENDPOINT": "http://host-machine:8011/recognize"});
  Object.assign(external.model.services.web.environment, {
    MATCH_OCR_ENDPOINT: "http://host-machine:8011/recognize", MATCH_OCR_INTERNAL_HOST: "host-machine",
  });
  await external.manage("update");
  const calls = commands(external.calls);
  assert.ok(calls.findIndex(command => command.endsWith("docker/probe-ocr.mjs")) < calls.indexOf("stop web cron"));
  assert.ok(!calls.some(command => /^(build|up).* ocr$/.test(command)));
});

test("external OCR preflight failure stops deployment before writer downtime", async () => {
  const f = fixture({ failure: command => command.includes("docker/probe-ocr.mjs") });
  externalMysql(f, { OCR_MODE: "external", MATCH_OCR_ENDPOINT: "http://host-machine:8011/recognize" });
  Object.assign(f.model.services.web.environment, { MATCH_OCR_ENDPOINT: "http://host-machine:8011/recognize", MATCH_OCR_INTERNAL_HOST: "host-machine" });
  await assert.rejects(f.manage("update"), /simulated/);
  assert.ok(!commands(f.calls).some(command => command.startsWith("stop ")));
});

test("maintenance commands remain available with an invalid external endpoint or conflicting OCR flag", async () => {
  for (const action of ["status", "logs", "down"]) {
    const f = fixture();
    writeConfig(join(f.root, ".env"), {"OCR_MODE": "external", "MATCH_OCR_ENDPOINT": "invalid", "MYSQL_MODE": "external", "MYSQL_HOST": "localhost", "RESOURCE_EXTERNAL_CONCURRENCY": "invalid"});
    await f.manage(action, "--ocr");
    assert.ok(!commands(f.calls).some(command => /^(build|up|stop|run) /.test(command)));
    for (const call of f.calls.filter(({ args }) => args[0] === "compose" && args[1] !== "version")) {
      assert.equal(call.options.input, undefined);
      assert.ok(!call.args.includes("-"));
      assert.equal(call.options.environment.WZYWT_COMPOSE_MANAGED, "1");
    }
  }
});

test("external OCR health probe requires the six-page service and hides response/token details on failure", async () => {
  const environment = { MATCH_OCR_ENDPOINT: "http://host-machine:8011/recognize", MATCH_OCR_INTERNAL_HOST: "host-machine", DEPLOY_ENVIRONMENT: "production", MATCH_OCR_TOKEN: "private-token" };
  await probeOcr(environment, async (url, options) => {
    assert.equal(url.href, "http://host-machine:8011/health");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.Authorization, "Bearer private-token");
    return { ok: true, json: async () => ({ status: "ok", service: "wzywt-ocr-preview", fullMatchReady: true }) };
  });
  for (const payload of [{ status: "ok" }, { status: "ok", service: "wzywt-ocr-preview", fullMatchReady: false }]) {
    await assert.rejects(probeOcr(environment, async () => ({ ok: true, json: async () => payload })), /health\/six-page/);
  }
  await assert.rejects(probeOcr(environment, async () => { throw new Error("private-token"); }), error => !error.message.includes("private-token"));
});

test("test-data cleanup defaults to preview inside the deployed network without downtime or backup", async () => {
  const f = fixture();
  await f.manage("clean-test-data");
  const calls = commands(f.calls);
  assert.ok(calls.some(command => command.endsWith("web scripts/compose/compose-clean-test-data.mjs --check")));
  assert.ok(calls.some(command => command.endsWith("web scripts/compose/compose-clean-test-data.mjs --dry-run")));
  assert.ok(!calls.some(command => /^(stop|build|up) /.test(command)));
  assert.equal(f.calls.filter(call => call.options.outputFile).length, 0);
  assert.equal(parseComposeModel(f.calls.find(call => call.command.includes("--dry-run")).options.input).services.web.restart, "no");
  assert.throws(() => parseArguments(["clean-test-data", "--apply", "--dry-run"]), /one cleanup mode/);
  assert.throws(() => parseArguments(["up", "--apply"]), /Unknown argument/);
});

test("test-data cleanup checks the image before stopping writers and resumes on backup failure", async () => {
  const missing = fixture({ failure: command => command.includes("--check") && command.includes("scripts/compose/compose-clean-test-data.mjs") });
  await assert.rejects(missing.manage("clean-test-data", "--apply"));
  assert.ok(!commands(missing.calls).some(command => command.startsWith("stop ")));
  const empty = fixture({ emptyDump: true });
  await assert.rejects(empty.manage("clean-test-data", "--apply"), /empty/);
  assert.ok(commands(empty.calls).includes("stop web cron"));
  assert.ok(commands(empty.calls).includes(resumeCommand + " web cron"));
  assert.ok(!empty.calls.some(call => call.command.includes("--apply")));
});

test("test-data apply backs up first, binds the batch, resumes existing writers and preserves their container configuration", async () => {
  const f = fixture({ containerStates: [
    { Service: "mysql", State: "running" }, { Service: "redis", State: "running" },
    { Service: "web", State: "running" }, { Service: "cron", State: "running" },
    { Service: "web", State: "exited", ID: "intentionally-stopped-web" },
  ] });
  Object.assign(f.model.services.web.environment, { MYSQL_PASSWORD: "fixture-db-password", MYSQL_HOST: "mysql", MYSQL_DATABASE: "wzywt", MYSQL_USER: "wzywt" });
  await f.manage("clean-test-data", "--apply");
  const apply = f.calls.findIndex(call => call.command.includes("--apply"));
  assert.ok(apply > 0);
  assert.equal(f.calls.slice(0, apply).filter(call => call.options.outputFile).length, 3);
  assert.ok(commands(f.calls).includes(resumeCommand + " web cron"));
  const command = f.calls[apply].command;
  assert.ok(command.includes("--volume"));
  assert.ok(command.includes("--name"));
  assert.ok(!command.includes("--rm"), "keep failed jobs inspectable until confirmed finished");
  assert.equal(parseComposeModel(f.calls[apply].options.input).services.web.restart, "no", "inspectable one-shot jobs must never inherit unless-stopped");
  const backup = dirname(manifest(f.root));
  const state = JSON.parse(readFileSync(join(backup, "cleanup-state.json"), "utf8"));
  assert.equal(state.status, "completed");
  assert.deepEqual(state.resumeContainerIds, ["web", "cron"]);
  assert.equal(JSON.parse(readFileSync(join(backup, "cleanup-meta.json"), "utf8")).sqlSha256, fileDigest(join(backup, "database.sql")));
  assert.ok(!commands(f.calls).some(command => command.startsWith("build ") || command.endsWith("migrate")));
});

test("a failed or disconnected cleanup retains the maintenance identity and leaves writers stopped for verification", async () => {
  const f = fixture({ failure: command => command.includes("--apply") });
  Object.assign(f.model.services.web.environment, { MYSQL_PASSWORD: "fixture-db-password" });
  await assert.rejects(f.manage("clean-test-data", "--apply"), error => {
    assert.match(error.message, /\nCleanup failed after starting; writers remain stopped/);
    assert.doesNotMatch(error.message, /\\nCleanup/);
    return true;
  });
  const state = JSON.parse(readFileSync(join(dirname(manifest(f.root)), "cleanup-state.json"), "utf8"));
  assert.equal(state.status, "failed-or-disconnected");
  assert.ok(state.maintenanceContainer.startsWith("wzywt-test-cleanup-"));
  assert.deepEqual(state.resumeServices, ["web", "cron"]);
  assert.ok(!commands(f.calls).some(command => command.startsWith(resumeCommand)));
  assert.ok(!f.calls.some(call => call.args[0] === "rm"));
});

test("container cleanup accepts only the matching nonempty SQL backup checksum and retains a verified copy", () => {
  const f = fixture();
  const mount = join(f.root, "batch");
  const records = join(mount, "records");
  mkdirSync(records, { recursive: true });
  const env = { DATABASE_URL: "mysql://fixture:private@mysql:3307/wzywt" };
  const source = join(mount, "database.sql");
  writeFileSync(source, "complete SQL fixture");
  const metadata = { version: 1, target: cleanupTarget(env), sqlSha256: fileDigest(source) };
  writeFileSync(join(mount, "cleanup-meta.json"), JSON.stringify(metadata));
  assert.equal(readFileSync(composeBackup(records, env, mount), "utf8"), "complete SQL fixture");
  const wrong = join(mount, "wrong");
  mkdirSync(wrong);
  assert.throws(() => composeBackup(wrong, { DATABASE_URL: "mysql://fixture:private@mysql:3308/wzywt" }, mount), /target or checksum/);
  writeFileSync(source, "changed");
  assert.throws(() => composeBackup(wrong, env, mount), /target or checksum/);
});


test("container test cleanup dumps the selected target instead of stale MySQL container initialization settings", async () => {
  const f = fixture();
  const selected = { MYSQL_HOST: "mysql", MYSQL_PORT: "3306", MYSQL_DATABASE: "new_deployment", MYSQL_USER: "new_app", MYSQL_PASSWORD: "private-selected-db-password" };
  writeConfig(join(f.root, ".env"), selected);
  Object.assign(f.model.services.web.environment, selected);
  // mysql's running container was initialized against the previous database.
  assert.equal(f.model.services.mysql.environment.MYSQL_DATABASE, "wzywt");
  await f.manage("clean-test-data", "--apply");
  const calls = commands(f.calls);
  const probe = calls.findIndex(command => command.includes("SELECT 1"));
  const dump = f.calls.find(call => call.command.some(value => value.includes("mysqldump")));
  assert.ok(probe >= 0 && probe < calls.indexOf("stop web cron"));
  assert.ok(dump.command.includes("mysql-client"));
  assert.ok(!calls.some(command => command.startsWith("exec -T mysql")));
  const client = parseComposeModel(dump.options.input).services["mysql-client"].environment;
  for (const key of ["MYSQL_HOST", "MYSQL_PORT", "MYSQL_DATABASE", "MYSQL_USER"]) assert.equal(client[key], selected[key]);
  assert.equal(client.MYSQL_PWD, selected.MYSQL_PASSWORD);
  const meta = JSON.parse(readFileSync(join(dirname(manifest(f.root)), "cleanup-meta.json"), "utf8"));
  assert.deepEqual(meta.target, cleanupTarget(selected));
  assert.ok(!f.calls.some(call => call.args.join(" ").includes(selected.MYSQL_PASSWORD)));
  assert.ok(!f.logs.some(message => message.includes(selected.MYSQL_PASSWORD)));

  const unreachable = fixture({ failure: command => command.some(value => value.includes("SELECT 1")) });
  await assert.rejects(unreachable.manage("clean-test-data", "--apply"), /simulated/);
  assert.ok(!commands(unreachable.calls).some(command => command.startsWith("stop ")));
});

test("every cleanup mode validates actual container mounts before loading cleanup code or touching the database", async () => {
  const environment = { APP_RUNTIME: "docker", STORAGE_MODE: "rclone", MYSQL_PASSWORD: "fixture-db-password" };
  for (const mode of ["--check", "--dry-run", "--apply"]) {
    await assert.rejects(runComposeCleanup([mode], {
      environment,
      readMountInfo: () => "1 0 8:1 / / rw - ext4 /dev/sda rw\n",
      loadCleanup: () => assert.fail("invalid mounts must stop before loading database cleanup code"),
    }), /active rclone bind mount/);
  }
  const mounts = ["/app/data/media", "/app/public/heroes/images", "/app/public/heroes/skins"].map((path, index) =>
    `${index + 2} 1 0:2 / ${path} rw - fuse.rclone oss:bucket rw`).join("\n");
  let previewed = false;
  await runComposeCleanup([], {
    environment, readMountInfo: () => mounts,
    loadCleanup: async () => ({ runCleanup: async (args, options) => {
      previewed = true;
      assert.deepEqual(args, ["--dry-run"]);
      assert.equal(options.environment.STORAGE_MODE, "rclone");
    } }),
  });
  assert.equal(previewed, true);
});


test("one dotenv file is parsed without execution and reread for each command", async () => {
  const f = fixture();
  const file = join(f.root, ".env");
  writeConfig(file, { PORT: 8001, SESSION_COOKIE_SECURE: false, RESOURCE_EXTERNAL_RPS: 12, COMPOSE_BACKUP_DIR: join(f.root, "data/docker-backups/owned backups") });
  await f.manage("check");
  let call = f.calls.find(({ command }) => command.join(" ") === "config --format json");
  let runtime = parseComposeModel(call.options.input);
  assert.equal(runtime.services.web.environment.RESOURCE_EXTERNAL_RPS, "12");
  assert.equal(runtime.services.web.environment.SESSION_COOKIE_SECURE, "0");
  assert.equal(call.options.environment.PORT, "8001");
  f.calls.length = 0;
  writeConfig(file, { RESOURCE_EXTERNAL_RPS: 17, SESSION_COOKIE_SECURE: true });
  await f.manage("check");
  call = f.calls.find(({ command }) => command.join(" ") === "config --format json");
  runtime = parseComposeModel(call.options.input);
  assert.equal(runtime.services.web.environment.RESOURCE_EXTERNAL_RPS, "17", "the second command must reread the same .env file");
  assert.equal(runtime.services.web.environment.SESSION_COOKIE_SECURE, "1");
  const marker = join(f.root, "executed-marker");
  writeFileSync(file, 'require("node:fs").writeFileSync(' + JSON.stringify(marker) + ', "executed");');
  await assert.rejects(f.manage("check"));
  assert.equal(existsSync(marker), false, "user configuration is data and must never execute as Node code");
});

test("selected dotenv config excludes host deployment variables and unrelated environment files", async () => {
  const f = fixture({ environment: {
    MYSQL_MODE: "external", MYSQL_HOST: "unrelated-host", MYSQL_PASSWORD: "host-database-secret",
    DATABASE_URL: "mysql://other:other@unrelated/other", SESSION_SECRET: "host-session-secret",
    MEDIA_USER_STORED_QUOTA_BYTES: "7", PUBLIC_ORIGIN: "https://unrelated.example", RESOURCE_EXTERNAL_RPS: "0", COMPOSE_FILE: "unrelated.yaml",
    COMPOSE_PROJECT_NAME: "unrelated-project", COMPOSE_ENV_FILES: "unrelated.env", COMPOSE_PROFILES: "ocr",
    BIND_ADDRESS: "8.8.8.8", PORT: "9999",
  } });
  const secret = "selected-private-database-value";
  writeConfig(join(f.root, ".env"), {
    COMPOSE_PROJECT_NAME: "selected-project", MYSQL_PASSWORD: secret, RESOURCE_EXTERNAL_RPS: 14,
    DATABASE_URL: "mysql://native:password@host-native/original", REDIS_URL: "redis://native:6379", MEDIA_STORAGE_DIR: "/native/media",
    BIND_ADDRESS: "127.0.0.1", PORT: 8012, PUBLIC_ORIGIN: "http://192.168.1.20:8012",
  });
  writeFileSync(join(f.root, ".env.local"), "COMPOSE_PROJECT_NAME=legacy-project\nMYSQL_PASSWORD=implicit-secret\n");
  writeFileSync(join(f.root, ".env.docker"), "MYSQL_MODE=external\nMYSQL_HOST=legacy-host\n");
  await f.manage("check");
  const resolver = f.calls.find(({ args }) => args.includes("--environment"));
  assert.equal(resolver.args[resolver.args.indexOf("--env-file") + 1], join(f.root, ".env"));
  for (const key of ["COMPOSE_PROJECT_NAME", "MYSQL_PASSWORD", "PUBLIC_ORIGIN", "PORT", "COMPOSE_ENV_FILES"]) {
    assert.equal(resolver.options.environment[key], undefined, "shell configuration must not override the selected file");
  }
  const calls = f.calls.filter(({ options }) => options.input !== undefined);
  for (const call of calls) {
    assert.equal(call.args[call.args.indexOf("--env-file") + 1], call.args.includes("--environment") ? join(f.root, ".env") : devNull);
    assert.equal(call.options.environment.COMPOSE_PROJECT_NAME, "selected-project");
    assert.equal(call.options.environment.BIND_ADDRESS, "127.0.0.1");
    assert.equal(call.options.environment.PORT, "8012");
    for (const name of ["DATABASE_URL", "MYSQL_PASSWORD", "SESSION_SECRET", "MEDIA_USER_STORED_QUOTA_BYTES", "COMPOSE_FILE", "COMPOSE_ENV_FILES"]) {
      assert.equal(call.options.environment[name], undefined, name + " must not leak into the Compose command environment");
    }
    assert.ok(!call.args.join(" ").includes(secret));
    const runtime = parseComposeModel(call.options.input);
    assert.equal(runtime.services.web.environment.MYSQL_HOST, "mysql");
    assert.equal(runtime.services.web.environment.MYSQL_PASSWORD, secret);
    assert.equal(runtime.services.web.environment.DATABASE_URL, undefined, "Docker must not inherit the native database from shared .env");
    assert.equal(runtime.services.web.environment.REDIS_URL, "redis://redis:6379/0");
    assert.equal(runtime.services.web.environment.MEDIA_STORAGE_DIR, "/app/data/media");
    assert.equal(runtime.services.web.environment.RESOURCE_EXTERNAL_RPS, "14");
    assert.equal(runtime.services.web.environment.PUBLIC_ORIGIN, "http://192.168.1.20:8012");
  }
  assert.ok(!f.logs.some(line => line.includes(secret)));
});

test("legacy dotenv migration is explicit, preserves credentials and paths, and never overwrites", async () => {
  const f = fixture();
  const configFile = join(f.root, ".env");
  const legacyFile = join(f.root, ".env.docker");
  rmSync(configFile);
  const secret = 'original $password:${HOME} # "quoted"';
  const legacy = "MYSQL_MODE=external\nMYSQL_HOST=10.0.0.8\nMYSQL_PORT=4407\nMYSQL_DATABASE=original_db\nMYSQL_USER=original_user\n"
    + "MYSQL_PASSWORD='" + secret + "'\nSESSION_SECRET=" + "s".repeat(64)
    + "\nCOMPOSE_PROJECT_NAME=original-project\nSTORAGE_MODE=rclone\nOSS_MOUNT_PATH=/mnt/oss\nOSS_DATA_PATH='/mnt/oss/project files'\nCOMPOSE_BACKUP_DIR='/srv/old backups'\n";
  writeFileSync(legacyFile, legacy);
  await assert.rejects(f.manage("init"), /migrate-config/);
  await assert.rejects(f.manage("check"), /migrate-config|missing/);
  assert.equal(existsSync(configFile), false);
  await f.manage("migrate-config", "--from", legacyFile);
  const migrated = readConfig(configFile);
  assert.equal(migrated.MYSQL_PASSWORD, secret);
  assert.equal(migrated.SESSION_SECRET, "s".repeat(64));
  assert.equal(migrated.MYSQL_PORT, "4407");
  assert.match(migrated.COMPOSE_PROFILES, /mysql-.*MYSQL_MODE.*ocr-.*OCR_MODE/);
  assert.match(migrated.COMPOSE_FILE, /compose\.yaml.*compose\.oss\.yaml/);
  assert.equal(migrated.MYSQL_DATABASE, "original_db");
  assert.equal(migrated.COMPOSE_PROJECT_NAME, "original-project");
  assert.equal(migrated.OSS_DATA_PATH, "/mnt/oss/project files");
  assert.equal(migrated.COMPOSE_BACKUP_DIR, "/srv/old backups");
  assert.equal(readFileSync(legacyFile, "utf8"), legacy);
  const saved = readFileSync(configFile, "utf8");
  await assert.rejects(f.manage("migrate-config", "--from", legacyFile), /already exists/);
  assert.equal(readFileSync(configFile, "utf8"), saved);
  assert.equal(f.calls.length, 0, "configuration migration must not contact Docker or a database");
  assert.ok(!f.logs.some(line => line.includes(secret)));
});

test("invalid environment syntax and unsafe in-repository config paths stop before Docker", async () => {
  for (const source of ['MYSQL_PASSWORD="unfinished', 'PORT=8001\nPORT=8002', 'PORT=8001\0', 'module.exports = {};']) {
    const f = fixture();
    writeFileSync(join(f.root, ".env"), source);
    await assert.rejects(f.manage("check"));
    assert.equal(f.calls.length, 0);
  }
  const f = fixture();
  const unsafe = join(f.root, "public-config.env");
  writeConfig(unsafe, {});
  await assert.rejects(f.manage("check", "--env-file", unsafe));
  assert.equal(f.calls.length, 0, "build-visible private files must be rejected before Docker sees the context");
});


test("internal configuration normalization accepts scalar values without accepting executable or nested inputs", () => {
  assert.deepEqual(normalizeDockerConfig({ PORT: 8001, SESSION_COOKIE_SECURE: false }), { PORT: "8001", SESSION_COOKIE_SECURE: "0" });
  for (const input of [[], { MYSQL_PASSWORD: { nested: "private" } }, { PORT: NaN }, { MYSQL_PASSWORD: null }]) {
    assert.throws(() => normalizeDockerConfig(input));
  }
});


test("legacy migration refuses ambiguous dollar and backslash quoting without writing a partial target", async () => {
  for (const password of ["$secret" + "\\", "$secret" + "\\'quoted"]) {
    const f = fixture();
    const target = join(f.root, ".env");
    const source = join(f.root, ".env.docker");
    rmSync(target);
    writeConfig(source, { MYSQL_PASSWORD: password });
    const original = readFileSync(source, "utf8");
    await assert.rejects(f.manage("migrate-config", "--from", source), /ambiguous dotenv quoting/);
    assert.equal(existsSync(target), false);
    assert.equal(readFileSync(source, "utf8"), original);
    assert.equal(f.calls.length, 0);
  }
});


test("backup and update dump the selected database even when the existing MySQL container was initialized for another database", async () => {
  for (const action of ["backup", "update"]) {
    const f = fixture({ runningMysqlDatabase: "database_a" });
    const selected = { MYSQL_HOST: "mysql", MYSQL_PORT: "3306", MYSQL_DATABASE: "database_b", MYSQL_USER: "app_b", MYSQL_PASSWORD: "selected-private-database-password" };
    writeConfig(join(f.root, ".env"), selected);
    Object.assign(f.model.services.web.environment, selected);
    Object.assign(f.model.services.mysql.environment, selected);
    await f.manage(action);
    const calls = commands(f.calls);
    const probe = f.calls.find(call => call.command.some(value => value.includes("SELECT 1")));
    const dump = f.calls.find(call => call.command.some(value => value.includes("mysqldump")));
    assert.ok(probe && dump);
    assert.ok(f.calls.indexOf(probe) < calls.indexOf("stop web cron"));
    assert.ok(calls.indexOf("stop web cron") < f.calls.indexOf(dump));
    assert.ok(probe.command.includes("mysql-client"));
    const runtime = parseComposeModel(probe.options.input);
    const client = runtime.services["mysql-client"].environment;
    for (const key of ["MYSQL_HOST", "MYSQL_PORT", "MYSQL_DATABASE", "MYSQL_USER"]) {
      assert.equal(client[key], selected[key]);
      assert.equal(runtime.services.migrate.environment[key], selected[key]);
    }
    assert.equal(client.MYSQL_PWD, selected.MYSQL_PASSWORD);
    assert.deepEqual(dump.command.slice(0, 5), ["exec", "-T", "mysql", "sh", "-ec"]);
    assert.match(dump.command[5], /--databases "\$1"/);
    assert.ok(!dump.command[5].includes("MYSQL_DATABASE"), "old initialization database must not select the dump target");
    assert.equal(dump.command.at(-2), "wzywt-dump");
    assert.equal(dump.command.at(-1), selected.MYSQL_DATABASE);
    for (const call of [probe, dump]) {
      assert.ok(!call.args.join(" ").includes(selected.MYSQL_PASSWORD));
      assert.ok(!call.args.join(" ").includes("b".repeat(64)), "root credentials remain inside the database container");
      const effective = parseComposeModel(call.options.input);
      for (const role of ["web", "cron", "migrate", "mysql-client"]) assert.equal(effective.services[role].environment.MYSQL_ROOT_PASSWORD, undefined);
    }
    assert.match(readFileSync(join(dirname(manifest(f.root)), "database.sql"), "utf8"), /database=database_b/);
  }
});

test("unreachable selected container database stops backup and update before stopping writers", async () => {
  for (const action of ["backup", "update"]) {
    const f = fixture({ failure: command => command.some(value => value.includes("SELECT 1")) });
    await assert.rejects(f.manage(action), /simulated/);
    const calls = commands(f.calls);
    assert.ok(!calls.some(command => command.startsWith("stop ") || command.includes("mysqldump") || command.endsWith(" migrate")));
    assert.ok(!existsSync(join(f.root, "data/docker-backups")));
  }
});
