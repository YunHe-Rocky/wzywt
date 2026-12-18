import { NextResponse } from "next/server";
import { ServiceError } from "@/lib/service-error";
import { requestContext } from "@/lib/request-context";
import { runtimeLog } from "@/lib/runtime-log";

function validationResponse(error: ServiceError): NextResponse {
  const requestId = requestContext.getStore()?.requestId;
  runtimeLog("request.validation_failed", { requestId, status: error.status, code: error.code, error }, "warn");
  return NextResponse.json({ error: error.message, code: error.code, ...(requestId ? { requestId } : {}) }, {
    status: error.status, headers: requestId ? { "x-request-id": requestId } : undefined,
  });
}

export type JsonRequestResult<T> =
  | { ok: true; value: T }
  | { ok: false; response: NextResponse };

export function parseRouteId(value: string, label: string): number {
  const id = Number(value);
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(id) || id > 2_147_483_647) {
    throw new ServiceError("VALIDATION_ERROR", `${label}无效`);
  }
  return id;
}

export function tryParseRouteId(value: string, label: string): number | NextResponse {
  try {
    return parseRouteId(value, label);
  } catch (error) {
    if (!(error instanceof ServiceError)) throw error;
    return validationResponse(error);
  }
}

function parseContentLength(request: Request, maxBytes: number): void {
  const raw = request.headers.get("content-length");
  if (raw === null) return;
  if (!/^\d+$/.test(raw)) {
    throw new ServiceError("VALIDATION_ERROR", "Content-Length 格式错误");
  }
  const length = Number(raw);
  if (!Number.isSafeInteger(length) || length > maxBytes) {
    throw new ServiceError("PAYLOAD_TOO_LARGE", "请求体超过大小限制");
  }
}

function createLimitedBodyRequest(request: Request, maxBytes: number): Request {
  parseContentLength(request, maxBytes);
  if (!request.body) return request;

  let received = 0;
  const limitedBody = request.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      received += chunk.byteLength;
      if (received > maxBytes) {
        controller.error(new ServiceError("PAYLOAD_TOO_LARGE", "请求体超过大小限制"));
        return;
      }
      controller.enqueue(chunk);
    },
  }));

  return new Request(request.url, {
    method: request.method,
    headers: request.headers,
    body: limitedBody,
    signal: request.signal,
    duplex: "half",
  } as RequestInit & { duplex: "half" });
}

export async function readJsonRequest(request: Request, maxBytes = 256 * 1024): Promise<unknown> {
  try {
    const type = request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
    if (type !== "application/json" && !/^application\/[\w.-]+\+json$/.test(type ?? "")) {
      throw new ServiceError("UNSUPPORTED_MEDIA_TYPE", "请使用 application/json 提交数据");
    }
    const text = await createLimitedBodyRequest(request, maxBytes).text();
    if (!text.trim()) throw new ServiceError("VALIDATION_ERROR", "JSON 请求体不能为空");
    return JSON.parse(text) as unknown;
  } catch (error) {
    if (error instanceof ServiceError) throw error;
    throw new ServiceError("VALIDATION_ERROR", "JSON 请求体格式错误");
  }
}

export function assertFields(value: unknown, keys: readonly string[]): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ServiceError("VALIDATION_ERROR", "JSON 请求体必须为对象");
  }
  if (Object.keys(value).some(key => !keys.includes(key))) {
    throw new ServiceError("VALIDATION_ERROR", "包含不支持的字段");
  }
}

export async function readJsonObject(request: Request, keys: readonly string[], maxBytes = 4096) {
  const data = await readJsonRequest(request, maxBytes);
  assertFields(data, keys);
  return data;
}

export function singleQuery(params: URLSearchParams, name: string): string | null {
  const values = params.getAll(name);
  if (values.length > 1) throw new ServiceError("VALIDATION_ERROR", "查询参数不能重复");
  return values[0] ?? null;
}

export function pagination(params: URLSearchParams, pageSize: number) {
  const page = parseRouteId(singleQuery(params, "page") ?? "1", "页码");
  const skip = (page - 1) * pageSize;
  if (skip > 2_147_483_647) throw new ServiceError("VALIDATION_ERROR", "页码超出范围");
  return { page, skip };
}

export function booleanQuery(params: URLSearchParams, name: string): boolean {
  const value = singleQuery(params, name);
  if (value === null || value === "false") return false;
  if (value === "true") return true;
  throw new ServiceError("VALIDATION_ERROR", "查询参数必须为 true 或 false");
}

export async function tryReadJsonRequest(
  request: Request,
  keys: readonly string[],
  maxBytes = 4096,
): Promise<JsonRequestResult<Record<string, unknown>>> {
  try {
    const value = await readJsonObject(request, keys, maxBytes);
    return { ok: true, value };
  } catch (error) {
    const serviceError = error instanceof ServiceError
      ? error
      : new ServiceError("VALIDATION_ERROR", "JSON 请求体格式错误");
    return {
      ok: false,
      response: validationResponse(serviceError),
    };
  }
}

export async function readFormDataRequest(request: Request, maxBytes: number): Promise<FormData> {
  if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "multipart/form-data") {
    throw new ServiceError("UNSUPPORTED_MEDIA_TYPE", "请使用 multipart/form-data 上传文件");
  }
  try {
    return await createLimitedBodyRequest(request, maxBytes).formData();
  } catch (error) {
    if (error instanceof ServiceError) throw error;
    throw new ServiceError("VALIDATION_ERROR", "multipart 请求体格式错误");
  }
}
