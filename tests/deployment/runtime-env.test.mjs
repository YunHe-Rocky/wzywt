import assert from "node:assert/strict";
import { test } from "node:test";
import { applicationEnvironment, databaseUrl, healthyHeartbeat, runtimeEnvironment } from "../../docker/runtime-env.mjs";
import { validateRuntimeCredentials } from "../../docker/validate-runtime.mjs";

test("database credentials preserve reserved characters without changing host/database", () => {
  const credentials = { MYSQL_USER: "user@name", MYSQL_PASSWORD: "p@ss:/#?% word", MYSQL_DATABASE: "db-name" };
  const parsed = new URL(databaseUrl(credentials));
  assert.equal(parsed.hostname, "mysql");
  assert.equal(decodeURIComponent(parsed.username), credentials.MYSQL_USER);
  assert.equal(decodeURIComponent(parsed.password), credentials.MYSQL_PASSWORD);
  assert.equal(parsed.pathname, "/db-name");
  assert.equal(parsed.searchParams.get("connect_timeout"), "5");
  assert.throws(() => databaseUrl({ ...credentials, MYSQL_HOST: "mysql/other" }));
  assert.throws(() => databaseUrl({ ...credentials, MYSQL_PORT: "65536" }));
  assert.throws(() => databaseUrl({ MYSQL_USER: "user" }));
});

test("invalid adaptive limits are rejected before a container starts", () => {
  const base = { DATABASE_URL: "mysql://fixture:fixture@localhost/db" };
  assert.throws(() => runtimeEnvironment({ ...base, RESOURCE_INTERNAL_CONCURRENCY: "0" }), /RESOURCE_INTERNAL_CONCURRENCY/);
  assert.throws(() => runtimeEnvironment({ ...base, RESOURCE_EXTERNAL_RPS: "NaN" }), /RESOURCE_EXTERNAL_RPS/);
  assert.throws(() => runtimeEnvironment({ ...base, RESOURCE_WEB_MEMORY_MB: "8" }), /RESOURCE_WEB_MEMORY_MB/);
  assert.equal(runtimeEnvironment(base).DATABASE_URL, base.DATABASE_URL);
});

test("cron readiness requires a fresh current-release heartbeat from this container lifetime", () => {
  const beat = (timestamp, releaseId = "release-a") => JSON.stringify({ version: 1, releaseId, timestamp });
  assert.equal(healthyHeartbeat(beat(200_000), "release-a", 199_000, 250_000), true);
  assert.equal(healthyHeartbeat(beat(198_000), "release-a", 199_000, 250_000), false);
  assert.equal(healthyHeartbeat(beat(200_000), "release-b", 199_000, 250_000), false);
  assert.equal(healthyHeartbeat(beat(100_000), "release-a", 90_000, 250_000), false);
  assert.equal(healthyHeartbeat(beat(260_000), "release-a", 199_000, 250_000), false);
  assert.equal(healthyHeartbeat("null", "release-a", 199_000, 250_000), false);
  assert.equal(healthyHeartbeat("invalid", "release-a", 199_000, 250_000), false);
});


test("Docker runtime derives its database from MYSQL settings even when the shared env has a native DATABASE_URL", () => {
  const native = "mysql://native:secret@127.0.0.1:4407/native_database";
  const environment = { APP_RUNTIME: "docker", DATABASE_URL: native, MYSQL_MODE: "external",
    MYSQL_HOST: "10.0.0.9", MYSQL_PORT: "3308", MYSQL_DATABASE: "docker_database", MYSQL_USER: "docker_user",
    MYSQL_PASSWORD: 'literal$secret:${HOME} # "quoted"', REDIS_URL: "redis://native:6379/0", MEDIA_STORAGE_DIR: "/native/media" };
  const actual = runtimeEnvironment(environment);
  const url = new URL(actual.DATABASE_URL);
  assert.equal(url.hostname, "10.0.0.9");
  assert.equal(url.port, "3308");
  assert.equal(url.pathname, "/docker_database");
  assert.equal(decodeURIComponent(url.password), environment.MYSQL_PASSWORD);
  assert.equal(actual.REDIS_URL, "redis://redis:6379/0");
  assert.equal(actual.MEDIA_STORAGE_DIR, "/app/data/media");
  assert.equal(runtimeEnvironment({ DATABASE_URL: native }).DATABASE_URL, native, "native invocation retains its own URL behavior");
});


test("direct Compose startup validates role credentials before launching the application", () => {
  const environment = { MYSQL_MODE: "container", MYSQL_HOST: "mysql", MYSQL_PORT: "3306",
    MYSQL_USER: "wzywt", MYSQL_DATABASE: "wzywt", MYSQL_PASSWORD: "a".repeat(32), SESSION_SECRET: "b".repeat(64), OCR_MODE: "off" };
  for (const role of ["web", "cron", "migrate"]) assert.doesNotThrow(() => validateRuntimeCredentials(environment, role));
  for (const invalid of ["", "short", "__GENERATE_MYSQL_PASSWORD__", "change-me-".repeat(8)]) {
    assert.throws(() => validateRuntimeCredentials({ ...environment, MYSQL_PASSWORD: invalid }), /MYSQL_PASSWORD/);
  }
  assert.throws(() => validateRuntimeCredentials({ ...environment, MYSQL_USER: "root" }), /MYSQL_USER/);
  assert.throws(() => validateRuntimeCredentials({ ...environment, MYSQL_DATABASE: "other/schema" }), /MYSQL_DATABASE/);
  assert.throws(() => validateRuntimeCredentials({ ...environment, SESSION_SECRET: "short" }), /SESSION_SECRET/);
  assert.doesNotThrow(() => validateRuntimeCredentials({ ...environment, SESSION_SECRET: "" }, "migrate"));
  assert.doesNotThrow(() => validateRuntimeCredentials({ ...environment, MYSQL_MODE: "external", MYSQL_PASSWORD: "existing" }));
  assert.throws(() => validateRuntimeCredentials({ ...environment, MYSQL_MODE: "external", MYSQL_PASSWORD: "" }), /MYSQL_PASSWORD/);
  assert.throws(() => validateRuntimeCredentials({ ...environment, OCR_MODE: "container", MATCH_OCR_TOKEN: "short" }), /MATCH_OCR_TOKEN/);
  assert.throws(() => validateRuntimeCredentials({ ...environment, OCR_MODE: "external", MATCH_OCR_TOKEN: "contains space" }), /MATCH_OCR_TOKEN/);
  assert.doesNotThrow(() => validateRuntimeCredentials({ ...environment, OCR_MODE: "container", MATCH_OCR_TOKEN: "c".repeat(64) }));
});

test("Docker runtime derives optional OCR mode and rejects conflicting container database endpoints", () => {
  const config = { APP_RUNTIME: "docker", MYSQL_MODE: "container", MYSQL_USER: "wzywt", MYSQL_PASSWORD: "fixture", MYSQL_DATABASE: "wzywt" };
  const container = runtimeEnvironment({ ...config, OCR_MODE: "container", MATCH_OCR_ENDPOINT: "" });
  assert.equal(container.MATCH_OCR_ENDPOINT, "http://ocr:8010/recognize");
  assert.equal(container.MATCH_OCR_INTERNAL_HOST, "ocr");
  const external = runtimeEnvironment({ ...config, OCR_MODE: "external", MATCH_OCR_ENDPOINT: "http://host-machine:8011/recognize" });
  assert.equal(external.MATCH_OCR_ENDPOINT, "http://host-machine:8011/recognize");
  assert.equal(runtimeEnvironment({ ...config, OCR_MODE: "off", MATCH_OCR_ENDPOINT: "" }).MATCH_OCR_ENDPOINT, "");
  assert.throws(() => runtimeEnvironment({ ...config, OCR_MODE: "off", MATCH_OCR_ENDPOINT: "http://ocr:8010/recognize" }), /OCR_MODE=off/);
  assert.throws(() => runtimeEnvironment({ ...config, MYSQL_HOST: "127.0.0.1" }), /MYSQL_MODE=container/);
  assert.throws(() => runtimeEnvironment({ ...config, MYSQL_PORT: "3308" }), /MYSQL_MODE=container/);
});


test("media quota overrides reach the application without forwarding database root credentials", () => {
  const quotas = {
    MEDIA_USER_STORED_QUOTA_BYTES: "123456789",
    MEDIA_USER_DAILY_QUOTA_BYTES: "23456789",
    MEDIA_GLOBAL_STORED_QUOTA_BYTES: "9876543210",
    MEDIA_MIN_FREE_BYTES: "0",
  };
  const actual = applicationEnvironment({ ...quotas, MYSQL_ROOT_PASSWORD: "private-root-only", MEDIA_STORAGE_DIR: "/native/media" });
  for (const [key, value] of Object.entries(quotas)) assert.equal(actual[key], value);
  assert.equal(actual.MYSQL_ROOT_PASSWORD, undefined);
  assert.equal(actual.MEDIA_STORAGE_DIR, "/app/data/media");
});
