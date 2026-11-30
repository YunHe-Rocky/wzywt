import assert from "node:assert/strict";
import { test } from "node:test";
import { composeConfigReadEnvironment, parseComposeEnvironment, withComposeInput } from "../../scripts/compose/compose-config.mjs";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { composeRuntime, serializeRuntime, parseComposeModel } from "../../scripts/compose/compose-runtime.mjs";
import { resolveServices } from "../../scripts/compose/compose-services.mjs";
import { applicationEnvironment, runtimeEnvironment } from "../../docker/runtime-env.mjs";
import { readResourceSettings } from "../../src/core/resource-settings.ts";
import { capacityPlan } from "../../scripts/compose/compose-capacity.mjs";
import { runtimeCommand } from "../../scripts/runtime/runtime-command.mjs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { validateContainerIngress } from "../../docker/validate-runtime.mjs";

const content = { MYSQL_USER: "site", MYSQL_DATABASE: "site", MYSQL_PASSWORD: "fixture-password-long-enough",
  MYSQL_ROOT_PASSWORD: "fixture-admin-password-long-enough", SESSION_SECRET: "fixture-session-secret-more-than-32-characters" };
const build = (extra = {}) => {
  const config = { ...content, ...extra };
  return composeRuntime(config, { selected: resolveServices(config), storage: { mode: "volume" } });
};

test("native Compose declares runtime settings while the adapter preserves shared defaults", () => {
  const yaml = readFileSync(new URL("../../compose.yaml", import.meta.url), "utf8");
  assert.match(yaml, /MYSQL_PASSWORD/);
  assert.match(yaml, /mem_limit:/);
  assert.doesNotMatch(yaml, /WZYWT_COMPOSE_MANAGED/);
  const model = build();
  assert.equal(model.services.web.environment.PUBLIC_ORIGIN, "http://localhost:8001");
  assert.equal(model.services.web.environment.RESOURCE_EXTERNAL_CONCURRENCY, undefined);
  assert.equal(readResourceSettings(model.services.web.environment).RESOURCE_EXTERNAL_CONCURRENCY, 32);
  assert.equal(model.services.web.mem_limit, "1g");
  assert.equal(model.services.web.environment.REDIS_URL, "redis://redis:6379/0");
  const resolved = runtimeEnvironment(model.services.web.environment);
  assert.equal(resolved.APP_RUNTIME, "docker"); assert.ok(resolved.DATABASE_URL.includes("@mysql:3306/site"));
});

test("selected configuration follows one path into runtime and capacity planning", () => {
  const model = build({ WEB_MEMORY_LIMIT: "768m", RESOURCE_EXTERNAL_RPS: "12", SPLIT_WORKER_HEAP_MB: "96" });
  assert.equal(model.services.web.mem_limit, "768m");
  for (const role of ["web", "cron"]) {
    assert.equal(model.services[role].environment.RESOURCE_EXTERNAL_RPS, "12");
    assert.equal(model.services[role].environment.SPLIT_WORKER_HEAP_MB, "96");
  }
  const planned = capacityPlan(model, { mysql: "container", ocr: "off" }, 8 * 1024 ** 3);
  assert.equal(planned.plannedBytes / 1024 ** 2, 4864);
  assert.throws(() => build({ RESOURCE_SUBSCRIPTION_CONCURRENCY: "0" }), /RESOURCE_SUBSCRIPTION_CONCURRENCY/);
});

test("each service receives only its credentials; root password never enters application or tool roles", () => {
  const model = build({ MATCH_OCR_TOKEN: "fixture-ocr-token" });
  for (const [name, service] of Object.entries(model.services)) {
    if (name !== "mysql") assert.equal(service.environment?.MYSQL_ROOT_PASSWORD, undefined, name);
  }
  assert.equal(model.services["storage-init"].environment.MYSQL_PASSWORD, undefined);
  assert.equal(model.services["storage-init"].environment.SESSION_SECRET, undefined);
  assert.equal(model.services.migrate.environment.SESSION_SECRET, undefined);
  assert.equal(model.services["mysql-client"].environment.MYSQL_PWD, "fixture-password-long-enough");
  assert.equal(model.services.ocr.environment.OCR_TOKEN, "fixture-ocr-token");
  assert.equal(model.services.ocr.environment.MYSQL_PASSWORD, undefined);
  assert.equal(applicationEnvironment({ MYSQL_ROOT_PASSWORD: "never-forward", UNRELATED_SECRET: "never-forward" }).UNRELATED_SECRET, undefined);
});

test("external service derivation and storage mode are reused instead of copied into YAML", () => {
  const model = build({ MYSQL_MODE: "external", MYSQL_HOST: "10.0.0.4", MYSQL_PORT: "3307", OCR_MODE: "external", MATCH_OCR_ENDPOINT: "http://host-machine:8011/recognize" });
  assert.equal(model.services.web.environment.MYSQL_HOST, "10.0.0.4");
  assert.equal(model.services["mysql-client"].environment.MYSQL_HOST, "10.0.0.4");
  assert.equal(model.services.web.environment.MATCH_OCR_INTERNAL_HOST, "host-machine");
  assert.equal(model.services.web.environment.MATCH_OCR_ENDPOINT, "http://host-machine:8011/recognize");
  assert.ok(runtimeEnvironment(model.services.web.environment).DATABASE_URL.includes("@10.0.0.4:3307/site"));
  const bound = build({ PORT: "9001", REDIS_URL: "redis://localhost:6379", MEDIA_STORAGE_DIR: "/host/path" }).services.web.environment;
  assert.equal(bound.PORT, "8001");
  assert.equal(bound.REDIS_URL, "redis://redis:6379/0");
  assert.equal(bound.MEDIA_STORAGE_DIR, "/app/data/media");
});

test("direct migration checks the selected public entry before spawning Prisma", () => {
  const entrypoint = fileURLToPath(new URL("../../docker/entrypoint.mjs", import.meta.url));
  const directory = mkdtempSync(join(tmpdir(), "wzywt-migrate-ingress-"));
  try {
    for (const [settings, expectedError] of [
      [{ PUBLIC_ORIGIN: "http://192.168.1.20:8012", SESSION_COOKIE_SECURE: "1" }, /SESSION_COOKIE_SECURE/],
      [{ DEPLOY_ENVIRONMENT: "production", PUBLIC_ORIGIN: "https://site.example" }, /TRUSTED_PROXY_CIDRS/],
    ]) {
      const environment = build(settings).services.migrate.environment;
      const result = spawnSync(process.execPath, [entrypoint, "migrate"], {
        env: { ...environment, SystemRoot: process.env.SystemRoot }, cwd: directory, encoding: "utf8", windowsHide: true,
      });
      assert.ifError(result.error);
      assert.equal(result.status, 1, result.stdout);
      assert.match(result.stderr, /supervisor\.configuration_failed/);
      assert.match(result.stderr, expectedError);
      assert.doesNotMatch(result.stdout, /supervisor\.child_started/);
    }
    for (const settings of [
      { PUBLIC_ORIGIN: "http://localhost:8001" },
      { PUBLIC_ORIGIN: "http://192.168.1.20:8012", SESSION_COOKIE_SECURE: "0" },
      { DEPLOY_ENVIRONMENT: "production", PUBLIC_ORIGIN: "https://site.example", TRUSTED_PROXY_CIDRS: "10.10.0.1" },
    ]) {
      validateContainerIngress(runtimeEnvironment(build(settings).services.migrate.environment));
    }
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("in-memory override escapes Compose interpolation without putting secrets in command arguments", () => {
  const secret = 'pass$word:${HOME} # "quotes" \\end';
  const model = build({ MYSQL_PASSWORD: secret });
  const text = serializeRuntime(model);
  assert.equal(JSON.parse(text).services.web.environment.MYSQL_PASSWORD, 'pass$$word:$${HOME} # "quotes" \\end');
  assert.equal(parseComposeModel(text).services.web.environment.MYSQL_PASSWORD, secret);
  const doubled = serializeRuntime(build({ MYSQL_PASSWORD: "literal$$pair" }));
  assert.equal(parseComposeModel(doubled).services.web.environment.MYSQL_PASSWORD, "literal$$pair");
  assert.equal(model.services.web.environment.MYSQL_PASSWORD, secret);
});

test("PM2 and container runtime use the same direct Node commands", () => {
  const nativeRequire = createRequire(import.meta.url);
  const config = nativeRequire("../../ecosystem.config.js");
  const web = runtimeCommand("web", config.apps[0].env), cron = runtimeCommand("cron");
  assert.equal(config.apps[0].script, web.script); assert.deepEqual(config.apps[0].args, web.args);
  assert.equal(config.apps[1].script, cron.script);
  assert.ok(config.apps[1].node_args.slice(-2).every((value, index) => value === cron.nodeArgs[index]));
  assert.deepEqual(runtimeCommand("migrate").args, ["migrate", "deploy"]);
  assert.throws(() => runtimeCommand("toString"), /Expected/);
});


test("MySQL rejects unsafe initialization credentials before its official entrypoint and preserves valid secrets and arguments", () => {
  const yaml = createRequire(import.meta.url)("js-yaml");
  const entrypoint = yaml.load(readFileSync(new URL("../../compose.yaml", import.meta.url), "utf8")).services.mysql.entrypoint;
  assert.deepEqual([entrypoint[0], entrypoint[1], entrypoint[3]], ["/bin/bash", "-euc", "--"]);
  const script = entrypoint[2].replaceAll("$$", () => "$");
  assert.match(script, /exec docker-entrypoint\.sh "\$@"/);
  let bash = process.env.BASH_BIN || "bash";
  if (process.platform === "win32" && !process.env.BASH_BIN) {
    const found = spawnSync("where.exe", ["git"], { encoding: "utf8", windowsHide: true });
    assert.equal(found.status, 0, "Git Bash is required for the actual MySQL entrypoint regression");
    bash = found.stdout.split(/\r?\n/).filter(Boolean)
      .map(path => resolve(dirname(path), "../bin/bash.exe")).find(existsSync);
    assert.ok(bash, "Git Bash is required for the actual MySQL entrypoint regression");
  }
  const directory = mkdtempSync(join(tmpdir(), "wzywt mysql entrypoint "));
  try {
    // Replace the external executable through PATH, keeping the production guard
    // and exec statement intact. This helper never touches database storage.
    writeFileSync(join(directory, "docker-entrypoint.sh"), `#!/bin/sh\nprintf '%s\\0' invoked "$MYSQL_PASSWORD" "$MYSQL_ROOT_PASSWORD" "$@"\n`, { mode: 0o700 });
    const credentials = { MYSQL_PASSWORD: 'app$secret:${HOME} # "quoted" \\end', MYSQL_ROOT_PASSWORD: "root$secret with 'apostrophe' \\end" };
    const args = ["mysqld", "--innodb-buffer-pool-size=256M", "--fixture=two words"];
    const run = (environment) => spawnSync(bash, ["-euc", 'export PATH="$PWD:$PATH"\n' + script, "--", ...args], {
      cwd: directory, env: { ...process.env, ...credentials, ...environment }, encoding: "utf8", windowsHide: true,
    });
    for (const key of ["MYSQL_PASSWORD", "MYSQL_ROOT_PASSWORD"]) {
      for (const value of ["", "short", "__GENERATE_MYSQL_PASSWORD__", "prefix-CHANGE-ME-suffix", "prefix_Change_Me_suffix", "prefixChangeMeSuffix", "prefixEXAMPLEsuffix", "prefixPassword123suffix"]) {
        const child = run({ [key]: value });
        assert.ifError(child.error);
        assert.notEqual(child.status, 0, `${key} must fail before database initialization`);
        assert.equal(child.stdout, "", "official entrypoint must not be called for rejected credentials");
        assert.ok(child.stderr.includes(key));
        if (value) assert.ok(!child.stderr.includes(value), "credential values must not enter logs");
      }
    }
    const valid = run({});
    assert.ifError(valid.error);
    assert.equal(valid.status, 0, valid.stderr);
    assert.equal(valid.stderr, "");
    assert.deepEqual(valid.stdout.split("\0"), ["invoked", credentials.MYSQL_PASSWORD, credentials.MYSQL_ROOT_PASSWORD, ...args, ""]);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});


test("Windows runtime transport removes private temporary overrides after success and failure", () => {
  const temporaryRoot = mkdtempSync(join(tmpdir(), "wzywt-compose-transport-test-"));
  const args = ["compose", "-f", "compose.yaml", "-f", "-", "config", "--format", "json"];
  const content = '{"services":{"web":{"environment":{"SESSION_SECRET":"fixed-test-only"}}}}';
  try {
    for (const failing of [false, true]) {
      let created;
      const operation = () => withComposeInput(args, { input: content, capture: true }, (command, options) => {
        created = command[4];
        assert.ok(created.startsWith(temporaryRoot));
        assert.equal(readFileSync(created, "utf8"), content);
        assert.equal(options.input, undefined);
        assert.equal(options.capture, true);
        assert.equal(command.includes(content), false);
        if (failing) throw new Error("transport fixture failure");
        return "parsed";
      }, { platform: "win32", temporaryRoot });
      if (failing) assert.throws(operation, /transport fixture failure/);
      else assert.equal(operation(), "parsed");
      assert.equal(existsSync(created), false);
      assert.deepEqual(readdirSync(temporaryRoot), [], "no private override remains after the invocation");
    }
    withComposeInput(args, { input: content }, (command, options) => {
      assert.deepEqual(command, args);
      assert.equal(options.input, content);
    }, { platform: "linux", temporaryRoot });
    assert.deepEqual(readdirSync(temporaryRoot), []);
  } finally { rmSync(temporaryRoot, { recursive: true, force: true }); }
});

test("Compose-resolved settings retain only declared keys and do not trust stale host values", () => {
  const declared = { MYSQL_PASSWORD: "${PASSWORD_BASE}", PASSWORD_BASE: "selected", EMPTY: "" };
  const environment = composeConfigReadEnvironment(declared, {
    MYSQL_PASSWORD: "stale", PASSWORD_BASE: "stale", SESSION_SECRET: "stale", PATH: "tool-path", COMPOSE_ENV_FILES: "unrelated.env",
  });
  assert.equal(environment.MYSQL_PASSWORD, undefined);
  assert.equal(environment.PASSWORD_BASE, undefined);
  assert.equal(environment.SESSION_SECRET, undefined);
  assert.equal(environment.COMPOSE_ENV_FILES, undefined);
  assert.equal(environment.PATH, "tool-path");
  assert.deepEqual(parseComposeEnvironment("MYSQL_PASSWORD=selected$literal=value\nPASSWORD_BASE=selected\nEMPTY=\nUNRELATED_SECRET=not-forwarded\n", declared),
    { MYSQL_PASSWORD: "selected$literal=value", PASSWORD_BASE: "selected", EMPTY: "" });
  assert.throws(() => parseComposeEnvironment("PASSWORD_BASE=selected\n", declared), /did not resolve MYSQL_PASSWORD/);
  assert.throws(() => parseComposeEnvironment("MYSQL_PASSWORD=first\nMYSQL_PASSWORD=second\n", declared), /ambiguous or multiline/);
  assert.throws(() => parseComposeEnvironment("MYSQL_PASSWORD=first\nsecond line\n", declared), /ambiguous or multiline/);
});
