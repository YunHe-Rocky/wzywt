import { createPodman } from "./compose/podman.mjs";
import { composeProvider } from "./compose/podman-run.mjs";
import { verifyBackup } from "./compose/verify-backup.mjs";
import { archiveReuseMode, previousExport, publishArchive } from "./compose/archive-reuse.mjs";
import { importCommand } from "./compose/import-local.mjs";
import { inspectDump, requireEmptyTarget, restoreDump } from "./compose/sql-import.mjs";
import { spawnSync } from "node:child_process";
import { assertDockerConfigPath, composeConfigReadEnvironment, createComposeEnvironment, emptyComposeEnvFile, loadDockerConfig, migrateDockerConfig, parseComposeEnvironment, withComposeInput } from "./compose/compose-config.mjs";
import { fileDigest, cleanupTarget } from "./compose/compose-clean-test-data.mjs";
import { randomBytes, randomUUID } from "node:crypto";
import {
  closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync,
  rmdirSync, statSync, writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { verifyPublicEntry } from "./deployment/public-entry-smoke.mjs";
import { validateContainerIngress } from "../docker/validate-runtime.mjs";
import { resolveOcrEndpoint } from "../src/lib/public-origin.ts";
import { assertRcloneMount, prepareStorage, resolveStorage, validateStorageModel } from "./compose/compose-storage.mjs";
import { resolveServices } from "./compose/compose-services.mjs";
import { databaseUrl } from "../docker/runtime-env.mjs";
import { readResourceSettings } from "../src/core/resource-settings.ts";
import { capacityPlan, assertLiveLimits } from "./compose/compose-capacity.mjs";
import { composeRuntime, serializeRuntime, parseComposeModel } from "./compose/compose-runtime.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const actions = new Set(["init", "prepare", "verify-backup", "migrate-config", "import-local", "verify-media", "check", "up", "update", "status", "logs", "down", "backup", "sync-heroes", "clean-test-data"]);
const services = new Set(["mysql", "mysql-client", "redis", "web", "cron", "ocr", "migrate", "storage-init"]);
const help = `Usage: node scripts/compose.mjs <command> [options]

  init          Generate .env with random credentials; never overwrite it.
  prepare       Build and initialize storage and datastores only. No schema, Web or Cron.
  verify-backup Check the sizes and SHA-256 of a backup directory supplied with --from.
  import-local  Preview --from MEDIA_DIR [--avatars DIR] [--heroes DIR] [--database trusted.sql].
                --apply backs up before copying. SQL requires an empty container database and stopped writers.
  verify-media  Check database references and SHA-256 against the mounted objects.
  migrate-config  Convert a legacy .env.docker with --from PATH, preserving credentials and the original file.
  check         Validate Docker, Compose, credentials and service configuration.
  up / update   Build, pause writers, back up SQL/media/crawler files, migrate and start.
                --verify-media checks referenced objects before starting writers.
  status        Show service status.
  logs [name]   Follow the last 100 log lines (Ctrl+C to exit).
  down          Stop the stack; preserve all volumes and backups.
  backup        Pause writers, back up SQL/media/crawler files, then resume containers.
  sync-heroes   Run the independent hero synchronization job.
  clean-test-data  Preview test records inside the deployed network; --apply pauses writers and backs up before cleanup.

Options: init --engine docker|podman, --env-file PATH, --backup-dir PATH, --ocr; clean-test-data accepts --dry-run (default) or --apply
Defaults: .env; COMPOSE_BACKUP_DIR or the storage-mode backup directory;
MYSQL_MODE=container|external, OCR_MODE=off|container|external select services.
STORAGE_MODE=rclone selects compose.oss.yaml automatically. Legacy --ocr works.
Node >=24 and Compose >=2.28 with Docker or local Podman (cgroup v2). Host npm dependencies,
Git, MySQL and Redis are unnecessary when using container services.
Failed migration/activation leaves writers stopped for recovery; no schema rollback
or volume deletion is attempted. Backups contain private data: retain them safely.
`;

export function parseArguments(args) {
  const options = { action: args[0] || "help", envFile: ".env", backupDir: undefined, ocr: false };
  if (["help", "--help", "-h"].includes(options.action)) return { ...options, action: "help" };
  if (!actions.has(options.action)) throw new Error(`Unknown command: ${options.action}`);
  for (let index = 1; index < args.length; index += 1) {
    const arg = args[index];
    if (["--apply", "--dry-run"].includes(arg) && ["clean-test-data", "import-local"].includes(options.action)) {
      if (options.cleanupMode) throw new Error("Choose one cleanup mode: --dry-run or --apply");
      options.cleanupMode = arg;
    }
    else if (arg === "--engine" && options.action === "init") {
      if (options.engine || !["docker", "podman"].includes(args[index + 1])) throw new Error("Choose one engine: docker or podman");
      options.engine = args[++index];
    }
    else if (options.action === "import-local" && ["--from", "--avatars", "--heroes", "--database"].includes(arg)) {
      const value = args[++index], key = arg.slice(2);
      if (!value || value.startsWith("--") || options[key]) throw new Error(arg + " requires one source path");
      options[key] = value;
    }
    else if (arg === "--verify-media" && ["up", "update"].includes(options.action)) options.verifyMedia = true;
    else if (arg === "--ocr") options.ocr = true;
    else if (arg === "--env-file" || arg === "--backup-dir" || (arg === "--from" && ["migrate-config", "verify-backup"].includes(options.action))) {
      const value = args[++index];
      if (!value || value.startsWith("--")) throw new Error(`${arg} requires a path`);
      options[arg === "--env-file" ? "envFile" : arg === "--from" ? "from" : "backupDir"] = value;
    } else if (options.action === "logs" && services.has(arg) && !options.service) options.service = arg;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (options.action === "import-local" && !options.from) throw new Error("import-local requires --from MEDIA_DIR");
  if (options.action === "verify-backup" && !options.from) throw new Error("verify-backup requires --from BACKUP_DIR");
  if (options.action === "migrate-config" && !options.from) throw new Error("migrate-config requires --from PATH to the existing .env.docker");
  return options;
}

export function runDocker(args, options = {}) {
  return withComposeInput(args, options, runDockerCommand);
}

function runDockerCommand(args, options) {
  let outputFd, inputFd;
  try {
    if (options.inputFile) {
      if (options.input !== undefined) throw new Error("Cannot use stdin for both Compose and the SQL export");
      inputFd = openSync(options.inputFile, "r");
    }
    if (options.outputFile) outputFd = openSync(options.outputFile, "wx", 0o600);
    const binary = options.binary || "docker";
    const child = spawnSync(binary, args, {
      cwd: options.cwd,
      env: options.environment,
      shell: false,
      windowsHide: true,
      encoding: "utf8",
      input: options.input,
      maxBuffer: 8 * 1024 * 1024,
      stdio: [inputFd ?? (options.input === undefined ? "ignore" : "pipe"),
        outputFd !== undefined ? outputFd : options.capture ? "pipe" : "inherit",
        options.capture && outputFd === undefined && !options.diagnostics ? "pipe" : "inherit"],
    });
    if (child.error) {
      if (child.error.code === "ENOENT" && options.binary) throw new Error(binary + " not found. Install Podman and the standalone Go Compose provider (PODMAN_COMPOSE_PROVIDER).");
      if (child.error.code === "ENOENT") throw new Error("Docker was not found. Install/start Docker Desktop (Linux containers) or Docker Engine with Compose.");
      throw child.error;
    }
    if (child.status !== 0) {
      // Compose config can contain secrets; never print captured output in errors.
      if (options.binary) throw new Error(`${binary} ${args[0] === "--remote=false" ? args.find(arg => !arg.startsWith("--")) : args[0]} failed (exit ${child.status ?? child.signal})`);
      throw new Error(`Docker command failed (exit ${child.status ?? child.signal}): docker ${args.join(" ")}`);
    }
    return child.stdout || "";
  } finally {
    if (inputFd !== undefined) closeSync(inputFd);
    if (outputFd !== undefined) closeSync(outputFd);
  }
}

function requireSecret(value, name, minLength) {
  if (typeof value !== "string" || value.length < minLength || /__GENERATE_|change[-_]?me|example|password123/i.test(value)) {
    throw new Error(`${name} must be a private value of at least ${minLength} characters; run init to generate credentials.`);
  }
}

export function validateModel(model, ocr, mysqlMode = "container") {
  const web = model.services?.web?.environment || {};
  readResourceSettings(web);
  validateContainerIngress(web);
  const mysql = mysqlMode === "container" ? model.services?.mysql?.environment || {} : web;
  if (mysqlMode === "container") {
    requireSecret(mysql.MYSQL_PASSWORD, "MYSQL_PASSWORD", 16);
    requireSecret(mysql.MYSQL_ROOT_PASSWORD, "MYSQL_ROOT_PASSWORD", 16);
  } else if (!mysql.MYSQL_PASSWORD) throw new Error("External MySQL requires the existing MYSQL_PASSWORD.");
  if (mysqlMode === "external") databaseUrl(web);
  requireSecret(web.SESSION_SECRET, "SESSION_SECRET", 32);
  if (mysqlMode === "container" && !/^[a-zA-Z0-9_]+$/.test(mysql.MYSQL_DATABASE || "")) throw new Error("MYSQL_DATABASE must contain only letters, digits and underscores.");
  if (!mysql.MYSQL_USER || mysql.MYSQL_USER === "root") throw new Error("MYSQL_USER must be a dedicated non-root application account.");
  if (web.MATCH_OCR_ENDPOINT) {
    resolveOcrEndpoint(web.MATCH_OCR_ENDPOINT, web.DEPLOY_ENVIRONMENT, true, web.MATCH_OCR_INTERNAL_HOST);
    if (web.MATCH_OCR_TOKEN && !/^[\x21-\x7e]+$/.test(web.MATCH_OCR_TOKEN)) {
      throw new Error("MATCH_OCR_TOKEN must be ASCII without whitespace.");
    }
  }
  if (ocr && !web.MATCH_OCR_ENDPOINT) throw new Error("OCR requires MATCH_OCR_ENDPOINT=http://ocr:8010/recognize; use init --ocr for a new installation.");
  if (ocr) {
    requireSecret(web.MATCH_OCR_TOKEN, "MATCH_OCR_TOKEN", 32);
    if (web.MATCH_OCR_ENDPOINT !== "http://ocr:8010/recognize" || web.MATCH_OCR_INTERNAL_HOST !== "ocr") {
      throw new Error("--ocr requires MATCH_OCR_ENDPOINT=http://ocr:8010/recognize and MATCH_OCR_INTERNAL_HOST=ocr.");
    }
    if (model.services?.ocr?.environment?.OCR_TOKEN !== web.MATCH_OCR_TOKEN) {
      throw new Error("The web and OCR containers must use the same OCR token.");
    }
  }
}

function parseContainerStates(output) {
  const content = output.trim();
  if (!content) return [];
  let rows;
  try {
    // Compose releases emit either a JSON array or one JSON object per line.
    const parsed = JSON.parse(content);
    rows = Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    try { rows = content.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line)); }
    catch { throw new Error("Could not parse Compose container states; backup was not started."); }
  }
  if (rows.some((row) => !row || typeof row.Service !== "string" || typeof row.State !== "string")) {
    throw new Error("Compose returned incomplete container states; backup was not started.");
  }
  return rows;
}

export function createManager({ root = repoRoot, run = runDocker, log = console.log, verifyEntry = verifyPublicEntry,
  environment = process.env, checkMount = assertRcloneMount, prepare = prepareStorage } = {}) {
  const execute = (args, options = {}) => run(args, { cwd: root, ...options });
  return async function manage(options) {
    if (options.action === "help") { log(help); return; }
    if (options.action === "verify-backup") {
      const verified = verifyBackup(resolve(root, options.from));
      log("[compose] Verified SQL and both archives for project " + verified.project);
      return;
    }
    const configFile = resolve(root, options.envFile || ".env");
    assertDockerConfigPath(configFile, root);
    if (options.action === "migrate-config") {
      const from = resolve(root, options.from);
      migrateDockerConfig(from, configFile);
      log(`[compose] Migrated ${from} to ${configFile}; existing values and the original file were preserved. Review the config, then run check.`);
      return;
    }
    if (options.action === "init") {
      if (existsSync(configFile)) throw new Error(`${configFile} already exists; credentials were preserved.`);
      if (existsSync(resolve(root, ".env.docker"))) throw new Error("Legacy .env.docker exists; use migrate-config --from .env.docker to preserve existing credentials instead of generating new ones.");
      const template = readFileSync(resolve(root, ".env.example"), "utf8");
      let content = template.replace(/__GENERATE_[A-Z_]+__/g, () => randomBytes(32).toString("hex"));
      if (options.engine === "podman") content = content.replace(/^CONTAINER_ENGINE=.*$/m, "CONTAINER_ENGINE=podman")
        .replace(/^COMPOSE_BACKUP_REUSE=.*$/m, "COMPOSE_BACKUP_REUSE=reflink");
      if (options.ocr) content = content.replace(/^OCR_MODE=.*$/m, "OCR_MODE=container")
        .replace(/^MATCH_OCR_ENDPOINT=.*$/m, "MATCH_OCR_ENDPOINT=http://ocr:8010/recognize");
      try { writeFileSync(configFile, content, { flag: "wx", mode: 0o600 }); }
      catch (error) {
        if (error.code === "EEXIST") throw new Error(`${configFile} already exists; credentials were preserved.`);
        throw error;
      }
      log(`[compose] Created ${configFile}. Set PUBLIC_ORIGIN to the PC's LAN address for phone access.`);
      return;
    }
    if (!existsSync(configFile)) throw new Error(`${configFile} is missing; run init for a new installation or migrate-config --from .env.docker for an existing deployment.`);
    const declared = loadDockerConfig(configFile);
    const engine = declared.CONTAINER_ENGINE || "docker";
    if (!["docker", "podman"].includes(engine)) throw new Error("CONTAINER_ENGINE must be docker or podman");
    const podman = engine === "podman" ? createPodman(execute, environment, declared.PODMAN_OCI_RUNTIME) : null;
    const render = (args, execution) => podman
      ? execute(args.slice(1), { ...execution, binary: composeProvider(environment) })
      : execute(args, execution);
    const removeJob = id => podman ? podman.remove(id) : execute(["rm", id], { capture: true });
    const endpoint = () => podman ? "unix://local" : environment.DOCKER_HOST ||
      execute(["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"], { capture: true }).trim();
    const version = render(["compose", "version", "--short"], { capture: true }).trim().match(/^v?(\d+)\.(\d+)(?:\.(\d+))?/);
    if (!version || Number(version[1]) < 2 || (Number(version[1]) === 2 && Number(version[2]) < 28)) {
      throw new Error("Docker Compose >=2.28 is required to resolve the shared environment with config --environment.");
    }
    if (Number(version[1]) === 2 && Number(version[2]) === 30 && Number(version[3] || 0) === 0) {
      throw new Error("Docker Compose 2.30.0 has known stdin/anchor regressions; use 2.30.1 or newer before deployment.");
    }
    if (!podman) execute(["info", "--format", "{{.ServerVersion}}"], { capture: true });
    // Ask the same Compose parser used by native startup to resolve dollars,
    // quotes and references. Capture output because it contains credentials.
    const resolved = render(["compose", "--project-directory", root, "--env-file", configFile,
      "-f", resolve(root, "compose.yaml"), "config", "--environment"], {
      capture: true, environment: composeConfigReadEnvironment(declared, environment),
    });
    const config = parseComposeEnvironment(resolved, declared);
    const storage = resolveStorage(config, root, { backupDir: options.backupDir });
    const maintenance = ["down", "status", "logs"].includes(options.action);
    // Inspect/stop the existing project even while connection settings are being
    // corrected; these commands never start services or use their endpoints.
    const selected = maintenance ? resolveServices({}) : resolveServices(config, { ocr: options.ocr });
    const withOcr = selected.ocr === "container";
    const runtimeModel = maintenance ? undefined : composeRuntime(config, { selected, storage });
    // The inspectable cleanup job does not use --rm, which is otherwise the
    // Compose run option that overrides a service's restart policy.
    // Recovery uses --no-recreate, preserving the original Web container policy.
    if (options.action === "clean-test-data") runtimeModel.services.web.restart = "no";
    if (options.action === "import-local") runtimeModel.services.cron.restart = "no";
    const runtimeInput = runtimeModel ? serializeRuntime(runtimeModel) : undefined;
    const composeArgs = ["compose", "--project-directory", root, "--env-file", emptyComposeEnvFile, "-f", resolve(root, "compose.yaml")];
    if (storage.mode === "rclone") composeArgs.push("-f", resolve(root, "compose.oss.yaml"));
    if (config.COMPOSE_FILE?.split(/[:;]/).includes("docker/compose.yunaxis.yaml")) {
      composeArgs.push("-f", resolve(root, "docker/compose.yunaxis.yaml"));
    }
    if (runtimeInput !== undefined) composeArgs.push("-f", "-");
    // Maintenance commands also see/stop optional containers started earlier.
    if (selected.mysql === "container" || maintenance) composeArgs.push("--profile", "mysql-container");
    if (withOcr || maintenance) composeArgs.push("--profile", "ocr-container");
    const composeCLI = (args, execution = {}) => render([...composeArgs, ...args], {
      input: runtimeInput,
      environment: createComposeEnvironment({ ...config, ...storage.environment }, environment), ...execution,
    });
    // status/logs/down remain usable even if edited credentials need correction.
    let native, model;
    if (podman) {
      model = parseComposeModel(composeCLI(["--profile", "tools", "config", "--format", "json"], { capture: true }));
      native = podman.project(model, options.action);
    } else composeCLI(["config", "--quiet"], { capture: true });
    const compose = native?.command || composeCLI;
    if (options.action === "status") { compose(["ps", "--all"]); return; }
    if (options.action === "logs") { compose(["logs", "--follow", "--tail", "100", ...(options.service ? [options.service] : [])]); return; }

    // down/status/logs remain available when the mount is unavailable.
    if (options.action !== "down") {
      checkMount(storage);
      if (storage.mode === "rclone") {
        if (!endpoint().startsWith("unix://")) {
          throw new Error("rclone storage requires the local Docker Engine on the mounted Linux server.");
        }
      }
    }

    const lockDir = resolve(root, ".cache", "compose-deploy.lock");
    let locked = false;
    try {
      if (options.action !== "check") {
        mkdirSync(dirname(lockDir), { recursive: true });
        try { mkdirSync(lockDir); }
        catch (error) {
          if (error.code === "EEXIST") throw new Error(`Another operation holds ${lockDir}. If its process has exited, remove that empty lock directory and retry.`);
          throw error;
        }
        locked = true;
      }
      if (options.action === "down") { compose(["down"]); return; }
      // Include one-shot tools in the model without enabling them for startup.
      model ??= parseComposeModel(compose(["--profile", "tools", "config", "--format", "json"], { capture: true }));
      validateModel(model, withOcr, selected.mysql);
      validateStorageModel(model, storage);
      if (["check", "prepare", "up", "update", "sync-heroes"].includes(options.action)) {
        const daemonBytes = podman?.memory ?? Number(execute(["info", "--format", "{{.MemTotal}}"], { capture: true }).trim());
        const plan = capacityPlan(model, selected, daemonBytes, { action: options.action, config });
        log(`[compose] Memory budget: ${Math.ceil(plan.plannedBytes / 1_048_576)} MiB / ${Math.floor(plan.daemonBytes / 1_048_576)} MiB (including reserve and one-shot work).`);
      }
      log(`[compose] Services: MySQL=${selected.mysql}, OCR=${selected.ocr}.`);
      if (options.action === "check") { log("[compose] " + (podman ? "Podman" : "Docker") + ", Compose and configuration checks passed."); return; }
      native?.preflight();
      if (options.action === "sync-heroes") {
        prepare(storage);
        compose(["run", "--rm", "--no-deps", "storage-init"]);
        compose(["run", "--rm", "--no-deps", "cron", "sync-heroes"]);
        return;
      }
      const verifyMedia = () => compose(["run", "--rm", "--no-deps", "-T", "--entrypoint", "node", "cron", "docker/verify-media.mjs"]);
      if (options.action === "verify-media") {
        verifyMedia();
        return;
      }
      let importing, dump;
      if (options.action === "import-local") {
        if (storage.mode !== "volume") throw new Error("import-local requires Docker volumes, not OSS");
        if (!/^(unix|npipe):\/\//.test(endpoint())) throw new Error("Local import requires a local Docker Engine or Desktop");
        if (options.database) {
          if (selected.mysql !== "container") throw new Error("SQL import requires MYSQL_MODE=container");
          const states = parseContainerStates(compose(["ps", "--all", "--format", "json"], { capture: true }));
          if (!states.some(row => row.Service === "mysql" && row.State === "running")) throw new Error("Start the new container MySQL first");
          if (states.some(row => ["web", "cron", "migrate"].includes(row.Service) && !["created", "exited"].includes(row.State))) {
            throw new Error("SQL import requires all writers to be stopped and a new empty target");
          }
          dump = inspectDump(root, options.database);
          requireEmptyTarget(compose, model.services.web.environment);
          log("[compose] SQL preview " + dump.bytes + " bytes, SHA-256 " + dump.sha256 + ". Target is empty.");
        }
        importing = importCommand(options, root);
        compose([...importing, "--dry-run"]);
        if (options.cleanupMode !== "--apply") return;
      }
      const reuse = archiveReuseMode(config, storage);
      const deploying = options.action === "up" || options.action === "update";
      const preparing = options.action === "prepare";
      if (preparing && selected.mysql !== "container") throw new Error("prepare requires MYSQL_MODE=container");
      if (deploying || preparing) {
        compose(["build", "web", "cron", "migrate", "storage-init", ...(withOcr ? ["ocr"] : [])]);
        prepare(storage);
        // Datastore upgrades are a separate maintenance operation after backup.
        compose(["up", "-d", "--no-recreate", "--wait", "--wait-timeout", "180", ...(selected.mysql === "container" ? ["mysql"] : []), "redis"]);
        compose(["run", "--rm", "--no-deps", "storage-init"]);
      }
      const containers = parseContainerStates(compose(["ps", "--all", "--format", "json"], { capture: true }));
      if (deploying || preparing) for (const name of ["redis", ...(selected.mysql === "container" ? ["mysql"] : [])]) {
        const container = containers.find(row => row.Service === name && row.State === "running");
        if (!container?.ID) throw new Error(`Cannot verify the running ${name} container limits; writers were not stopped.`);
        const actual = podman ? podman.limits(container.ID) : JSON.parse(execute(["inspect", container.ID, "--format", "{{json .HostConfig}}"], { capture: true }));
        assertLiveLimits(name, model.services[name], actual);
      }
      if (selected.mysql === "container" && !containers.some(({ Service, State }) => Service === "mysql" && State === "running")) {
        throw new Error("MySQL is not running; start the stack before requesting a backup.");
      }
      // Probe the selected application connection before downtime. Backup,
      // migration and cleanup must target the same database, even if the MySQL
      // container still has older initialization environment variables.
      compose(["run", "--rm", "--no-deps", "-T", "mysql-client",
        'exec mysql --protocol=TCP --connect-timeout=5 -h "$MYSQL_HOST" -P "$MYSQL_PORT" -u "$MYSQL_USER" "$MYSQL_DATABASE" -Nse "SELECT 1"']);
      if (preparing) {
        requireEmptyTarget(compose, model.services.web.environment);
        log("[compose] Empty MySQL, Redis and storage ready. Preview import-local before up --verify-media.");
        return;
      }
      if (deploying && selected.ocr === "external") {
        compose(["run", "--rm", "--no-deps", "-T", "--entrypoint", "node", "web", "docker/probe-ocr.mjs"]);
      }
      const cleaning = options.action === "clean-test-data";
      if (cleaning) {
        try { compose(["run", "--rm", "--no-deps", "-T", "--entrypoint", "node", "web", "scripts/compose/compose-clean-test-data.mjs", "--check"]); }
        catch { throw new Error("Cleanup image preflight failed; deploy the current application image with its cleanup helper and verify its configuration first. Writers were not stopped."); }
        if (options.cleanupMode !== "--apply") {
          compose(["run", "--rm", "--no-deps", "-T", "--entrypoint", "node", "web", "scripts/compose/compose-clean-test-data.mjs", "--dry-run"]);
          log("[compose] Test-data preview completed; no writers were stopped and no records were deleted.");
          return;
        }
        if (!/^(unix|npipe):\/\//.test(endpoint())) throw new Error("Test-data cleanup requires a local Docker Engine/Desktop so the backup bind path refers to this host.");
      }
      const writerServices = ["web", "cron"].filter((service) => containers.some(({ Service }) => Service === service));
      const writers = writerServices.filter((service) => containers.some(({ Service, State }) => Service === service && ["running", "restarting"].includes(State)));
      if (dump && writers.length) throw new Error("A writer started during SQL preflight");
      let stopped = false;
      let migrationStarted = false;
      let importContainer;
      let cleanupStarted = false;
      let cleanupState;
      let backupDir;
      try {
        checkMount(storage);
        if (writerServices.length) {
          stopped = true;
          // Stop existing services even in a restart transition; they must not
          // restart during backup/migration. Preserve graceful task draining.
          compose(["stop", ...writerServices]);
        }
        checkMount(storage);
        backupDir = resolve(storage.backupPath, `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`);
        mkdirSync(backupDir, { recursive: true, mode: 0o700 });
        const previous = reuse === "off" ? undefined : previousExport(storage.backupPath, model.name, backupDir);
        const archives = {}, checksums = {};
        const save = (name, args) => {
          checkMount(storage);
          const partial = resolve(backupDir, `${name}.partial`);
          compose(args, { outputFile: partial });
          if (statSync(partial).size === 0) throw new Error(`Backup ${name} is empty; migration was not started.`);
          if (name === "database.sql" || reuse === "off") renameSync(partial, resolve(backupDir, name));
          else {
            const result = publishArchive(backupDir, name, reuse, previous);
            archives[name] = result;
            log(`[compose] ${name}: ${result.method}, ${result.bytes} bytes`);
          }
          const file = resolve(backupDir, name);
          checksums[name] = { bytes: statSync(file).size, sha256: archives[name]?.sha256 ?? fileDigest(file) };
        };
        // Keep routine-export privileges inside the database container. The
        // selected database is a separate shell argument, never its old env value.
        save("database.sql", selected.mysql === "container" && !cleaning
          ? ["exec", "-T", "mysql", "sh", "-ec", 'export MYSQL_PWD="$MYSQL_ROOT_PASSWORD"; exec mysqldump -uroot --single-transaction --quick --skip-lock-tables --set-gtid-purged=OFF --no-tablespaces --routines --triggers --events --databases "$1"',
            "wzywt-dump", model.services.web.environment.MYSQL_DATABASE]
          : ["run", "--rm", "--no-deps", "-T", "mysql-client", 'exec mysqldump --protocol=TCP --connect-timeout=5 -h "$MYSQL_HOST" -P "$MYSQL_PORT" -u "$MYSQL_USER" --single-transaction --quick --skip-lock-tables --set-gtid-purged=OFF --no-tablespaces --routines --triggers --events --databases "$MYSQL_DATABASE"']);
        save("media.tar.gz", ["run", "--rm", "--no-deps", "-T", "--entrypoint", "tar", "web", "-C", "/app/data/media", "-czf", "-", "."]);
        save("hero-assets.tar.gz", ["run", "--rm", "--no-deps", "-T", "--entrypoint", "tar", "web", "-C", "/app/public/heroes", "-czf", "-", "images", "skins"]);
        checkMount(storage);
        writeFileSync(resolve(backupDir, "manifest.json"), JSON.stringify({
          complete: true, engine, checksums, createdAt: new Date().toISOString(), project: model.name,
          files: ["database.sql", "media.tar.gz", "hero-assets.tar.gz"],
          storageMode: storage.mode,
          ...(reuse !== "off" && { archives }),
          mysqlMode: selected.mysql,
          remoteUploadVerified: false,
          note: "SQL, uploads/avatars and crawler hero/skin files. Complete means written to the filesystem; rclone remote upload is not verified. Keep the matching .env separately.",
        }, null, 2), { flag: "wx", mode: 0o600 });
        log(`[compose] Backup completed: ${backupDir}`);
        if (storage.mode === "rclone") log("[compose] Backup is written to the mounted filesystem; verify rclone upload completion separately.");
        if (importing) {
          if (dump) {
            requireEmptyTarget(compose, model.services.web.environment);
            importContainer = model.name + "-sql-import-" + randomUUID().slice(0, 8);
            restoreDump(compose, dump, importContainer);
            try { removeJob(importContainer); }
            catch { log("[compose] Completed SQL import container retained: " + importContainer); }
            importContainer = undefined;
            log("[compose] SQL restored. Do not reapply --database to this target.");
          }
          importContainer = model.name + "-import-" + randomUUID().slice(0, 8);
          compose(["run", "--name", importContainer, ...importing.slice(2), "--apply"]);
          // A running application must not come back with broken database
          // references. First-time imports verify after schema migration.
          if (writers.length) verifyMedia();
          const completed = importContainer;
          importContainer = undefined;
          try { removeJob(completed); }
          catch { log("[compose] Completed import container retained: " + completed); }
          log(writers.length ? "[compose] Imported files and database references verified. Source retained."
            : "[compose] Imported files verified. Source retained. Run up --verify-media before opening traffic.");
        }
        if (cleaning) {
          writeFileSync(resolve(backupDir, "cleanup-meta.json"), JSON.stringify({
            version: 1, target: cleanupTarget(model.services.web.environment), sqlSha256: fileDigest(resolve(backupDir, "database.sql")),
          }, null, 2), { flag: "wx", mode: 0o600 });
          cleanupState = {
            version: 1, status: "running", maintenanceContainer: model.name + "-test-cleanup-" + randomUUID().slice(0, 8),
            resumeContainerIds: containers.filter(row => writers.includes(row.Service) && ["running", "restarting"].includes(row.State)).map(row => row.ID),
            resumeServices: writers, backupDir, startedAt: new Date().toISOString(),
          };
          writeFileSync(resolve(backupDir, "cleanup-state.json"), JSON.stringify(cleanupState, null, 2), { flag: "wx", mode: 0o600 });
          log("[compose] Maintenance container: " + cleanupState.maintenanceContainer + "; state: " + resolve(backupDir, "cleanup-state.json"));
          cleanupStarted = true;
          // Short-lived maintenance task needs to read a host-owned 0700 backup
          // and node-owned media. The long-running Web/Cron users stay unchanged.
          compose(["run", "--no-deps", "-T", "--name", cleanupState.maintenanceContainer, "--user", "0:0", "--cap-add", "DAC_OVERRIDE", "--cap-add", "CHOWN",
            "--volume", backupDir + ":/cleanup-backup", "--entrypoint", "node",
            "web", "scripts/compose/compose-clean-test-data.mjs", "--apply"]);
          cleanupStarted = false;
          cleanupState.status = "completed";
          writeFileSync(resolve(backupDir, "cleanup-state.json"), JSON.stringify(cleanupState, null, 2), { mode: 0o600 });
          try { removeJob(cleanupState.maintenanceContainer); }
          catch { log("[compose] Cleanup succeeded; stopped maintenance container may be removed later: " + cleanupState.maintenanceContainer); }
          log("[compose] Test-data cleanup completed; SQL/media backup and detailed cleanup records: " + backupDir);
        }
        if (deploying) {
          migrationStarted = true;
          compose(["run", "--rm", "--no-deps", "migrate"]);
          if (options.verifyMedia || podman) verifyMedia();
          compose(["up", "-d", "--no-deps", "--wait", "--wait-timeout", withOcr ? "600" : "180", "web", "cron", ...(withOcr ? ["ocr"] : [])]);
          const webEnvironment = model.services.web.environment;
          await verifyEntry(webEnvironment.PUBLIC_ORIGIN, webEnvironment.APP_RELEASE_ID || "local");
          stopped = false;
          log("[compose] Deployment completed; health and desktop/mobile entry checks passed.");
        }
      } catch (error) {
        if (importContainer) {
          throw new Error(error.message + "\nImport interrupted. Writers remain stopped. Check " + engine + " inspect " + importContainer
            + " before retrying. Source retained. Check SQL state before any retry. Backup: " + backupDir);
        }
        if (cleanupStarted) {
          cleanupState.status = "failed-or-disconnected";
          try { writeFileSync(resolve(backupDir, "cleanup-state.json"), JSON.stringify(cleanupState, null, 2), { mode: 0o600 }); } catch { /* Preserve original error and printed identity. */ }
          throw new Error(error.message + "\nCleanup failed after starting; writers remain stopped. Inspect: " + engine + " inspect " + cleanupState.maintenanceContainer
            + "; logs: " + engine + " logs " + cleanupState.maintenanceContainer + ". Resume only after confirming it is no longer running. Original container IDs and backup: " + resolve(backupDir, "cleanup-state.json"));
        }
        if (migrationStarted) {
          // A failed migration can be partial. Keep all writers quiet for recovery.
          try { compose(["stop", "web", "cron"]); } catch { /* Preserve the original deployment error. */ }
          throw new Error(`${error.message}\nDeployment stopped after migration began. Inspect logs and Prisma migration state before recovery. Backup: ${backupDir}`);
        }
        throw error;
      } finally {
        // Compose 2.20 supports wait on up, but older start has no wait flags.
        // Never recreate old containers against the newly built image on recovery.
        if (stopped && !migrationStarted && !importContainer && !cleanupStarted && writers.length) compose(["up", "-d", "--no-deps", "--no-recreate", "--no-build", "--pull", "never", "--wait", "--wait-timeout", "180", ...writers]);
      }
    } finally {
      if (locked) rmdirSync(lockDir);
    }
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (Number(process.versions.node.split(".")[0]) < 24) throw new Error("Node.js >=24 is required.");
    await createManager()(parseArguments(process.argv.slice(2)));
  } catch (error) {
    console.error(`[compose] ${error.message}`);
    process.exitCode = 1;
  }
}
