import { resolveDeploymentEntry } from "../src/lib/public-origin.ts";
import { assertProxyConfiguration } from "../src/lib/request-ip.ts";

export function validateContainerIngress(environment) {
  resolveDeploymentEntry(environment.PUBLIC_ORIGIN || "", environment.DEPLOY_ENVIRONMENT, environment.SESSION_COOKIE_SECURE);
  assertProxyConfiguration(environment);
}

// Shared lightweight checks for direct Compose startup. Messages contain only
// setting names, never configured credential values.
export function requireRuntimeSecret(value, name, minLength) {
  if (typeof value !== "string" || value.length < minLength || /__GENERATE_|change[-_]?me|example|password123/i.test(value)) {
    throw new Error(`${name} must be a private value of at least ${minLength} characters; configure .env before starting containers`);
  }
}

export function validateRuntimeCredentials(environment, role = "web") {
  const mysqlMode = environment.MYSQL_MODE || "container";
  if (mysqlMode === "container") {
    requireRuntimeSecret(environment.MYSQL_PASSWORD, "MYSQL_PASSWORD", 16);
    if (!/^[a-zA-Z0-9_]+$/.test(environment.MYSQL_DATABASE || "")) {
      throw new Error("MYSQL_DATABASE must contain only letters, digits and underscores");
    }
  } else if (!environment.MYSQL_PASSWORD) {
    throw new Error("External MySQL requires the existing MYSQL_PASSWORD");
  }
  if (!environment.MYSQL_USER || environment.MYSQL_USER === "root") {
    throw new Error("MYSQL_USER must be a dedicated non-root application account");
  }
  if (role === "migrate") return;
  requireRuntimeSecret(environment.SESSION_SECRET, "SESSION_SECRET", 32);
  if (environment.OCR_MODE === "container") {
    requireRuntimeSecret(environment.MATCH_OCR_TOKEN, "MATCH_OCR_TOKEN", 32);
  }
  if (environment.MATCH_OCR_TOKEN && !/^[\x21-\x7e]+$/.test(environment.MATCH_OCR_TOKEN)) {
    throw new Error("MATCH_OCR_TOKEN must be ASCII without whitespace");
  }
}
