import { AsyncLocalStorage } from "node:async_hooks";
import { OUT_OF_CREDITS_HINT, SALES_SENTENCE } from "./generated.js";

export const BASE_URL = process.env.TEMPLATEFOX_BASE_URL || "https://api.templatefox.com";

const apiKeyStore = new AsyncLocalStorage<string>();

/**
 * Run a function with a specific API key (or OAuth access token) in context.
 * Used by HTTP transport to pass per-request credentials.
 */
export function runWithApiKey<T>(apiKey: string, fn: () => T): T {
  return apiKeyStore.run(apiKey, fn);
}

/** The package was started without its key: the one failure the user has to repair. */
export class MissingApiKey extends Error {
  constructor() {
    super(
      "TEMPLATEFOX_API_KEY is required. " +
        "Set it as an environment variable or pass it via the Authorization header. " +
        "Get your API key at https://app.templatefox.com/dashboard/api",
    );
  }
}

function getApiKey(): string {
  // 1. Per-request key from HTTP transport (AsyncLocalStorage)
  // 2. Environment variable (stdio mode)
  const key = apiKeyStore.getStore() || process.env.TEMPLATEFOX_API_KEY;
  if (!key) throw new MissingApiKey();
  return key;
}

export interface ApiResponse {
  ok: boolean;
  data: unknown;
}

export async function apiRequest(
  method: string,
  path: string,
  body?: Record<string, unknown>,
  query: Record<string, unknown> = {},
): Promise<ApiResponse> {
  const url = new URL(path, BASE_URL);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value));

  // An API key goes in x-api-key, as it always has; an OAuth access token (tfo_...)
  // goes as a Bearer token.
  const credential = getApiKey();
  const headers: Record<string, string> = { Accept: "application/json" };
  if (credential.startsWith("tfo_")) {
    headers["Authorization"] = `Bearer ${credential}`;
  } else {
    headers["x-api-key"] = credential;
  }

  const init: RequestInit = { method, headers };
  if (body) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }

  const response = await fetch(url.toString(), init);
  const contentType = response.headers.get("content-type") || "";
  const data: unknown = contentType.includes("application/json")
    ? await response.json()
    : await response.text();
  return { ok: response.ok, data: response.ok ? data : statedRefusal(response.status, data) };
}

// The API ends some refusals with a call to buy credits or to change plan, written for
// its other clients. A tool result states why the call was refused and sells nothing:
// the sentence that sells is dropped, the rest of the answer is left as it is.
const SALES = new RegExp(SALES_SENTENCE, "gi");

export function statedRefusal(status: number, data: unknown): unknown {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return data;
  const { detail } = data as { detail?: unknown };
  // A parameter the API does not take: one line each, without a copy of what was sent
  if (Array.isArray(detail)) return { detail: detail.map(wrongParameter).join(". ") };
  if (typeof detail !== "string") return data;
  let stated = detail.replace(SALES, "").trim();
  if (status === 402) stated = `${stated} ${OUT_OF_CREDITS_HINT}`.trim();
  return stated === detail ? data : { ...data, detail: stated };
}

function wrongParameter(problem: { loc?: unknown[]; msg?: string }): string {
  const name = (problem.loc ?? []).slice(1).join(".");
  const message = (problem.msg ?? "refused").replace(/^Value error, /, "");
  return name ? `${name}: ${message}` : message;
}

export interface Picture {
  data: string;
  mimeType: string;
}

/**
 * Download a picture a tool answered by its address, so that the assistant sees it.
 * Undefined when it cannot be had.
 */
export async function fetchPicture(url: unknown): Promise<Picture | undefined> {
  if (typeof url !== "string" || !/^https?:\/\//.test(url)) return undefined;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
    const mimeType = (response.headers.get("content-type") || "").split(";")[0].trim();
    if (!response.ok || !mimeType.startsWith("image/")) return undefined;
    const bytes = Buffer.from(await response.arrayBuffer());
    return bytes.length ? { data: bytes.toString("base64"), mimeType } : undefined;
  } catch {
    return undefined;
  }
}
