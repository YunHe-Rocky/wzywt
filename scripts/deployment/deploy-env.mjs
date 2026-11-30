import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const DEPLOY_ENV_KEYS = Object.freeze([
  // Ordinary application settings used by the zero-config deployment path.
  "PORT",
  "HOST",
  "PUBLIC_ORIGIN",
  "DEPLOY_ENVIRONMENT",
  "SESSION_COOKIE_SECURE",
  "TRUSTED_PROXY_CIDRS",
  // Optional advanced overrides. None are required for the normal path.
  "DEPLOY_PROJECT_NAME",
  "DEPLOY_BASE_DIR",
  "DEPLOY_SOURCE_DIR",
  "DEPLOY_DB_BACKUP_DIR",
  "DEPLOY_RUN_USER",
  "DEPLOY_RUN_GROUP",
  "DEPLOY_REMOTE",
  "DEPLOY_BRANCH",
  "DEPLOY_WEB_HOST",
  "DEPLOY_WEB_PORT",
  "DEPLOY_HEALTH_URL",
  "DEPLOY_HEALTH_ATTEMPTS",
  "DEPLOY_HEALTH_INTERVAL_SECONDS",
  "DEPLOY_HEALTH_TIMEOUT_SECONDS",
  "DEPLOY_MIN_FREE_BYTES",
  "DEPLOY_RELEASE_RETENTION",
  "DEPLOY_PM2_HOME",
  "DEPLOY_PM2_BIN",
  "DEPLOY_PM2_CONFIG",
  "DEPLOY_PM2_WEB_NAME",
  "DEPLOY_PM2_CRON_NAME",
  "DEPLOY_NODE_BIN",
  "DEPLOY_MKTEMP_BIN",
  "DEPLOY_REALPATH_BIN",
  "DEPLOY_ID_BIN",
  "DEPLOY_GIT_BIN",
  "DEPLOY_TAR_BIN",
  "DEPLOY_NPM_BIN",
  "DEPLOY_NPX_BIN",
  "DEPLOY_CURL_BIN",
  "DEPLOY_FLOCK_BIN",
  "DEPLOY_MYSQLDUMP_BIN",
  "DEPLOY_SYSTEMCTL_BIN",
  "DEPLOY_NODE_VERSION_PATTERN",
  "DEPLOY_NPM_VERSION_PATTERN",
  "DEPLOY_NPX_VERSION_PATTERN",
  "DEPLOY_GIT_VERSION_PATTERN",
  "DEPLOY_TAR_VERSION_PATTERN",
  "DEPLOY_CURL_VERSION_PATTERN",
  "DEPLOY_FLOCK_VERSION_PATTERN",
  "DEPLOY_PM2_VERSION_PATTERN",
  "DEPLOY_MYSQLDUMP_VERSION_PATTERN",
  "DEPLOY_SYSTEMCTL_VERSION_PATTERN",
  "DEPLOY_HOST_MANIFEST",
  // Retained only so deploy.sh can reject unsafe legacy host mutation settings.
  "DEPLOY_REQUIRED_COMMANDS",
  "DEPLOY_REQUIRED_SYSTEMD_SERVICES",
  "DEPLOY_AUTO_START_SERVICES",
  "MEDIA_STORAGE_DIR",
  "AVATAR_DIR",
]);

export const RUNTIME_ENV_KEYS = Object.freeze([
  "DATABASE_URL",
  "REDIS_URL",
  "REDIS_REQUIRED",
  "PORT",
  "HOST",
]);

const OCR_ENV_KEYS = Object.freeze(["MATCH_OCR_ENDPOINT", "MATCH_OCR_TOKEN", "MATCH_OCR_INTERNAL_HOST"]);

function parseQuotedValue(rawValue, quote, lineNumber, key, singleQuoteEscapes = false) {
  let value = "";
  let escaped = false;
  let closingIndex = -1;

  for (let index = 1; index < rawValue.length; index += 1) {
    const character = rawValue[index];
    if (quote === '"' && escaped) {
      const replacements = { n: "\n", r: "\r", t: "\t", '"': '"', "\\": "\\" };
      value += replacements[character] ?? character;
      escaped = false;
      continue;
    }
    if (quote === '"' && character === "\\") {
      escaped = true;
      continue;
    }
    if (quote === "'" && singleQuoteEscapes && character === "\\") {
      let end = index;
      while (rawValue[end] === "\\") end++;
      const count = end - index;
      if (rawValue[end] === "'" && count % 2 === 1) {
        value += "\\".repeat(count - 1) + "'";
        index = end;
      } else {
        value += "\\".repeat(count);
        index = end - 1;
      }
      continue;
    }
    if (character === quote) {
      closingIndex = index;
      break;
    }
    value += character;
  }

  if (escaped || closingIndex < 0) {
    throw new Error(`Unterminated quoted value for ${key} on line ${lineNumber}`);
  }

  const remainder = rawValue.slice(closingIndex + 1).trim();
  if (remainder && !remainder.startsWith("#")) {
    throw new Error(`Unexpected content after ${key} on line ${lineNumber}`);
  }
  return value;
}

function parseValue(rawValue, lineNumber, key, singleQuoteEscapes) {
  const value = rawValue.trimStart();
  if (value.startsWith("'")) return parseQuotedValue(value, "'", lineNumber, key, singleQuoteEscapes);
  if (value.startsWith('"')) return parseQuotedValue(value, '"', lineNumber, key);

  let commentIndex = -1;
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] === "#" && (index === 0 || /\s/.test(value[index - 1]))) {
      commentIndex = index;
      break;
    }
  }
  return (commentIndex >= 0 ? value.slice(0, commentIndex) : value).trimEnd();
}

export function parseSelectedEnv(content, keys, { singleQuoteEscapes = false } = {}) {
  const allowedKeys = new Set(keys);
  const urlKeys = new Set(["PUBLIC_ORIGIN", "DATABASE_URL", "REDIS_URL", "MATCH_OCR_ENDPOINT"]);
  const result = new Map();
  const firstLines = new Map();
  const lines = content.replace(/^\uFEFF/, "").split(/\r?\n/);

  for (let index = 0; index < lines.length; index += 1) {
    const lineNumber = index + 1;
    const line = lines[index];
    if (!line.trim() || line.trimStart().startsWith("#")) continue;

    const assignment = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=([\s\S]*)$/);
    if (!assignment) {
      throw new Error(`Invalid environment syntax on line ${lineNumber}; use plain KEY=value text without Markdown escapes`);
    }
    const [, key, rawValue] = assignment;
    if (!allowedKeys.has(key)) continue;
    if (result.has(key)) throw new Error(`Duplicate environment key ${key} on line ${lineNumber}; first defined on line ${firstLines.get(key)}. Keep one active assignment`);
    firstLines.set(key, lineNumber);
    if (urlKeys.has(key) && rawValue.includes("\\")) {
      throw new Error(`Environment key ${key} URL must not contain backslash escapes on line ${lineNumber}`);
    }

    const value = parseValue(rawValue, lineNumber, key, singleQuoteEscapes);
    if (value.includes("\0") || value.includes("\n") || value.includes("\r")) {
      throw new Error(`Environment key ${key} must be a single-line value`);
    }
    if (/^\[[^\]]+\]\([^)]+\)$/.test(value)) {
      throw new Error(`Environment key ${key} on line ${lineNumber} must be a plain value, not a Markdown link`);
    }
    if (urlKeys.has(key) && value.includes("\\")) {
      throw new Error(`Environment key ${key} URL must not contain backslash escapes on line ${lineNumber}`);
    }
    result.set(key, value);
  }

  return result;
}

export function parseDeployEnv(content) {
  // Validate OCR too, but never emit its token into the shell settings stream.
  const values = parseSelectedEnv(content, [...DEPLOY_ENV_KEYS, ...OCR_ENV_KEYS]);
  return new Map([...values].filter(([key]) => DEPLOY_ENV_KEYS.includes(key)));
}

export function parseRuntimeEnv(content) {
  return parseSelectedEnv(content, RUNTIME_ENV_KEYS);
}

export function readDeployEnv(filePath) {
  return parseDeployEnv(readFileSync(filePath, "utf8"));
}

export function readRuntimeEnv(filePath) {
  return parseRuntimeEnv(readFileSync(filePath, "utf8"));
}

// Redis settings in the selected release file are authoritative, including removal.
export function readRedisEnv(filePath) {
  const values = readRuntimeEnv(filePath);
  return {
    REDIS_URL: values.get("REDIS_URL")?.trim() || "",
    REDIS_REQUIRED: values.get("REDIS_REQUIRED") || "0",
  };
}

// Release configuration is authoritative, including removal of old PM2 values.
export function readOcrEnv(filePath) {
  const values = parseSelectedEnv(readFileSync(filePath, "utf8"), OCR_ENV_KEYS);
  return {
    MATCH_OCR_ENDPOINT: values.get("MATCH_OCR_ENDPOINT")?.trim() || "",
    MATCH_OCR_TOKEN: values.get("MATCH_OCR_TOKEN")?.trim() || "",
    MATCH_OCR_INTERNAL_HOST: values.get("MATCH_OCR_INTERNAL_HOST")?.trim() || "",
  };
}

function writeNullDelimited(entries) {
  for (const key of DEPLOY_ENV_KEYS) {
    if (!entries.has(key)) continue;
    process.stdout.write(key);
    process.stdout.write("\0");
    process.stdout.write(entries.get(key));
    process.stdout.write("\0");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const filePath = process.argv[2];
  if (!filePath) {
    console.error("Usage: node scripts/deployment/deploy-env.mjs <env-file>");
    process.exit(2);
  }
  try {
    writeNullDelimited(readDeployEnv(filePath));
  } catch (error) {
    console.error(`[deploy-env] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
