import type { NextRequest } from "next/server";
import { rejectApiAccess, rejectOverload } from "./request-admission";
import { randomUUID } from "node:crypto";
import { resourceGovernor } from "./resource-governor";
import { runtimeLog } from "./runtime-log";
import { requestContext } from "./request-context";
import { externalRequestCost, externalRequestLane } from "@/core/resource-policy";
import { readResourceSettings } from "@/core/resource-settings";

// A full session check in the handler still precedes the first body read.
// Run these gates here so Next does not clone or truncate multipart bodies.
export function withUploadCapacity<A extends unknown[]>(handler: (request: NextRequest, ...args: A) => Response | Promise<Response>) {
  return withRequestCapacity(handler, resourceGovernor, (id, request) => rejectOverload(request, id) ?? rejectApiAccess(request, id));
}

/** Hold the slot through streaming completion/cancellation, not just headers. */
export function withRequestCapacity<Args extends unknown[]>(
  handler: (...args: Args) => Response | Promise<Response>,
  governor = resourceGovernor,
  directAdmission?: (requestId: string, request: Args[0]) => Response | undefined,
) {
  return async (...args: Args): Promise<Response> => {
    const request = args[0] as Request | undefined;
    const path = request?.url ? new URL(request.url).pathname : "";
    const lane = externalRequestLane(path, request?.method);
    const cost = externalRequestCost(path, request?.method, request?.headers?.get("content-type") || "");
    const candidate = directAdmission ? null : request?.headers?.get("x-request-id");
    const requestId = candidate && /^[\w.:-]{8,128}$/.test(candidate) ? candidate : randomUUID();
    const rejected = directAdmission?.(requestId, args[0]);
    if (rejected) return rejected;
    const release = governor.acquireRequest(cost, lane);
    if (!release) return Response.json({ error: "当前访问繁忙，请稍后重试", code: "RESOURCE_BUSY", requestId }, {
      status: 503, headers: { "Retry-After": "2", "Cache-Control": "no-store", "x-request-id": requestId },
    });
    const started = Date.now();
    let finished = false;
    const finish = (status: number, outcome: string) => {
      if (finished) return;
      finished = true; release();
      runtimeLog("request.completed", { requestId, method: request?.method, lane, path,
        status, outcome, durationMs: Date.now() - started }, status >= 500 ? "warn" : "info");
    };
    try {
      const response = await requestContext.run({ requestId, startedAt: started }, () => handler(...args));
      const headers = new Headers(response.headers);
      headers.set("x-request-id", requestId);
      // Explicit public asset caching is opted into by the asset handlers.
      if (!headers.has("Cache-Control") || response.status >= 400) headers.set("Cache-Control", "private, no-store");
      if (request?.method === "HEAD") {
        await response.body?.cancel(); finish(response.status, "head-completed");
        return new Response(null, { status: response.status, headers });
      }
      if (!response.body) { finish(response.status, "completed"); return new Response(null, { status: response.status, headers }); }
      const reader = response.body.getReader();
      let closed = false;
      let closing: Promise<void> | undefined;
      let outer: ReadableStreamDefaultController<Uint8Array>;
      let unregister: (() => void) | undefined;
      let lifetime: ReturnType<typeof setTimeout> | undefined;
      const cleanup = () => {
        request?.signal?.removeEventListener("abort", onAbort);
        unregister?.(); if (lifetime) clearTimeout(lifetime);
      };
      const close = (reason: unknown, outcome: string) => {
        if (closing) return closing;
        closed = true;
        request?.signal?.removeEventListener("abort", onAbort);
        if (lifetime) clearTimeout(lifetime);
        try { outer?.close(); } catch { /* Already cancelled by the consumer. */ }
        closing = Promise.resolve().then(() => reader.cancel(reason)).catch(error => {
          runtimeLog("request.stream_cancel_failed", { requestId, error }, "warn");
        }).finally(() => { cleanup(); finish(response.status, outcome); try { reader.releaseLock(); } catch { /* Read still settling. */ } });
        return closing;
      };
      const onAbort = () => { void close(request?.signal?.reason, "client-aborted"); };
      const body = new ReadableStream<Uint8Array>({
        start(controller) { outer = controller; },
        async pull(controller) {
          if (closed) return;
          try {
            const { done, value } = await reader.read();
            if (closed) return;
            if (done) { closed = true; cleanup(); finish(response.status, "completed"); reader.releaseLock(); controller.close(); }
            else controller.enqueue(value);
          } catch (error) {
            if (closed) return;
            closed = true; cleanup(); finish(500, "stream-failed");
            try { reader.releaseLock(); } catch { /* Reader has an outstanding read. */ }
            controller.error(error);
          }
        },
        cancel(reason) { return close(reason, "client-cancelled"); },
      });
      request?.signal?.addEventListener("abort", onAbort, { once: true });
      if (lane === "subscription" && governor.enabled) {
        const retire = (reason: string) => {
          runtimeLog("request.subscription_retired", { requestId, reason, durationMs: Date.now() - started });
          void close(reason, `subscription-${reason}`);
        };
        unregister = governor.onSubscriptionRetire(retire);
        if (!closed) {
          lifetime = setTimeout(() => retire("max-age"), readResourceSettings(process.env).RESOURCE_SUBSCRIPTION_MAX_SECONDS * 1_000);
          lifetime.unref();
        }
      }
      if (request?.signal?.aborted) onAbort();
      return new Response(body, { status: response.status, statusText: response.statusText, headers });
    } catch (error) {
      finish(500, "handler-failed");
      runtimeLog("request.handler_failed", { requestId, error }, "error");
      throw error;
    }
  };
}
