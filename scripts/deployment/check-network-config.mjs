import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { readDeployEnv } from "./deploy-env.mjs";
import { assertProxyConfiguration } from "../../src/lib/request-ip.ts";
export function checkNetworkConfig(file, environment = process.env) {
  const values = readDeployEnv(file);
  const keys = ["DEPLOY_ENVIRONMENT", "TRUSTED_PROXY_CIDRS"];
  const selected = Object.fromEntries(keys.map(key => [key, environment[key] ?? values.get(key) ?? ""]));
  assertProxyConfiguration(selected);
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (!process.argv[2]) throw new Error("A selected env file is required");
    checkNetworkConfig(process.argv[2]);
    console.log("[network-config] trusted ingress configuration valid");
  } catch (error) {
    console.error("[network-config] " + (error.code ? "Cannot read selected configuration" : error.message));
    process.exitCode = 1;
  }
}
