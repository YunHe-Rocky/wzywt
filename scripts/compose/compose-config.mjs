import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { parseSelectedEnv } from "../deployment/deploy-env.mjs";
import { resolveServices } from "./compose-services.mjs";
import { resolveStorage } from "./compose-storage.mjs";

export const emptyComposeEnvFile = devNull;
const interpolationKeys = ["COMPOSE_PROJECT_NAME", "APP_RELEASE_ID", "NODE_IMAGE", "MYSQL_IMAGE", "REDIS_IMAGE", "BIND_ADDRESS", "PORT", "OSS_DATA_PATH",
  "WZYWT_YUNAXIS_RUN_DIR", "WZYWT_YUNAXIS_TOKEN_FILE", "WZYWT_YUNAXIS_SDK_DIR", "WZYWT_YUNAXIS_PROJECT"];
const deploymentKey = /^(?:COMPOSE_|WZYWT_|MYSQL_|REDIS_|OCR_|MATCH_OCR_|SESSION_|MEDIA_|STORAGE_|OSS_|RESOURCE_|SPLIT_WORKER_|COMBAT_VIDEO_|WEB_|CRON_|MIGRATE_|DEPLOY_|APP_|HEALTH_|SEED_)/i;
const deploymentNames = new Set(["DATABASE_URL", "PUBLIC_ORIGIN", "TRUSTED_PROXY_CIDRS", "BIND_ADDRESS", "PORT", "HOST", "NODE_ENV", "NODE_IMAGE", "MEDIA_STORAGE_DIR", "AVATAR_DIR", "TZ"]);

export function normalizeDockerConfig(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new Error("Docker config must be a plain settings object");
  }
  const normalized = {};
  for (const [key, item] of Object.entries(value)) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(key)) throw new Error("Docker config keys must be uppercase setting names");
    if (!["string", "number", "boolean"].includes(typeof item) || (typeof item === "number" && !Number.isFinite(item))) {
      throw new Error(`Docker config value for ${key} must be a string, finite number or boolean`);
    }
    const text = typeof item === "boolean" ? (item ? "1" : "0") : String(item);
    if (/[\0\r\n]/.test(text)) throw new Error(`Docker config value for ${key} must be a single-line value`);
    normalized[key] = text;
  }
  return normalized;
}

export function assertDockerConfigPath(file, root) {
  const actual = existsSync(file) ? realpathSync(file) : resolve(file);
  const within = relative(resolve(root), actual);
  const outside = within === ".." || within.startsWith("..\\") || within.startsWith("../") || isAbsolute(within);
  if (!outside && !(within === basename(actual) && (within === ".env" || within === ".env.docker" || /^\.env.*\.local$/.test(within)))) {
    throw new Error("Private config inside the project must use .env or .env.<name>.local at its root; otherwise use a path outside the project to keep credentials out of Git and image builds");
  }
}

export function parseDockerEnvironment(content) {
  const keys = [...content.matchAll(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/gm)].map(match => match[1]);
  return normalizeDockerConfig(Object.fromEntries(parseSelectedEnv(content, keys, { singleQuoteEscapes: true })));
}

export function loadDockerConfig(file) {
  // The user supplies data, not executable JavaScript. Re-read on every operation.
  return parseDockerEnvironment(readFileSync(file, "utf8"));
}

export function createComposeEnvironment(config, environment = process.env) {
  // Compose sees only explicitly selected interpolation settings. Runtime service
  // secrets travel in the internal override, never through command-line arguments.
  const result = Object.fromEntries(Object.entries(environment).filter(([key]) =>
    !deploymentKey.test(key) && !deploymentNames.has(key.toUpperCase())));
  for (const key of interpolationKeys) if (Object.hasOwn(config, key)) result[key] = String(config[key]);
  return { ...result, COMPOSE_DISABLE_ENV_FILE: "1", WZYWT_COMPOSE_MANAGED: "1" };
}

/** Resolve file interpolation with Compose itself, not a second dotenv dialect. */
export function composeConfigReadEnvironment(config, environment = process.env) {
  const selected = new Set(Object.keys(config).map(key => key.toUpperCase()));
  return Object.fromEntries(Object.entries(createComposeEnvironment({}, environment))
    .filter(([key]) => !selected.has(key.toUpperCase())));
}

export function parseComposeEnvironment(content, declared) {
  const values = new Map();
  for (const line of content.split(/\r?\n/)) {
    if (!line) continue;
    const separator = line.indexOf("=");
    if (separator < 1 || values.has(line.slice(0, separator))) {
      throw new Error("Compose returned ambiguous or multiline environment values; use single-line settings");
    }
    values.set(line.slice(0, separator), line.slice(separator + 1));
  }
  const selected = {};
  for (const key of Object.keys(declared)) {
    if (!values.has(key)) throw new Error(`Compose did not resolve ${key}; configuration was not applied`);
    selected[key] = values.get(key);
  }
  return normalizeDockerConfig(selected);
}

/** Windows Compose treats '-' as a filename. Keep the workaround in production
 * transport, using a private per-call temporary file that is removed on exit. */
export function withComposeInput(args, options, run, { platform = process.platform, temporaryRoot = tmpdir() } = {}) {
  // SQL import uses stdin for the dump on every platform.
  if ((platform !== "win32" && !options.inputFile) || options.input === undefined
    || !args.some((value, index) => value === "-f" && args[index + 1] === "-")) return run(args, options);
  const directory = mkdtempSync(join(temporaryRoot, "wzywt-compose-"));
  const file = join(directory, "runtime.json");
  try {
    chmodSync(directory, 0o700);
    writeFileSync(file, options.input, { flag: "wx", mode: 0o600 });
    return run(args.map((value, index) => value === "-" && args[index - 1] === "-f" ? file : value),
      { ...options, input: undefined });
  } finally {
    if (existsSync(file)) unlinkSync(file);
    rmdirSync(directory);
  }
}

export function migrateDockerConfig(from, to) {
  let content = readFileSync(from, "utf8");
  const keys = [...content.matchAll(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/gm)].map(match => match[1]);
  const config = normalizeDockerConfig(Object.fromEntries(parseSelectedEnv(content, keys)));
  if (!Object.keys(config).length) throw new Error("Legacy Docker environment file is empty; no configuration was migrated");
  const selected = resolveServices(config);
  const storage = resolveStorage(config, dirname(resolve(to)));
  const set = (key, value) => {
    const line = `${key}=${key === "OSS_DATA_PATH" ? JSON.stringify(value) : value}`;
    const pattern = new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=.*$`, "m");
    content = pattern.test(content) ? content.replace(pattern, () => line) : content.replace(/\s*$/, "") + "\n" + line + "\n";
    config[key] = value;
  };
  // Preserve credentials verbatim while making the old implicit choices explicit
  // for native Compose. Profiles and file selection are infrastructure controls.
  for (const key of ["MYSQL_MODE", "MYSQL_HOST", "MYSQL_PORT", "OCR_MODE"]) {
    if (!config[key]?.trim()) set(key, selected.environment[key]);
  }
  // Preserve semantic values when changing from the old literal parser to native
  // Compose interpolation. The original file is retained, including its comments.
  for (const [key, value] of Object.entries(config)) {
    if (key === "COMPOSE_PROFILES" || key === "COMPOSE_FILE") continue;
    let quoted = JSON.stringify(value);
    if (value.includes("$")) {
      const ending = value.match(/(\\+)$/)?.[1].length || 0;
      const complexQuote = [...value.matchAll(/(\\+)'/g)].some(match => match[1].length % 2 === 1);
      if (ending % 2 === 1 || complexQuote) {
        throw new Error(`Cannot migrate ${key} without ambiguous dotenv quoting; review this setting manually. No target file was written.`);
      }
      quoted = "'" + value.replaceAll("'", "\\'") + "'";
    }
    const pattern = new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=.*$`, "m");
    content = content.replace(pattern, () => `${key}=${quoted}`);
  }
  set("COMPOSE_PROFILES", "mysql-${MYSQL_MODE:-container},ocr-${OCR_MODE:-off}");
  set("COMPOSE_FILE", storage.mode === "rclone" ? "compose.yaml:compose.oss.yaml" : "compose.yaml");
  if (storage.mode === "rclone" && !config.OSS_DATA_PATH?.trim()) set("OSS_DATA_PATH", storage.dataPath);
  try { writeFileSync(to, content, { flag: "wx", mode: 0o600 }); }
  catch (error) {
    if (error.code === "EEXIST") throw new Error(`${to} already exists; credentials were preserved.`);
    throw error;
  }
  return config;
}
