// Tests of the built MCP server, against a fake TemplateFox API on this machine.
// Run by `npm test` after `npm run build` (the CI job "MCP Server", and the publish
// workflow before a release). manifest.json is written next to this file by
// scripts/generate_mcp.py: the tools the server must list, and for each one a call and
// the request the API must receive for it.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import http from "node:http";
import { createServer as createNetServer } from "node:net";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const manifest = JSON.parse(readFileSync(join(HERE, "manifest.json"), "utf8"));

// The built server by default; another entry and node flags can be given.
const ENTRY = join(ROOT, process.env.MCP_TEST_ENTRY || "dist/index.js");
const NODE_ARGS = (process.env.MCP_TEST_NODE_ARGS || "").split(" ").filter(Boolean);

// The names a tool had until December 2026, and the route each one called. Written here by
// hand and never regenerated: these names stay callable. The last three were the tools of
// the hosted authoring agent, retired with it: they have no route (null), and a call to
// one of them says what to call instead.
const OLD_NAMES = {
  generate_pdf: ["POST", "/v1/pdf/create"],
  generate_pdf_async: ["POST", "/v1/pdf/create-async"],
  get_pdf_job_status: ["GET", "/v1/pdf/jobs/sample"],
  list_pdf_jobs: ["GET", "/v1/pdf/jobs"],
  list_templates: ["GET", "/v1/templates"],
  get_template_fields: ["GET", "/v1/templates/sample/fields"],
  get_account_info: ["GET", "/v1/account"],
  list_transactions: ["GET", "/v1/account/transactions"],
  generate_image: ["POST", "/v1/image/create"],
  get_template_layers: ["GET", "/v1/templates/sample/layers"],
  get_authoring_rules: ["GET", "/v1/templates/authoring-contract"],
  validate_template: ["POST", "/v1/templates/validate"],
  preview_template: ["POST", "/v1/templates/preview"],
  create_template: ["POST", "/v1/templates"],
  update_template_html: ["PUT", "/v1/templates/sample/content"],
  get_template_html: ["GET", "/v1/templates/sample/content"],
  author_template: null,
  revise_template: null,
  get_agent_job_status: null,
};
const RETIRED = ["author_template", "revise_template", "get_agent_job_status"];
// How many tools the server lists.
const LISTED = 76;

// What a client of before December 2026 sent: to a name that has a route, everything the
// route needs; to a retired one, everything it could send.
const OLD_CALLS = {
  generate_pdf: { template_id: "sample", data: { a: 1 }, export_type: "url" },
  generate_pdf_async: { template_id: "sample", data: { a: 1 }, export_type: "url", webhook_secret: "s".repeat(16) },
  get_pdf_job_status: { job_id: "sample" },
  list_pdf_jobs: { limit: 5, offset: 0, status: "pending" },
  list_templates: { kind: "pdf" },
  get_template_fields: { template_id: "sample" },
  get_account_info: {},
  list_transactions: { limit: 5, offset: 0 },
  generate_image: { template_id: "sample", modifications: [{ name: "title", text: "Hello" }], export_type: "url" },
  get_template_layers: { template_id: "sample" },
  get_authoring_rules: {},
  validate_template: { html: "<html></html>", preset: "og-image" },
  preview_template: { html: "<html></html>", preset: "og-image" },
  create_template: { name: "cover", html: "<html></html>", preset: "og-image" },
  update_template_html: { template_id: "sample", html: "<html></html>" },
  get_template_html: { template_id: "sample" },
  author_template: {
    instructions: "A cover for the blog",
    name: "blog-cover",
    preset: "og-image",
    width: 1200,
    height: 630,
    brand: { colors: ["#0C3C5F"], fonts: ["Inter"], asset_urls: ["https://example.test/logo.png"] },
  },
  revise_template: { template_id: "sample", feedback: "Make the title bigger" },
  get_agent_job_status: { job_id: "550e8400-e29b-41d4-a716-446655440000" },
};

const toolOf = (name) => manifest.tools.find((tool) => tool.name === name);

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

// --- The fake API -------------------------------------------------------------------

const api = { requests: [], pictures: ["1.png"], down: false, url: "", server: null };

function credentialOf(headers) {
  return headers["x-api-key"] || (headers.authorization || "").replace(/^Bearer /, "");
}

function answerApi(req, res, raw) {
  const url = new URL(req.url, "http://api.test");
  // Pictures of a preview: 1.png, 2.png... are small, heavy.png does not hold in an answer
  if (url.pathname.startsWith("/files/")) {
    res.writeHead(url.pathname.includes("gone") ? 404 : 200, { "content-type": "image/png" });
    res.end(url.pathname.includes("heavy") ? Buffer.alloc(800000, 1) : PNG);
    return;
  }
  api.requests.push({
    method: req.method,
    path: url.pathname,
    query: Object.fromEntries(url.searchParams),
    headers: req.headers,
    body: raw ? JSON.parse(raw) : null,
  });
  const json = (status, body, headers = {}) => {
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(JSON.stringify(body));
  };
  const credential = credentialOf(req.headers);
  if (api.down) return json(503, { detail: "down" });
  if (credential === "tfo_revoked") {
    return json(401, { detail: "The access token is invalid, expired or revoked" }, {
      "www-authenticate": 'Bearer error="invalid_token"',
    });
  }
  if (credential === "sk_broke") return json(402, { detail: "Insufficient credits." });
  // The two refusals of the API that end with a call to buy, word for word
  if (credential === "sk_out_of_credits") {
    return json(402, { detail: "Insufficient credits. Please purchase more credits to continue." });
  }
  if (credential === "sk_at_the_limit") {
    return json(403, {
      detail: "Template limit reached (5/5 on free). Upgrade your plan to create more templates.",
    });
  }
  // A parameter the API does not take, as FastAPI says it, with a copy of what was sent
  if (credential === "sk_wrong_parameter") {
    return json(422, {
      detail: [
        { type: "float_parsing", loc: ["body", "width"], msg: "Input should be a valid number", input: "wide" },
        { type: "value_error", loc: ["body", "margins", "top"], msg: "Value error, 200 mm at most", input: 300 },
      ],
    });
  }
  if (credential === "sk_refused") {
    return json(400, {
      detail: "The template breaks the authoring contract",
      errors: [{ rule: "no-flex-grid", message: "display:flex is not supported", element: "<div>" }],
    });
  }
  if (/^\/v1\/templates\/([^/]+\/)?preview$/.test(url.pathname)) {
    const images = api.pictures.map((name, index) => ({ sheet: index + 1, url: `${api.url}/files/${name}` }));
    return json(200, { url: images[0].url, sheet_count: images.length, images });
  }
  return json(200, { answered: `${req.method} ${url.pathname}` });
}

async function startApi() {
  api.server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => answerApi(req, res, raw));
  });
  api.server.listen(0, "127.0.0.1");
  await once(api.server, "listening");
  api.url = `http://127.0.0.1:${api.server.address().port}`;
}

// --- The MCP server, over HTTP ------------------------------------------------------

const mcp = { url: "", port: 0, child: null };

async function freePort() {
  const probe = createNetServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  probe.close();
  await once(probe, "close");
  return port;
}

// The token OpenAI gives in its submission portal; here, any text.
const OPENAI_CHALLENGE = "challenge-token-of-the-tests";

async function startServer(env = {}) {
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [...NODE_ARGS, ENTRY], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      TEMPLATEFOX_BASE_URL: api.url,
      TEMPLATEFOX_API_KEY: "",
      MCP_PUBLIC_URLS: `${url}/mcp https://mcp.example.test/mcp`,
      OPENAI_APPS_CHALLENGE: "",
      ...env,
    },
    stdio: ["ignore", "inherit", "inherit"],
  });
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      if ((await fetch(`${url}/health`)).ok) return { port, url, child };
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  child.kill();
  throw new Error("the MCP server did not start");
}

async function startMcp() {
  Object.assign(mcp, await startServer({ OPENAI_APPS_CHALLENGE: ` ${OPENAI_CHALLENGE}\n` }));
}

// One JSON-RPC request. The server answers in JSON or as one event of a stream.
async function rpc(method, params, headers = {}) {
  const response = await fetch(`${mcp.url}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const text = await response.text();
  let message = null;
  if ((response.headers.get("content-type") || "").includes("text/event-stream")) {
    const data = text.split("\n").filter((line) => line.startsWith("data: ")).pop();
    message = data ? JSON.parse(data.slice(6)) : null;
  } else if (text) {
    message = JSON.parse(text);
  }
  return { status: response.status, headers: response.headers, message };
}

const withKey = { authorization: "Bearer sk_test" };

function callTool(name, args, headers = withKey) {
  return rpc("tools/call", { name, arguments: args }, headers);
}

// A GET with a Host header of our choice, which fetch does not let us set.
function getAs(host, path) {
  return new Promise((resolve, reject) => {
    const request = http.request(
      { host: "127.0.0.1", port: mcp.port, path, headers: { host } },
      (response) => {
        let raw = "";
        response.on("data", (chunk) => (raw += chunk));
        response.on("end", () => resolve({ status: response.statusCode, body: JSON.parse(raw) }));
      },
    );
    request.on("error", reject);
    request.end();
  });
}

before(async () => {
  await startApi();
  await startMcp();
});

after(() => {
  mcp.child?.kill();
  api.server?.close();
});

// --- Who may come in ------------------------------------------------------------------

test("without a credential: 401, and where to learn how to connect", async () => {
  const { status, headers, message } = await rpc("tools/list", {});
  assert.equal(status, 401);
  assert.equal(
    headers.get("www-authenticate"),
    `Bearer resource_metadata="${mcp.url}/.well-known/oauth-protected-resource/mcp"`,
  );
  assert.equal(message.error.code, -32001);
});

test("the discovery document names this server and the authorization server", async () => {
  for (const path of ["/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource"]) {
    const response = await fetch(mcp.url + path);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      resource: `${mcp.url}/mcp`,
      authorization_servers: [api.url],
      scopes_supported: ["api", "offline_access"],
      bearer_methods_supported: ["header"],
      resource_name: manifest.server.title,
    });
  }
});

test("a request is answered for the address it came to, an unknown host for the first one", async () => {
  const path = "/.well-known/oauth-protected-resource/mcp";
  assert.equal((await getAs("mcp.example.test", path)).body.resource, "https://mcp.example.test/mcp");
  assert.equal((await getAs("elsewhere.test", path)).body.resource, `${mcp.url}/mcp`);
});

test("an API key as a Bearer token goes to the API in x-api-key, unchecked", async () => {
  api.requests.length = 0;
  const { status, message } = await callTool("accountGet", {}, { authorization: "Bearer sk_bearer" });
  assert.equal(status, 200);
  assert.equal(message.result.isError, false);
  assert.equal(api.requests.length, 1);
  assert.equal(api.requests[0].headers["x-api-key"], "sk_bearer");
  assert.equal(api.requests[0].headers.authorization, undefined);
});

test("an API key in x-api-key goes to the API in x-api-key, unchecked", async () => {
  api.requests.length = 0;
  const { status, message } = await callTool("accountGet", {}, { "x-api-key": "sk_header" });
  assert.equal(status, 200);
  assert.equal(message.result.isError, false);
  assert.equal(api.requests.length, 1);
  assert.equal(api.requests[0].headers["x-api-key"], "sk_header");
});

test("an OAuth access token is checked once, then goes to the API as a Bearer token", async () => {
  api.requests.length = 0;
  const headers = { authorization: "Bearer tfo_good" };
  const first = await callTool("templateList", {}, headers);
  assert.equal(first.status, 200);
  assert.equal(first.message.result.isError, false);
  assert.deepEqual(api.requests.map((r) => `${r.method} ${r.path}`), ["GET /v1/account", "GET /v1/templates"]);
  for (const request of api.requests) {
    assert.equal(request.headers.authorization, "Bearer tfo_good");
    assert.equal(request.headers["x-api-key"], undefined);
  }
  await callTool("templateList", {}, headers);
  assert.equal(api.requests.length, 3, "the verdict is kept for the next request");
});

test("an OAuth access token in x-api-key is taken as well", async () => {
  const { status, message } = await callTool("templateList", {}, { "x-api-key": "tfo_good" });
  assert.equal(status, 200);
  assert.equal(message.result.isError, false);
});

test("a revoked or expired access token: 401 invalid_token, on any request", async () => {
  api.requests.length = 0;
  const { status, headers } = await rpc("tools/list", {}, { authorization: "Bearer tfo_revoked" });
  assert.equal(status, 401);
  const challenge = headers.get("www-authenticate");
  assert.match(challenge, /^Bearer error="invalid_token", error_description="[^"]+", resource_metadata="/);
  assert.ok(challenge.endsWith(`resource_metadata="${mcp.url}/.well-known/oauth-protected-resource/mcp"`));
  assert.deepEqual(api.requests.map((r) => r.path), ["/v1/account"]);
});

test("the API does not answer: 503, and no verdict on the token", async () => {
  api.down = true;
  try {
    const { status, headers } = await rpc("tools/list", {}, { authorization: "Bearer tfo_later" });
    assert.equal(status, 503);
    assert.equal(headers.get("retry-after"), "5");
  } finally {
    api.down = false;
  }
  const { status } = await rpc("tools/list", {}, { authorization: "Bearer tfo_later" });
  assert.equal(status, 200);
});

// --- What the server says of itself -----------------------------------------------------

test("initialize sends the instructions, the name and the version of the package", async () => {
  const { status, message } = await rpc(
    "initialize",
    { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } },
    withKey,
  );
  assert.equal(status, 200);
  assert.equal(message.result.instructions, manifest.instructions);
  assert.equal(message.result.serverInfo.name, manifest.server.name);
  assert.equal(message.result.serverInfo.title, manifest.server.title);
  const { version } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  assert.equal(message.result.serverInfo.version, version);
});

test("tools/list: the tools of the manifest, and nothing of the routes behind them", async () => {
  const { message } = await rpc("tools/list", {}, withKey);
  assert.equal(message.result.tools.length, LISTED);
  assert.deepEqual(
    message.result.tools,
    manifest.tools.map(({ name, title, description, inputSchema, annotations }) => ({
      name, title, description, inputSchema, annotations,
    })),
  );
  // An OAuth connection is given the same list as a key
  const withToken = await rpc("tools/list", {}, { authorization: "Bearer tfo_good" });
  assert.deepEqual(withToken.message.result.tools, message.result.tools);
});

// --- What each tool does ----------------------------------------------------------------

/** The path of a request, with the values of a call written in it. */
const pathOf = (tool) =>
  tool.request.path.replace(/\{(\w+)\}/g, (_, name) => encodeURIComponent(tool.path[name]));

test("each tool calls its route with the arguments it was given", async () => {
  for (const tool of manifest.tools) {
    api.requests.length = 0;
    const { message } = await callTool(tool.name, tool.arguments);
    assert.equal(message.result.isError, false, `${tool.name}: ${message.result.content[0].text}`);
    assert.equal(api.requests.length, 1, tool.name);
    const [request] = api.requests;
    assert.equal(request.method, tool.request.method, tool.name);
    assert.equal(request.path, pathOf(tool), tool.name);
    assert.deepEqual(request.query, tool.request.query, tool.name);
    assert.deepEqual(request.body, tool.request.body, tool.name);
    if (tool.pictures) continue;
    assert.equal(message.result.content.length, 1, tool.name);
    // Compact JSON: an answer is read by a model, at each call
    assert.equal(
      message.result.content[0].text,
      JSON.stringify({ answered: `${tool.request.method} ${pathOf(tool)}` }),
      tool.name,
    );
  }
});

test("a page that is not given is the first one, a page that is given is that one", async () => {
  api.requests.length = 0;
  await callTool("sectionList", { template_id: "sample" });
  await callTool("sectionList", { template_id: "sample", page: 3 });
  await callTool("sectionList", { template_id: "sample", page: null });
  assert.deepEqual(api.requests.map((request) => request.path), [
    "/v1/templates/sample/pages/1/sections",
    "/v1/templates/sample/pages/3/sections",
    "/v1/templates/sample/pages/1/sections",
  ]);
});

// What a client sends is not always what its model meant.
test("the history of the credits is short when nothing is said of its length", async () => {
  const asked = async (args) => {
    api.requests.length = 0;
    await callTool("transactionList", args);
    return api.requests.at(-1).query;
  };
  assert.deepEqual(await asked({}), { limit: "20" });
  assert.deepEqual(await asked({ limit: 200, offset: 20 }), { limit: "200", offset: "20" });
  assert.equal(toolOf("transactionList").inputSchema.properties.limit.default, 20);
});

test("null is what was not given, and an object sent as text is that object", async () => {
  api.requests.length = 0;
  await callTool("sampleDataSet", { template_id: "sample", data: '{"client":{"name":"Ada"}}' });
  await callTool("textUpdate", { template_id: "sample", element_id: "title", text: "[1]", color: null });
  assert.deepEqual(api.requests.map((request) => request.body), [
    { data: { client: { name: "Ada" } } },
    { text: "[1]" },
  ]);
});

test("a letter written as its code is that letter, anywhere in the call", async () => {
  api.requests.length = 0;
  await callTool("textUpdate", { template_id: "sample", element_id: "title", text: "Dur\\u00e9e \\u20AC \\ud83e\\udd8a" });
  await callTool("sampleDataSet", { template_id: "sample", data: { items: [{ name: "caf\\u00e9", kept: "\\u0022 \\u12" }] } });
  assert.deepEqual(api.requests.map((request) => request.body), [
    { text: "Durée € 🦊" },
    { data: { items: [{ name: "café", kept: "\\u0022 \\u12" }] } },
  ]);
});

test("an empty text takes the tag off a version; a tag that is not given stays", async () => {
  api.requests.length = 0;
  await callTool("versionUpdate", { template_id: "sample", version_number: 2, tag: "", description: null });
  assert.deepEqual(api.requests[0].body, { tag: null });
});

test("a parameter that does not exist, or that is missing: said before the API is asked", async () => {
  api.requests.length = 0;
  const wrong = await callTool("textCreate", { template_id: "sample", text: "Hello", colour: "#ff0000" });
  assert.equal(wrong.message.result.isError, true);
  assert.match(wrong.message.result.content[0].text, /^textCreate does not take colour\. It takes template_id, page, .*\bcolor\b.* Nothing was done\.$/);
  const short = await callTool("elementGet", { template_id: "sample", element_id: "" });
  assert.equal(short.message.result.isError, true);
  assert.equal(short.message.result.content[0].text, "elementGet needs element_id. Nothing was done.");
  // What the route takes and the tool does not offer is no parameter of the tool
  const hidden = await callTool("pdfGenerate", { template_id: "sample", data: {}, export_type: "binary" });
  assert.match(hidden.message.result.content[0].text, /^pdfGenerate does not take export_type\./);
  assert.equal(api.requests.length, 0);
});

test("an id that would change the address reaches nothing", async () => {
  const calls = [
    ["versionDelete", { template_id: "sample", version_number: ".." }],
    ["sectionDelete", { template_id: "sample", section_id: ".." }],
    ["sectionDelete", { template_id: "sample", section_id: "." }],
    ["templateDelete", { template_id: "sample/pages/1" }],
    ["get_template_html", { template_id: ".." }],
  ];
  for (const [name, given] of calls) {
    api.requests.length = 0;
    const { result } = (await callTool(name, given)).message;
    assert.equal(result.isError, true, name);
    assert.match(result.content[0].text, /takes an id for \w+, as the tools give it\. Nothing was done\.$/);
    assert.equal(api.requests.length, 0, name);
  }
});

test("a name the server never had is refused", async () => {
  api.requests.length = 0;
  for (const name of ["delete_template", "toString", "__proto__"]) {
    const { message } = await callTool(name, { template_id: "sample" });
    assert.equal(message.result.isError, true, name);
    assert.equal(message.result.content[0].text, `There is no tool named ${name}. Nothing was done.`);
  }
  assert.equal(api.requests.length, 0);
});

// --- The names of before ----------------------------------------------------------------

test("the names of before December 2026 are not listed, and nothing the server says names them", async () => {
  assert.deepEqual(Object.keys({ ...manifest.oldNames, ...manifest.retiredNames }), Object.keys(OLD_NAMES));
  const { message } = await rpc("tools/list", {}, withKey);
  const said = manifest.instructions + JSON.stringify(message.result.tools);
  for (const name of Object.keys(OLD_NAMES)) assert.equal(said.includes(name), false, name);
  assert.equal(/\bagent\b/i.test(said), false);
});

test("an old name calls the route it always called, with all it was given", async () => {
  for (const [name, route] of Object.entries(OLD_NAMES)) {
    if (!route) continue;
    api.requests.length = 0;
    const { message } = await callTool(name, OLD_CALLS[name]);
    assert.equal(message.result.isError, false, name);
    assert.equal(message.result.content[0].type, "text", name);
    const [request] = api.requests;
    assert.equal(`${request.method} ${request.path}`, route.join(" "), name);
    const { template_id, job_id, ...rest } = OLD_CALLS[name];
    const sent = request.method === "GET" ? request.query : request.body;
    for (const [key, value] of Object.entries(rest)) {
      assert.deepEqual(sent[key], request.method === "GET" ? String(value) : value, `${name}.${key}`);
    }
  }
  // It ignores what it does not know, as it did
  const { message } = await callTool("list_templates", { anything: true });
  assert.equal(message.result.isError, false);
});

test("a retired name says what to call instead, whatever it is sent, and reaches nothing", async () => {
  const listed = new Set(manifest.tools.map((tool) => tool.name));
  api.down = true;
  try {
    for (const name of RETIRED) {
      const answer = manifest.retiredNames[name];
      assert.ok(answer.startsWith(`${name} was retired`) && answer.includes("no credit was spent"), name);
      const named = answer.match(/\b[a-z]+(?:[A-Z][a-z]+)+\b/g);
      for (const tool of named) if (tool !== "TemplateFox") assert.ok(listed.has(tool), `${name} sends to ${tool}`);
      for (const args of [{}, undefined, { anything: ["at", "all"] }, OLD_CALLS[name]]) {
        for (const headers of [withKey, { "x-api-key": "sk_broke" }]) {
          api.requests.length = 0;
          const { status, message } = await callTool(name, args, headers);
          assert.equal(status, 200, name);
          // Marked as an error, so that the assistant reads it and does not wait for a job
          assert.deepEqual(message.result, { content: [{ type: "text", text: answer }], isError: true }, name);
          assert.equal(api.requests.length, 0, name);
        }
      }
    }
  } finally {
    api.down = false;
  }
});

// --- What a refusal says ------------------------------------------------------------------

test("an error of the API comes back as it is, marked as an error", async () => {
  const { status, message } = await callTool("htmlCheck", { html: "<html></html>" }, { "x-api-key": "sk_refused" });
  assert.equal(status, 200);
  assert.equal(message.result.isError, true);
  assert.deepEqual(JSON.parse(message.result.content[0].text), {
    detail: "The template breaks the authoring contract",
    errors: [{ rule: "no-flex-grid", message: "display:flex is not supported", element: "<div>" }],
  });
});

test("a parameter the API does not take: its name and why, without a copy of what was sent", async () => {
  const { message } = await callTool(
    "pageUpdate", { template_id: "sample", width: "wide" }, { "x-api-key": "sk_wrong_parameter" });
  assert.equal(message.result.isError, true);
  assert.deepEqual(JSON.parse(message.result.content[0].text), {
    detail: "width: Input should be a valid number. margins.top: 200 mm at most",
  });
});

test("the API is not there: a read can be tried again, a change is to be checked first", async () => {
  const child = await startServer({ TEMPLATEFOX_BASE_URL: "http://127.0.0.1:9" });
  const { url } = mcp;
  mcp.url = child.url;
  try {
    const read = await callTool("templateList", {});
    assert.equal(read.message.result.content[0].text, "The TemplateFox API did not answer. Try again in a minute.");
    const change = await callTool("textUpdate", { template_id: "sample", element_id: "title", text: "Hello" });
    assert.equal(change.message.result.isError, true);
    assert.match(change.message.result.content[0].text, /the change may have been made: read what is there/);
  } finally {
    mcp.url = url;
    child.child.kill();
  }
});

// A tool result states why the call was refused and sells nothing: the directories of
// ChatGPT and of Claude refuse a result that promotes a purchase.
test("out of credits: the refusal says so and where the balance is, without a call to buy", async () => {
  for (const key of ["sk_broke", "sk_out_of_credits"]) {
    const { message } = await callTool("imageGenerate", { template_id: "sample" }, { "x-api-key": key });
    assert.equal(message.result.isError, true, key);
    assert.deepEqual(JSON.parse(message.result.content[0].text), {
      detail: "Insufficient credits. accountGet gives the credits the team has left.",
    }, key);
  }
});

test("at the template limit of the plan: the refusal gives the count, without a call to upgrade", async () => {
  const { message } = await callTool(
    "templateCreate",
    { name: "cover" },
    { "x-api-key": "sk_at_the_limit" },
  );
  assert.equal(message.result.isError, true);
  assert.deepEqual(JSON.parse(message.result.content[0].text), {
    detail: "Template limit reached (5/5 on free).",
  });
});

// --- The pictures ---------------------------------------------------------------------------

test("a preview shows its pictures after their addresses, one per sheet", async () => {
  api.pictures = ["1.png", "2.png", "3.png"];
  for (const name of ["templatePreview", "htmlPreview"]) {
    const tool = toolOf(name);
    assert.equal(tool.pictures, true);
    const { message } = await callTool(name, tool.arguments);
    const [text, ...pictures] = message.result.content;
    assert.equal(JSON.parse(text.text).images.length, 3);
    assert.deepEqual(pictures, Array(3).fill({ type: "image", data: PNG.toString("base64"), mimeType: "image/png" }));
  }
});

test("a picture that does not hold in the answer, or that is gone, is said", async () => {
  api.pictures = ["1.png", "heavy.png", "3.png", "gone.png"];
  const { message } = await callTool("templatePreview", { template_id: "sample" });
  assert.equal(message.result.isError, false);
  assert.deepEqual(message.result.content.map((part) => part.type), ["text", "image", "image", "text"]);
  assert.equal(message.result.content[3].text, "Not shown here: sheet 2, 4. The url of each one opens it.");
  assert.ok(JSON.stringify(message).length < 1_000_000);
  api.pictures = ["1.png"];
});

test("a template of 300 kB goes through", async () => {
  api.requests.length = 0;
  const html = "<html>" + "x".repeat(300000) + "</html>";
  const { status, message } = await callTool("htmlCheck", { html });
  assert.equal(status, 200);
  assert.equal(message.result.isError, false);
  assert.equal(api.requests[0].body.html.length, html.length);
});

// --- The proof OpenAI asks of the host ----------------------------------------------------

test("the domain challenge of OpenAI: the token alone, as plain text, without a credential", async () => {
  const response = await fetch(`${mcp.url}/.well-known/openai-apps-challenge`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /^text\/plain/);
  assert.equal(await response.text(), OPENAI_CHALLENGE);
});

test("without OPENAI_APPS_CHALLENGE the server has no such page", async () => {
  const other = await startServer();
  try {
    const response = await fetch(`${other.url}/.well-known/openai-apps-challenge`);
    assert.equal(response.status, 404);
    assert.equal((await response.text()).includes(OPENAI_CHALLENGE), false);
  } finally {
    other.child.kill();
  }
});

// --- The npm package, over stdio, with a key in the environment ----------------------------

test("stdio: the key of TEMPLATEFOX_API_KEY goes to the API in x-api-key", async () => {
  api.requests.length = 0;
  const child = spawn(process.execPath, [...NODE_ARGS, ENTRY], {
    cwd: ROOT,
    env: { ...process.env, PORT: "", TEMPLATEFOX_BASE_URL: api.url, TEMPLATEFOX_API_KEY: "sk_stdio" },
    stdio: ["pipe", "pipe", "inherit"],
  });
  try {
    const answers = new Map();
    let buffer = "";
    let wake = () => {};
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, end).trim();
        buffer = buffer.slice(end + 1);
        if (line) {
          const message = JSON.parse(line);
          if (message.id !== undefined) answers.set(message.id, message);
        }
      }
      wake();
    });
    const send = (message) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
    const answerTo = async (id) => {
      const deadline = Date.now() + 15000;
      while (!answers.has(id)) {
        if (Date.now() > deadline) throw new Error(`no answer to request ${id} over stdio`);
        await new Promise((resolve) => {
          wake = resolve;
          setTimeout(resolve, 200);
        });
      }
      return answers.get(id);
    };

    send({
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } },
    });
    const initialized = await answerTo(1);
    assert.equal(initialized.result.instructions, manifest.instructions);
    send({ method: "notifications/initialized" });

    send({ id: 2, method: "tools/list", params: {} });
    const listed = (await answerTo(2)).result.tools.map((tool) => tool.name);
    assert.deepEqual(listed, manifest.tools.map((tool) => tool.name));
    send({ id: 3, method: "tools/call", params: { name: "accountGet", arguments: {} } });
    const called = await answerTo(3);
    assert.equal(called.result.isError, false);
    assert.equal(api.requests.length, 1);
    assert.equal(api.requests[0].path, "/v1/account");
    assert.equal(api.requests[0].headers["x-api-key"], "sk_stdio");

    // The package too answers to the names of before
    send({ id: 4, method: "tools/call", params: { name: "get_account_info", arguments: {} } });
    assert.equal((await answerTo(4)).result.isError, false);
    send({ id: 5, method: "tools/call", params: { name: "author_template", arguments: {} } });
    assert.equal((await answerTo(5)).result.content[0].text, manifest.retiredNames.author_template);
    assert.equal(api.requests.length, 2, "a retired name sent a request to the API");
  } finally {
    child.kill();
  }
});

test("stdio without a key: the call says which one is missing", async () => {
  const child = spawn(process.execPath, [...NODE_ARGS, ENTRY], {
    cwd: ROOT,
    env: { ...process.env, PORT: "", TEMPLATEFOX_BASE_URL: api.url, TEMPLATEFOX_API_KEY: "" },
    stdio: ["pipe", "pipe", "inherit"],
  });
  try {
    child.stdin.write(
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "accountGet" } }) + "\n");
    const [line] = await once(child.stdout, "data");
    const { result } = JSON.parse(line);
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /^TEMPLATEFOX_API_KEY is required\./);
  } finally {
    child.kill();
  }
});
