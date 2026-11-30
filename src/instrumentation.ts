export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.NEXT_PHASE !== "phase-production-build") {
    const { installRuntimeConsole, runtimeLog } = await import("@/lib/runtime-log");
    installRuntimeConsole();
    runtimeLog("process.registered", { memory: process.memoryUsage() });
  }
}

export async function onRequestError(error: unknown, request: { path: string; method: string; headers: Record<string, string | string[] | undefined> }) {
  // Keep Node imports inside the runtime branch so the Edge development
  // compiler can omit them without following node:crypto / AsyncLocalStorage.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { runtimeLog } = await import("@/lib/runtime-log");
    runtimeLog("request.failed", { error, path: request.path.split("?")[0], method: request.method,
      requestId: request.headers["x-request-id"] }, "error");
  }
}
