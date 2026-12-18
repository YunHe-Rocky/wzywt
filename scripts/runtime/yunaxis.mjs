import { readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { pollYunaxis } from "../../src/lib/yunaxis-budget.mjs";
import { runtimeLog } from "../../src/lib/runtime-logging.mjs";

// The optional SDK is installed outside the application release. Local-only
// deployments never load gRPC and need neither a daemon nor additional packages.
async function loadClient(prefix) {
  const module = prefix
    ? pathToFileURL(join(prefix, "node_modules/@yunaxis/sdk/client.mjs")).href
    : "@yunaxis/sdk";
  return (await import(module)).Client;
}

export async function startYunaxis(env = process.env, load = loadClient) {
  const { WZYWT_YUNAXIS_SOCKET: configuredSocket, WZYWT_YUNAXIS_TOKEN_FILE: tokenFile,
    WZYWT_YUNAXIS_PROJECT: project, WZYWT_YUNAXIS_SDK_DIR: prefix } = env;
  const socket = configuredSocket || (env.WZYWT_YUNAXIS_RUN_DIR && join(env.WZYWT_YUNAXIS_RUN_DIR, "yunaxis.sock"));
  if (env.RESOURCE_GOVERNOR_ENABLED === "0" || !(socket || tokenFile || project || prefix)) return () => {};
  if (!socket?.startsWith("/") || !tokenFile || !isAbsolute(tokenFile) || (prefix && !isAbsolute(prefix)) ||
    !/^[a-z0-9][a-z0-9_.-]{0,62}$/.test(project || "")) {
    throw new Error("YunAxis requires an absolute socket, reader token file, valid project and optional absolute SDK directory");
  }
  const token = (await readFile(tokenFile, "utf8")).trim();
  if (!/^[!-~]{1,4096}$/.test(token)) throw new Error("Invalid YunAxis reader token");
  const Client = await load(prefix);
  const client = new Client({ target: "unix:" + socket, bearerToken: token, timeoutMs: 500 });
  try {
    const stop = pollYunaxis({
      read: signal => client.budget({ project }, { signal }),
      onStatus: available => runtimeLog("yunaxis.budget", { available, project, ttlMs: 5_000 }, available ? "info" : "warn"),
    });
    let closed = false;
    return () => {
      if (closed) return;
      closed = true;
      stop();
      client.close();
    };
  } catch (error) {
    client.close();
    throw error;
  }
}
