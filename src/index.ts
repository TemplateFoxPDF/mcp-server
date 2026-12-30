#!/usr/bin/env node
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Request, Response } from "express";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { BASE_URL, runWithApiKey } from "./api-client.js";
import { ENDPOINTS, INSTRUCTIONS, SERVER_NAME, SERVER_TITLE } from "./generated.js";
import { callTool, listedTools } from "./tools.js";

const SERVER_VERSION: string = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
).version;

// The tools and their parameters come from the API as JSON Schema (generated.ts): they
// are given as they are, so this is the server of the SDK that takes them so.
function createServer(): Server {
  const server = new Server(
    { name: SERVER_NAME, title: SERVER_TITLE, version: SERVER_VERSION },
    { capabilities: { tools: {} }, instructions: INSTRUCTIONS },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: listedTools }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => callTool(params.name, params.arguments));
  return server;
}

const port = process.env.PORT ? parseInt(process.env.PORT, 10) : undefined;

if (port) {
  // HTTP mode: Streamable HTTP transport (stateless, for Cloud Run / remote)
  const express = (await import("express")).default;
  const cors = (await import("cors")).default;

  // The addresses this server is reached at, the one we give out first. A request is
  // answered for the address it came to; an unknown host gets the first one.
  const announced = process.env.MCP_PUBLIC_URLS?.trim();
  const PUBLIC_URLS = (announced ? announced.split(/\s+/) : ENDPOINTS).map((value) => new URL(value));
  // The OAuth authorization server is the TemplateFox API.
  const ISSUER = (process.env.OAUTH_ISSUER || BASE_URL).replace(/\/+$/, "");
  const WELL_KNOWN = "/.well-known/oauth-protected-resource";
  const ACCESS_TOKEN_PREFIX = "tfo_";

  const publicUrl = (host: string | undefined): URL =>
    PUBLIC_URLS.find((url) => url.host === (host || "").toLowerCase()) ?? PUBLIC_URLS[0];

  const resourceMetadataUrl = (host: string | undefined): string => {
    const url = publicUrl(host);
    return url.origin + WELL_KNOWN + (url.pathname === "/" ? "" : url.pathname);
  };

  // RFC 6750 § 3 and RFC 9728 § 5.1: the 401 tells a client where to learn how to connect.
  const challenge = (host: string | undefined, error?: string, description?: string): string => {
    const parts: string[] = [];
    if (error) parts.push(`error="${error}"`);
    if (description) parts.push(`error_description="${description}"`);
    parts.push(`resource_metadata="${resourceMetadataUrl(host)}"`);
    return "Bearer " + parts.join(", ");
  };

  // An OAuth access token is opaque: only the API can tell whether it is still good.
  // It is asked once per token and per 30 seconds, so that an expired or revoked token
  // gets the 401 that makes the client renew it, on any request and not only on a tool call.
  const verdicts = new Map<string, { valid: boolean; until: number }>();

  const checkAccessToken = async (token: string): Promise<"valid" | "invalid" | "unavailable"> => {
    const key = createHash("sha256").update(token).digest("hex");
    const known = verdicts.get(key);
    if (known && known.until > Date.now()) return known.valid ? "valid" : "invalid";

    let status: number;
    try {
      const response = await fetch(new URL("/v1/account", BASE_URL).toString(), {
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
        signal: AbortSignal.timeout(10000),
      });
      status = response.status;
      await response.text();
    } catch {
      return "unavailable";
    }
    if (status >= 500) return "unavailable";

    const valid = status !== 401;
    if (verdicts.size >= 5000) verdicts.clear();
    verdicts.set(key, { valid, until: Date.now() + (valid ? 30000 : 5000) });
    return valid ? "valid" : "invalid";
  };

  const app = express();
  app.use(cors({ exposedHeaders: ["WWW-Authenticate", "Mcp-Session-Id"] }));
  // A template is sent whole in a tool call: the default limit of 100 kB is too short.
  app.use(express.json({ limit: "2mb" }));

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", version: SERVER_VERSION });
  });

  // RFC 9728: the document a client reads to find the authorization server.
  const resourceMetadata = (req: Request, res: Response): void => {
    res.set("Cache-Control", "public, max-age=3600");
    res.json({
      resource: publicUrl(req.headers.host).href,
      authorization_servers: [ISSUER],
      scopes_supported: ["api", "offline_access"],
      bearer_methods_supported: ["header"],
      resource_name: SERVER_TITLE,
    });
  };
  app.get(WELL_KNOWN, resourceMetadata);
  app.get(`${WELL_KNOWN}/mcp`, resourceMetadata);

  // Before it reviews a plugin, OpenAI checks that its publisher holds the host of the
  // MCP server: it reads here, as plain text, the token its submission portal gave
  // (developers.openai.com/plugins/deploy/submission, "Domain verification details").
  // The token is public once served. Without OPENAI_APPS_CHALLENGE there is no such page.
  app.get("/.well-known/openai-apps-challenge", (_req, res) => {
    const token = (process.env.OPENAI_APPS_CHALLENGE || "").trim();
    if (!token) {
      res.status(404).type("text/plain").send("Not found");
      return;
    }
    res.set("Cache-Control", "no-store").type("text/plain").send(token);
  });

  app.post("/mcp", async (req, res) => {
    // Extract the API key or the OAuth access token from Authorization or x-api-key
    const authHeader = req.headers.authorization;
    const apiKey = authHeader?.startsWith("Bearer ")
      ? authHeader.slice(7)
      : (req.headers["x-api-key"] as string | undefined);

    if (!apiKey) {
      res
        .status(401)
        .set("WWW-Authenticate", challenge(req.headers.host))
        .json({
          jsonrpc: "2.0",
          error: {
            code: -32001,
            message:
              "Authentication required. Connect with OAuth, or pass an API key via Authorization: Bearer <key> or x-api-key header.",
          },
          id: null,
        });
      return;
    }

    if (apiKey.startsWith(ACCESS_TOKEN_PREFIX)) {
      const verdict = await checkAccessToken(apiKey);
      if (verdict === "invalid") {
        const description = "The access token is invalid, expired or revoked";
        res
          .status(401)
          .set("WWW-Authenticate", challenge(req.headers.host, "invalid_token", description))
          .json({
            jsonrpc: "2.0",
            error: { code: -32001, message: description },
            id: null,
          });
        return;
      }
      if (verdict === "unavailable") {
        res
          .status(503)
          .set("Retry-After", "5")
          .json({
            jsonrpc: "2.0",
            error: { code: -32603, message: "The TemplateFox API is not answering. Try again." },
            id: null,
          });
        return;
      }
    }

    try {
      const server = createServer();
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
      });
      await server.connect(transport);
      await runWithApiKey(apiKey, () => transport.handleRequest(req, res, req.body));
      res.on("close", () => {
        transport.close();
        server.close();
      });
    } catch (error) {
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal server error" },
          id: null,
        });
      }
    }
  });

  app.get("/mcp", (_req, res) => {
    res.status(405).json({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Method not allowed. Use POST for MCP requests." },
      id: null,
    });
  });

  app.delete("/mcp", (_req, res) => {
    res.status(405).json({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Method not allowed. Sessions are not supported." },
      id: null,
    });
  });

  app.listen(port, "0.0.0.0", () => {
    console.error(`TemplateFox MCP server (HTTP) listening on http://0.0.0.0:${port}/mcp`);
  });
} else {
  // stdio mode: default for npx / local usage
  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
