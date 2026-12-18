import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readCombatPostUpload } from "@/features/combat-posts/server/upload";
import { ApiConnectionError, apiRequest } from "@/features/shared/client/api";
import { recognizeMatchScreenshots, RecognitionProviderError } from "@/features/matches/server/recognition-provider";
import { isRetryableRecognitionFailure, recognitionFailureMessage } from "@/features/matches/recognition-errors";
import { redisRetryDelay } from "@/lib/redis";
import { resolveSessionCookieSecure } from "@/lib/session-config";
import { shouldBootstrapEquipment } from "@/features/cron/bootstrap-policy";
import { parseRouteId, tryParseRouteId, readFormDataRequest, readJsonRequest, tryReadJsonRequest } from "@/lib/request-validation";
import { ServiceError } from "@/lib/service-error";
import { LocalMediaStorage } from "@/lib/storage/local";
import { setMediaStorageForTests } from "@/lib/storage";

function streamingRequest(chunks: Uint8Array[], contentType: string): Request {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  return new Request("http://localhost/test", {
    method: "POST",
    headers: { "Content-Type": contentType },
    body,
    duplex: "half",
  } as RequestInit & { duplex: "half" });
}

async function testRequestLimits(): Promise<void> {
  const valid = streamingRequest([new TextEncoder().encode('{"ok":true}')], "application/json");
  assert.deepEqual(await readJsonRequest(valid, 32), { ok: true });
  for (const type of ["text/plain", "application/x-www-form-urlencoded", "application/json-invalid"]) {
    const result = await tryReadJsonRequest(streamingRequest([new TextEncoder().encode("{}")], type), []);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.response.status, 415);
  }
  for (const payload of ["null", "[]", "true", "1", '"text"', '{"ok":true,"extra":false}', '{"__proto__":{}}']) {
    const result = await tryReadJsonRequest(streamingRequest([new TextEncoder().encode(payload)], "application/json"), ["ok"]);
    assert.equal(result.ok, false, `object API must reject ${payload} before a handler destructures it`);
    if (!result.ok) {
      assert.equal(result.response.status, 400);
      assert.equal((await result.response.json()).code, "VALIDATION_ERROR");
    }
  }
  assert.equal(parseRouteId("2147483647", "赛事 ID"), 2_147_483_647);
  for (const value of ["1abc", "1e2", "0x10", "01", "+1", " 1", "0", "-1", "1.5", "2147483648"]) {
    assert.throws(() => parseRouteId(value, "赛事 ID"), (error: unknown) => error instanceof ServiceError && error.status === 400);
    const result = tryParseRouteId(value, "赛事 ID");
    assert.ok(result instanceof Response);
    assert.equal(result.status, 400);
  }

  const declaredTooLarge = new Request("http://localhost/test", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Content-Length": "100" },
    body: "{}",
  });
  await assert.rejects(
    () => readJsonRequest(declaredTooLarge, 10),
    (error: unknown) => error instanceof ServiceError && error.code === "PAYLOAD_TOO_LARGE",
  );
  const safeResult = await tryReadJsonRequest(
    streamingRequest([new Uint8Array(16)], "application/json"), [],
    10,
  );
  assert.equal(safeResult.ok, false);
  if (!safeResult.ok) assert.equal(safeResult.response.status, 413);

  const chunkedTooLarge = streamingRequest([
    new Uint8Array(8),
    new Uint8Array(8),
  ], "application/json");
  await assert.rejects(
    () => readJsonRequest(chunkedTooLarge, 10),
    (error: unknown) => error instanceof ServiceError && error.code === "PAYLOAD_TOO_LARGE",
  );

  const form = new FormData();
  form.set("name", "value");
  const source = new Request("http://localhost/test", { method: "POST", body: form });
  const headers = new Headers(source.headers);
  headers.delete("content-length");
  const chunkedForm = new Request(source.url, {
    method: "POST",
    headers,
    body: source.body,
    duplex: "half",
  } as RequestInit & { duplex: "half" });
  assert.equal((await readFormDataRequest(chunkedForm, 1024)).get("name"), "value");
}

async function testStreamingCombatUpload(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "wzywt-stream-upload-"));
  const storage = new LocalMediaStorage(root);
  setMediaStorageForTests(storage);
  try {
    const ftyp = Buffer.alloc(20); ftyp.writeUInt32BE(20); ftyp.write("ftyp", 4, "ascii");
    const moov = Buffer.alloc(116); moov.writeUInt32BE(116); moov.write("moov", 4); moov.writeUInt32BE(108, 8); moov.write("mvhd", 12); moov.writeUInt32BE(1000, 28); moov.writeUInt32BE(5000, 32);
    const mp4 = Buffer.concat([ftyp, moov]);
    const form = new FormData();
    form.set("title", "测试视频");
    form.set("content", "流式上传内容");
    form.set("video", new File([mp4], "clip.mp4", { type: "video/mp4" }));
    const upload = await readCombatPostUpload(new Request("http://localhost/upload", { method: "POST", body: form }), "test-reservation", 1, async () => undefined);
    assert.equal(upload.fields.title, "测试视频");
    assert.equal(upload.video.size, mp4.length);
    assert.equal(await storage.exists(upload.video.key), true);
    await storage.delete(upload.video.key);

    const invalid = new FormData();
    invalid.set("title", "测试视频");
    invalid.set("content", "流式上传内容");
    invalid.set("video", new File([Buffer.from("not-a-video")], "fake.mp4", { type: "video/mp4" }));
    await assert.rejects(
      () => readCombatPostUpload(new Request("http://localhost/upload", { method: "POST", body: invalid }), "test-reservation", 1, async () => undefined),
      (error: unknown) => error instanceof ServiceError && error.code === "UNSUPPORTED_MEDIA_TYPE",
    );
    const files = await readdir(root, { recursive: true, withFileTypes: true });
    assert.equal(files.filter((entry) => entry.isFile()).length, 0);
  } finally {
    setMediaStorageForTests(undefined);
    await rm(root, { recursive: true, force: true });
  }
}

async function testClientConnectionErrors(): Promise<void> {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => Response.json({ value: 1 });
    assert.deepEqual(await apiRequest<{ value: number }>("/ok"), {
      ok: true,
      status: 200,
      data: { value: 1 },
    });

    globalThis.fetch = async () => new Response("upstream proxy error", { status: 502 });
    await assert.rejects(
      () => apiRequest("/invalid-response"),
      (error: unknown) => error instanceof ApiConnectionError && error.code === "INVALID_RESPONSE",
    );

    globalThis.fetch = async () => { throw new TypeError("offline"); };
    await assert.rejects(
      () => apiRequest("/offline"),
      (error: unknown) => error instanceof ApiConnectionError && error.code === "NETWORK",
    );

    globalThis.fetch = (_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    });
    await assert.rejects(
      () => apiRequest("/slow", { timeoutMs: 5 }),
      (error: unknown) => error instanceof ApiConnectionError && error.code === "TIMEOUT",
    );

    const controller = new AbortController();
    const pending = apiRequest("/cancel", { signal: controller.signal, timeoutMs: 1_000 });
    controller.abort();
    await assert.rejects(
      () => pending,
      (error: unknown) => error instanceof ApiConnectionError && error.code === "ABORTED",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function testOcrTransportGuards(): Promise<void> {
  const originalFetch = globalThis.fetch;
  const originalEndpoint = process.env.MATCH_OCR_ENDPOINT;
  const originalToken = process.env.MATCH_OCR_TOKEN;
  const originalNodeEnv = process.env.NODE_ENV;
  const files = [{ type: "DATA", filename: "data.png", mimeType: "image/png", data: Buffer.from("image") }];
  try {
    Reflect.set(process.env, "NODE_ENV", "test");
    // Use a valid secure mock endpoint under both local and public deployment modes.
    process.env.MATCH_OCR_ENDPOINT = "https://ocr.test/recognize";
    process.env.MATCH_OCR_TOKEN = "test-token";
    let observedInit: RequestInit | undefined;
    globalThis.fetch = async (_input, init) => {
      observedInit = init;
      return Response.json({ pages: [] });
    };
    assert.deepEqual(await recognizeMatchScreenshots(files), { pages: [] });
    assert.equal(observedInit?.redirect, "error");
    assert.equal(new Headers(observedInit?.headers).get("authorization"), "Bearer test-token");
    const sixFiles = ["DATA", "OUTPUT", "SURVIVAL", "DEVELOPMENT", "KDA", "TEAM"].map(type => ({ ...files[0], type }));
    await recognizeMatchScreenshots(sixFiles);
    assert.deepEqual((observedInit?.body as FormData).getAll("types"), sixFiles.map(f => f.type));
    assert.equal((observedInit?.body as FormData).getAll("screenshots").length, 6);

    for (const [status, detail, code, retryable] of [
      [400, "Too many files. Maximum number of files is 1.", "OCR_UPGRADE_REQUIRED", false],
      [422, "Only DATA / 双方 is supported; use /ocr for other tabs' raw text", "OCR_UPGRADE_REQUIRED", false],
      [401, "private-token", "OCR_AUTH_FAILED", false],
      [413, "private-path", "OCR_IMAGE_TOO_LARGE", false],
      [422, "private-input", "OCR_INPUT_INVALID", false],
      [429, "private-service", "OCR_BUSY", true],
      [503, "private-service", "OCR_PROVIDER_FAILED", true],
    ] as const) {
      globalThis.fetch = async () => Response.json({ detail }, { status });
      await assert.rejects(() => recognizeMatchScreenshots(sixFiles), (error: unknown) => {
        assert.ok(error instanceof RecognitionProviderError);
        assert.equal(error.failureCode, code);
        assert.deepEqual(error.diagnostic, { httpStatus: status });
        assert.equal(isRetryableRecognitionFailure(error.failureCode), retryable);
        assert.ok(recognitionFailureMessage(code));
        assert.doesNotMatch(error.message, /private-/);
        return true;
      });
    }

    globalThis.fetch = async () => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(3 * 1024 * 1024));
        controller.enqueue(new Uint8Array(3 * 1024 * 1024));
        controller.close();
      },
    }), { headers: { "Content-Type": "application/json" } });
    await assert.rejects(
      () => recognizeMatchScreenshots(files),
      (error: unknown) => error instanceof ServiceError && error.code === "SERVICE_UNAVAILABLE",
    );

    globalThis.fetch = async () => new Response("not-json", { headers: { "Content-Type": "application/json" } });
    await assert.rejects(
      () => recognizeMatchScreenshots(files),
      (error: unknown) => error instanceof ServiceError && error.status === 503,
    );

    globalThis.fetch = async () => {
      throw new TypeError("private-failure", { cause: Object.assign(new Error("private-endpoint"), { code: "ECONNREFUSED" }) });
    };
    await assert.rejects(
      () => recognizeMatchScreenshots(files),
      (error: unknown) => {
        assert.ok(error instanceof RecognitionProviderError);
        assert.equal(error.failureCode, "OCR_UNAVAILABLE");
        assert.deepEqual(error.diagnostic, { networkCode: "ECONNREFUSED" });
        assert.doesNotMatch(error.message, /private-/);
        return true;
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (originalEndpoint === undefined) delete process.env.MATCH_OCR_ENDPOINT;
    else process.env.MATCH_OCR_ENDPOINT = originalEndpoint;
    if (originalToken === undefined) delete process.env.MATCH_OCR_TOKEN;
    else process.env.MATCH_OCR_TOKEN = originalToken;
    if (originalNodeEnv === undefined) Reflect.deleteProperty(process.env, "NODE_ENV");
    else Reflect.set(process.env, "NODE_ENV", originalNodeEnv);
  }
}

async function testProductionLoopbackOcrTransport(): Promise<void> {
  const saved = new Map(["NODE_ENV", "DEPLOY_ENVIRONMENT", "MATCH_OCR_ENDPOINT", "MATCH_OCR_TOKEN"]
    .map((key) => [key, process.env[key]]));
  let observed: { method?: string; url?: string; authorization?: string; body: string } | undefined;
  let requestCount = 0;
  let redirect = false;
  const server = createServer((request, response) => {
    requestCount++;
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      observed = { method: request.method, url: request.url, authorization: request.headers.authorization, body: Buffer.concat(chunks).toString() };
      if (redirect) response.writeHead(302, { Location: "/unexpected-redirect" }).end();
      else response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ pages: [] }));
    });
  });
  try {
    await new Promise<void>((accept, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", accept); });
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    Reflect.set(process.env, "NODE_ENV", "production");
    process.env.DEPLOY_ENVIRONMENT = "production";
    process.env.MATCH_OCR_ENDPOINT = `http://127.0.0.1:${address.port}/recognize`;
    process.env.MATCH_OCR_TOKEN = "local-transport-test-token";
    const files = [{ type: "DATA", filename: "data.png", mimeType: "image/png", data: Buffer.from("image-test-data") }];
    assert.deepEqual(await recognizeMatchScreenshots(files), { pages: [] });
    assert.equal(observed?.method, "POST");
    assert.equal(observed?.url, "/recognize");
    assert.equal(observed?.authorization, "Bearer local-transport-test-token");
    assert.match(observed?.body || "", /name="screenshots"; filename="data.png"/);
    assert.match(observed?.body || "", /name="types"\r\n\r\nDATA/);
    redirect = true;
    await assert.rejects(() => recognizeMatchScreenshots(files), (error: unknown) =>
      error instanceof ServiceError && error.code === "SERVICE_UNAVAILABLE");
    assert.equal(requestCount, 2, "loopback HTTP exception must not follow redirects");
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    server.closeAllConnections();
    await new Promise<void>((accept) => server.close(() => accept()));
  }
}

async function main(): Promise<void> {
  assert.equal(redisRetryDelay(1), 250);
  assert.equal(redisRetryDelay(4), 2_000);
  assert.equal(redisRetryDelay(100), 5_000);
  assert.equal(resolveSessionCookieSecure({ NODE_ENV: "production", SESSION_COOKIE_SECURE: undefined }), true);
  assert.equal(resolveSessionCookieSecure({ NODE_ENV: "development", SESSION_COOKIE_SECURE: undefined }), false);
  assert.equal(resolveSessionCookieSecure({ NODE_ENV: "production", SESSION_COOKIE_SECURE: "0" }), false);
  assert.equal(resolveSessionCookieSecure({ NODE_ENV: "development", SESSION_COOKIE_SECURE: "1" }), true);
  assert.throws(
    () => resolveSessionCookieSecure({ NODE_ENV: "production", SESSION_COOKIE_SECURE: "false" }),
    /must be 0 or 1/,
  );
  assert.equal(shouldBootstrapEquipment(0), true);
  assert.equal(shouldBootstrapEquipment(1), false);
  assert.throws(() => shouldBootstrapEquipment(-1), /non-negative safe integer/);
  await testRequestLimits();
  await testClientConnectionErrors();
  await testStreamingCombatUpload();
  await testOcrTransportGuards();
  await testProductionLoopbackOcrTransport();
  console.log("Connection timeout, recovery, body-limit, and OCR transport tests passed.");
}

void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
