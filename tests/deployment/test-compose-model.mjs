import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { composeRuntime, serializeRuntime, parseComposeModel } from "../../scripts/compose/compose-runtime.mjs";
import { resolveServices } from "../../scripts/compose/compose-services.mjs";
import { resolveStorage, validateStorageModel } from "../../scripts/compose/compose-storage.mjs";
import { capacityPlan } from "../../scripts/compose/compose-capacity.mjs";
import { validateModel } from "../../scripts/compose.mjs";
import { loadDockerConfig, migrateDockerConfig, createComposeEnvironment, emptyComposeEnvFile, composeConfigReadEnvironment, parseComposeEnvironment, withComposeInput } from "../../scripts/compose/compose-config.mjs";
import { runtimeEnvironment } from "../../docker/runtime-env.mjs";

// Real Compose parsing, without starting containers or requiring a Docker daemon.
// COMPOSE_TEST_BIN optionally names a standalone Compose executable.
const root = resolve(import.meta.dirname, "../..");
const tool = process.env.COMPOSE_TEST_BIN || "docker";
const prefix = process.env.COMPOSE_TEST_BIN ? [] : ["compose"];
const temporary = mkdtempSync(join(tmpdir(), "wzywt compose model "));
const base = Object.fromEntries(Object.entries(loadDockerConfig(resolve(root, ".env.example")))
  .map(([key, value]) => [key, value.replaceAll(/__GENERATE_[A-Z_]+__/g, "fixture-" + "a".repeat(48))]));
const secret = 'pass$word:${HOME} $$pair # "quotes" \\end';
const run = (args, options = {}) => withComposeInput([...prefix, ...args], options, (command, execution) => spawnSync(tool, command, {
  cwd: root, encoding: "utf8", windowsHide: true, ...execution,
}));
const writeConfig = (file, values) => writeFileSync(file, Object.entries(values).map(([key, value]) => {
  // Compose expands profile references, but credential values must remain literal.
  assert.ok(!value.includes("'"), "fixture values use single quotes without embedded apostrophes");
  return key + "=" + (key === "COMPOSE_PROFILES" ? value : "'" + value + "'");
}).join("\n") + "\n", { mode: 0o600 });
const configArgs = ["config", "--format", "json"];
let cases = 0;
function checkModel(model, config, project, label) {
  const { MYSQL_MODE: mysql, OCR_MODE: ocr } = config;
  const selected = resolveServices(config);
  const storage = resolveStorage(config, project);
  const effective = structuredClone(model);
  for (const role of ["web", "cron", "migrate"]) {
    const raw = model.services[role].environment;
    assert.equal(raw.MYSQL_PASSWORD, secret, `${label}: literal credential for ${role}`);
    assert.equal(raw.DATABASE_URL, undefined, `${label}: native database URL must not enter ${role}`);
    effective.services[role].environment = runtimeEnvironment(raw);
    const url = new URL(effective.services[role].environment.DATABASE_URL);
    assert.equal(decodeURIComponent(url.password), secret);
    assert.equal(url.hostname, mysql === "external" ? "host-machine" : "mysql");
    assert.equal(url.port, mysql === "external" ? "3308" : "3306");
  }
  if (mysql === "container") {
    assert.equal(model.services.mysql?.environment.MYSQL_PASSWORD, secret, `${label}: MySQL server and client credentials must match`);
    const entrypoint = model.services.mysql.entrypoint;
    assert.deepEqual([entrypoint[0], entrypoint[1], entrypoint[3]], ["/bin/bash", "-euc", "--"]);
    assert.match(entrypoint[2], /require_secret MYSQL_ROOT_PASSWORD "\$\{MYSQL_ROOT_PASSWORD:-\}"/);
    assert.match(entrypoint[2], /require_secret MYSQL_PASSWORD "\$\{MYSQL_PASSWORD:-\}"/);
    assert.match(entrypoint[2], /exec docker-entrypoint\.sh "\$@"/);
  }
  validateModel(effective, ocr === "container", mysql);
  validateStorageModel(model, storage);
  assert.equal(model.services["mysql-client"].environment.MYSQL_PWD, secret);
  assert.equal(model.services.web.environment.PUBLIC_ORIGIN, config.PUBLIC_ORIGIN);
  for (const key of ["DEPLOY_ENVIRONMENT", "PUBLIC_ORIGIN", "SESSION_COOKIE_SECURE", "TRUSTED_PROXY_CIDRS"]) {
    assert.equal(model.services.migrate.environment[key], config[key], `${label}: migrate validates the configured ${key}`);
  }
  assert.equal(model.services.migrate.environment.SESSION_SECRET, undefined);
  assert.equal(model.services.web.environment.RESOURCE_EXTERNAL_RPS, "12");
  for (const role of ["web", "cron"]) {
    for (const key of ["MEDIA_USER_STORED_QUOTA_BYTES", "MEDIA_USER_DAILY_QUOTA_BYTES", "MEDIA_GLOBAL_STORED_QUOTA_BYTES", "MEDIA_MIN_FREE_BYTES"]) {
      assert.equal(model.services[role].environment[key], config[key], `${label}: ${role} must receive ${key} including zero`);
    }
  }
  const expected = composeRuntime(config, { selected, storage });
  for (const key of ["MATCH_OCR_ENDPOINT", "MATCH_OCR_INTERNAL_HOST", "REDIS_URL", "MEDIA_STORAGE_DIR", "AVATAR_DIR"]) {
    assert.equal(effective.services.web.environment[key], expected.services.web.environment[key], `${label}: ${key}`);
  }
  for (const role of ["web", "cron", "migrate", "mysql-client", "storage-init"]) {
    assert.equal(model.services[role].environment?.MYSQL_ROOT_PASSWORD, undefined);
  }
  assert.equal(!!model.services.mysql, mysql === "container");
  assert.equal(!!model.services.ocr, ocr === "container");
  assert.equal(Number(model.services.web.mem_limit), 1024 ** 3);
  assert.equal(Number(model.services.cron.mem_limit), 768 * 1024 ** 2);
  assert.equal(Number(model.services.web.cpus), 2);
  assert.equal(model.services.web.pids_limit, 256);
  assert.equal(resolve(project, model.services.web.build.context), project);
  const plan = capacityPlan(model, selected, 8 * 1024 ** 3, { config });
  const expectedMiB = 5120 - (mysql === "external" ? 1024 : 0) + (ocr === "container" ? 2048 : ocr === "external" ? 512 : 0);
  assert.equal(plan.plannedBytes / 1024 ** 2, expectedMiB);
  console.log(`PASS: ${label}, MySQL=${mysql}, OCR=${ocr}, storage=${storage.mode}, budget=${expectedMiB} MiB; credentials, mounts and role boundaries verified.`);
}
try {
  const version = run(["version", "--short"]);
  assert.ifError(version.error); assert.equal(version.status, 0, version.stderr);
  console.log(`Compose model verification: ${version.stdout.trim()}`);
  const axis = run(["--project-directory", root, "--env-file", emptyComposeEnvFile, "-f", "compose.yaml", "-f", "docker/compose.yunaxis.yaml", ...configArgs], {
    env: createComposeEnvironment({ WZYWT_YUNAXIS_PROJECT: "wzywt", WZYWT_YUNAXIS_SDK_DIR: "/opt/sdk",
      WZYWT_YUNAXIS_RUN_DIR: "/run/wzywt-axis", WZYWT_YUNAXIS_TOKEN_FILE: "/etc/axis/reader.token" })
  });
  assert.equal(axis.status, 0, axis.stderr);
  const services = parseComposeModel(axis.stdout).services;
  for (const name of ["web", "cron"]) {
    assert.equal(services[name].environment.WZYWT_YUNAXIS_PROJECT, "wzywt");
    assert.equal(services[name].volumes.filter(v => v.type === "bind" && v.read_only).length, 3);
  }
  assert.ok(!services.migrate.environment.WZYWT_YUNAXIS_TOKEN_FILE);
  for (const mysql of ["container", "external"]) for (const ocr of ["off", "container", "external"]) for (const mode of ["volume", "rclone"]) {
    const settings = { ...base, MYSQL_MODE: mysql, OCR_MODE: ocr, MYSQL_HOST: mysql === "external" ? "host-machine" : "mysql",
      MYSQL_PORT: mysql === "external" ? "3308" : "3306",
      MATCH_OCR_ENDPOINT: ocr === "external" ? "http://host-machine:8011/recognize" : "",
      STORAGE_MODE: mode, OSS_MOUNT_PATH: mode === "rclone" ? "/mnt/fixture-oss" : "",
      OSS_DATA_PATH: mode === "rclone" ? "/mnt/fixture-oss/wzywt" : "",
      COMPOSE_FILE: mode === "rclone" ? ["compose.yaml", "compose.oss.yaml"].join(process.platform === "win32" ? ";" : ":") : "compose.yaml",
      COMPOSE_PROFILES: "mysql-${MYSQL_MODE:-container},ocr-${OCR_MODE:-off}",
      DATABASE_URL: "mysql://native:wrong-password@127.0.0.1:4407/native_database",
      MYSQL_PASSWORD: secret, RESOURCE_EXTERNAL_RPS: "12", PUBLIC_ORIGIN: "http://192.168.1.10:8001",
      MEDIA_USER_STORED_QUOTA_BYTES: "314572800", MEDIA_USER_DAILY_QUOTA_BYTES: "0",
      MEDIA_GLOBAL_STORED_QUOTA_BYTES: "2147483648", MEDIA_MIN_FREE_BYTES: "0" };
    const project = join(temporary, `deployment ${++cases}`);
    mkdirSync(project);
    for (const file of ["compose.yaml", "compose.oss.yaml"]) copyFileSync(join(root, file), join(project, file));
    writeConfig(join(project, ".env"), settings);
    const config = loadDockerConfig(join(project, ".env"));
    const selected = resolveServices(config);
    const storage = resolveStorage(config, root);
    const runtime = composeRuntime(config, { selected, storage });
    const args = ["--project-directory", root, "--env-file", emptyComposeEnvFile, "-f", "compose.yaml"];
    if (mode === "rclone") args.push("-f", "compose.oss.yaml");
    // Exercise the same production transport as the optional manager on this OS.
    args.push("-f", "-", "--profile", "tools");
    if (mysql === "container") args.push("--profile", "mysql-container");
    if (ocr === "container") args.push("--profile", "ocr-container");
    args.push(...configArgs);
    const environment = { ...createComposeEnvironment(config, process.env), ...selected.environment, ...storage.environment,
      COMPOSE_CONVERT_WINDOWS_PATHS: "0", COMPOSE_PROFILES: "" };
    const managed = run(args, { input: serializeRuntime(runtime), env: environment });
    assert.ifError(managed.error);
    assert.equal(managed.status, 0, managed.stderr);
    checkModel(parseComposeModel(managed.stdout), config, root, "managed production transport");

    // No -f, --env-file, injected configuration values or stdin override: this is
    // the same .env discovery and model used by plain docker compose up -d.
    const nativeEnvironment = createComposeEnvironment({}, process.env);
    delete nativeEnvironment.COMPOSE_DISABLE_ENV_FILE;
    delete nativeEnvironment.WZYWT_COMPOSE_MANAGED;
    nativeEnvironment.COMPOSE_CONVERT_WINDOWS_PATHS = "0";
    const native = run(configArgs, { cwd: project, env: nativeEnvironment });
    assert.ifError(native.error);
    assert.equal(native.status, 0, native.stderr);
    const nativeModel = parseComposeModel(native.stdout);
    assert.equal(nativeModel.services["mysql-client"], undefined, "maintenance client is not started by ordinary up");
    const toolsModel = run(["--profile", "tools", ...configArgs], { cwd: project, env: nativeEnvironment });
    assert.ifError(toolsModel.error);
    assert.equal(toolsModel.status, 0, toolsModel.stderr);
    // Capacity planning also budgets an on-demand backup client. Read that role
    // from its own native profile without enabling it in the ordinary stack.
    nativeModel.services["mysql-client"] = parseComposeModel(toolsModel.stdout).services["mysql-client"];
    checkModel(nativeModel, config, project, "native .env discovery");
  }
  const interpolationProject = join(temporary, "interpolated deployment");
  mkdirSync(interpolationProject);
  copyFileSync(join(root, "compose.yaml"), join(interpolationProject, "compose.yaml"));
  const interpolatedFile = join(interpolationProject, ".env");
  const interpolatedSettings = { ...base, MYSQL_MODE: "container", MYSQL_HOST: "mysql", MYSQL_PORT: "3306", OCR_MODE: "off" };
  writeConfig(interpolatedFile, interpolatedSettings);
  let interpolatedText = readFileSync(interpolatedFile, "utf8");
  interpolatedText = "PASSWORD_BASE='selected-private-value'\nSITE_HOST=192.168.1.10\n" + interpolatedText
    .replace(/^MYSQL_PASSWORD=.*$/m, 'MYSQL_PASSWORD="${PASSWORD_BASE}-\\$literal"')
    .replace(/^PUBLIC_ORIGIN=.*$/m, 'PUBLIC_ORIGIN="http://${SITE_HOST}:8001"')
    .replace(/^WEB_CPU_LIMIT=.*$/m, 'WEB_CPU_LIMIT=${MISSING_CPU:-1.5}')
    .replace(/^MATCH_OCR_ENDPOINT=.*$/m, 'MATCH_OCR_ENDPOINT=${MISSING_ENDPOINT-}');
  writeFileSync(interpolatedFile, interpolatedText, { mode: 0o600 });
  const declared = loadDockerConfig(interpolatedFile);
  const parsed = run(["--project-directory", interpolationProject, "--env-file", interpolatedFile,
    "-f", join(interpolationProject, "compose.yaml"), "config", "--environment"], {
    cwd: interpolationProject,
    env: composeConfigReadEnvironment(declared, { ...process.env, PASSWORD_BASE: "stale-secret", MYSQL_PASSWORD: "stale-password", SITE_HOST: "stale-host" }),
  });
  assert.ifError(parsed.error); assert.equal(parsed.status, 0, "Compose must resolve the selected environment");
  const interpreted = parseComposeEnvironment(parsed.stdout, declared);
  assert.equal(interpreted.MYSQL_PASSWORD, "selected-private-value-$literal");
  assert.equal(interpreted.PUBLIC_ORIGIN, "http://192.168.1.10:8001");
  assert.equal(interpreted.WEB_CPU_LIMIT, "1.5");
  assert.equal(interpreted.MATCH_OCR_ENDPOINT, "");
  const plainEnvironment = createComposeEnvironment({}, process.env);
  delete plainEnvironment.COMPOSE_DISABLE_ENV_FILE;
  delete plainEnvironment.WZYWT_COMPOSE_MANAGED;
  const plain = run(configArgs, { cwd: interpolationProject, env: plainEnvironment });
  const selectedServices = resolveServices(interpreted);
  const selectedStorage = resolveStorage(interpreted, interpolationProject);
  const adapted = run(["--project-directory", interpolationProject, "--env-file", emptyComposeEnvFile,
    "-f", join(interpolationProject, "compose.yaml"), "-f", "-", "--profile", "mysql-container", ...configArgs], {
    cwd: interpolationProject, env: createComposeEnvironment(interpreted, process.env),
    input: serializeRuntime(composeRuntime(interpreted, { selected: selectedServices, storage: selectedStorage })),
  });
  for (const execution of [plain, adapted]) {
    assert.ifError(execution.error); assert.equal(execution.status, 0, "interpolated model must be accepted");
    const model = parseComposeModel(execution.stdout);
    for (const role of ["web", "cron", "migrate"]) assert.equal(model.services[role].environment.MYSQL_PASSWORD, interpreted.MYSQL_PASSWORD);
    assert.equal(model.services.web.environment.PUBLIC_ORIGIN, interpreted.PUBLIC_ORIGIN);
    assert.equal(Number(model.services.web.cpus), 1.5);
  }
  console.log("PASS: native startup and managed production transport agree on expanded references, defaults, empty values and escaped dollars.");
  const migrationProject = join(temporary, "migrated deployment");
  mkdirSync(migrationProject);
  copyFileSync(join(root, "compose.yaml"), join(migrationProject, "compose.yaml"));
  const legacyFile = join(migrationProject, ".env.docker");
  const migrationSecret = "O'Reilly$secret" + String.raw`\end` + secret;
  const legacy = { ...base, MYSQL_MODE: "external", MYSQL_HOST: "host-machine", MYSQL_PORT: "3308", MYSQL_PASSWORD: migrationSecret };
  delete legacy.COMPOSE_FILE;
  delete legacy.COMPOSE_PROFILES;
  const legacyText = Object.entries(legacy).map(([key, value]) => key + "=" + JSON.stringify(value)).join("\n") + "\n";
  writeFileSync(legacyFile, legacyText, { mode: 0o600 });
  migrateDockerConfig(legacyFile, join(migrationProject, ".env"));
  assert.equal(readFileSync(legacyFile, "utf8"), legacyText);
  assert.equal(loadDockerConfig(join(migrationProject, ".env")).MYSQL_PASSWORD, migrationSecret);
  const migrationEnvironment = createComposeEnvironment({}, process.env);
  delete migrationEnvironment.COMPOSE_DISABLE_ENV_FILE;
  delete migrationEnvironment.WZYWT_COMPOSE_MANAGED;
  const migrated = run(configArgs, { cwd: migrationProject, env: migrationEnvironment });
  assert.ifError(migrated.error);
  assert.equal(migrated.status, 0, migrated.stderr);
  assert.equal(parseComposeModel(migrated.stdout).services.web.environment.MYSQL_PASSWORD, migrationSecret,
    "migration must preserve formerly literal dollar expressions when direct Compose reads the new .env");
  console.log("PASS: migrated legacy dollar expressions remain literal in native Compose.");
  console.log(`PASS: ${cases * 3 + 3} Compose models (${cases} native stacks, ${cases} native tools, ${cases} managed stacks, two interpolated stacks and one migrated stack). No containers started.`);
} finally { rmSync(temporary, { recursive: true, force: true }); }
