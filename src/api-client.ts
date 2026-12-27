import { AsyncLocalStorage } from "node:async_hooks";

export const BASE_URL = process.env.TEMPLATEFOX_BASE_URL || "https://api.templatefox.com";

const apiKeyStore = new AsyncLocalStorage<string>();

/**
 * Run a function with a specific API key (or OAuth access token) in context.
 * Used by HTTP transport to pass per-request credentials.
 */
export function runWithApiKey<T>(apiKey: string, fn: () => T): T {
  return apiKeyStore.run(apiKey, fn);
}

function getApiKey(): string {
  // 1. Per-request key from HTTP transport (AsyncLocalStorage)
  const contextKey = apiKeyStore.getStore();
  if (contextKey) return contextKey;

  // 2. Environment variable (stdio mode)
  const key = process.env.TEMPLATEFOX_API_KEY;
  if (!key) {
    throw new Error(
      "TEMPLATEFOX_API_KEY is required. " +
      "Set it as an environment variable or pass it via the Authorization header. " +
      "Get your API key at https://app.templatefox.com/dashboard/api"
    );
  }
  return key;
}

interface ApiResponse {
  ok: boolean;
  status: number;
  data: unknown;
}

export async function apiRequest(
  method: string,
  path: string,
  body?: Record<string, unknown>,
  query?: Record<string, string | number | undefined>,
): Promise<ApiResponse> {
  const url = new URL(path, BASE_URL);

  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null) {
        url.searchParams.set(key, String(value));
      }
    }
  }

  // An API key goes in x-api-key, as it always has; an OAuth access token (tfo_...)
  // goes as a Bearer token.
  const credential = getApiKey();
  const headers: Record<string, string> = { "Accept": "application/json" };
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

  let data: unknown;
  const contentType = response.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    data = await response.json();
  } else {
    data = await response.text();
  }

  return {
    ok: response.ok,
    status: response.status,
    data: response.ok ? data : statedRefusal(response.status, data),
  };
}

// The API ends some refusals with a call to buy credits or to change plan, written for
// its other clients. A tool result states why the call was refused and sells nothing:
// the sentence that sells is dropped, the rest of the answer is left as it is.
const SALES_SENTENCE = new RegExp("\\s*(?:Please (?:purchase|upgrade|buy|subscribe)|Upgrade your plan)[^.]*\\.", "gi");
const OUT_OF_CREDITS_HINT = "get_account_info gives the credits the team has left.";

export function statedRefusal(status: number, data: unknown): unknown {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return data;
  const detail = (data as { detail?: unknown }).detail;
  if (typeof detail !== "string") return data;
  let stated = detail.replace(SALES_SENTENCE, "").trim();
  if (status === 402) stated = `${stated} ${OUT_OF_CREDITS_HINT}`.trim();
  return stated === detail ? data : { ...data, detail: stated };
}

export interface ImageContent {
  data: string;
  mimeType: string;
}

/**
 * Download an image a tool answered by its URL, so that the assistant sees the image
 * and not only its address. Undefined when it cannot be had, or is too big to send back.
 */
export async function fetchImage(url: unknown, maxBytes = 900000): Promise<ImageContent | undefined> {
  if (typeof url !== "string" || !/^https?:\/\//.test(url)) return undefined;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) return undefined;
    const mimeType = (response.headers.get("content-type") || "").split(";")[0].trim();
    if (!mimeType.startsWith("image/")) return undefined;
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length === 0 || bytes.length > maxBytes) return undefined;
    return { data: bytes.toString("base64"), mimeType };
  } catch {
    return undefined;
  }
}
