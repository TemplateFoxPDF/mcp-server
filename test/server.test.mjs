// Tests of the built MCP server, against a fake TemplateFox API on this machine.
// Run by `npm test` after `npm run build` (the CI job "MCP Server", and the publish
// workflow before a release). manifest.json is written next to this file by
// scripts/generate_mcp.py: the tools the server must list, and for each one a call and
// the request the API must receive for it; and the names it no longer lists, each with
// the answer it gives.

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

// The 13 tools listed before December 2026, and the route each one called. This list
// is written here by hand and never regenerated: these names stay callable. Ten call
// the route they always called. The three of the hosted authoring agent were retired
// with it (decision of 2026-12-27, sub-plan 14 phase 8): their routes left the API, so
// they have none here (null), and a call to one of them says what to call instead.
const NAMES_OF_2026_12 = {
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
  author_template: null,
  revise_template: null,
  get_agent_job_status: null,
};

// The three of them that are no longer listed: the tools of the hosted authoring agent.
// Written by hand as well: a name leaves the list on purpose, never by a regeneration.
const NO_LONGER_LISTED = ["author_template", "revise_template", "get_agent_job_status"];
// How many tools the server lists.
const LISTED = 16;

// What a client of before December 2026 sent to each of the three, with everything it
// could send. Written by hand: the server no longer knows these parameters.
const OLD_CALLS = {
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
// The four tools every one of their answers names: the way to write a template now.
const WRITE_IT_YOURSELF = ["get_authoring_rules", "validate_template", "preview_template", "create_template"];

// A call a client made before December 2026 to a name that is still listed.
const callOf = (name) => manifest.tools.find((candidate) => candidate.name === name);
// What a retired name answers.
const retired = (name) => manifest.unlisted.find((candidate) => candidate.name === name);
// The requests a tool made to the API: the check of an OAuth token is not one of them.
const toolRequests = () => api.requests.filter((request) => request.path !== "/v1/account");

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

// --- The fake API -------------------------------------------------------------------

const api = { requests: [], down: false, url: "", server: null };

function credentialOf(headers) {
  return headers["x-api-key"] || (headers.authorization || "").replace(/^Bearer /, "");
}

function answerApi(req, res, raw) {
  const url = new URL(req.url, "http://api.test");
  if (url.pathname === "/files/preview.png") {
    res.writeHead(200, { "content-type": "image/png" });
    res.end(PNG);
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
  if (credential === "sk_refused") {
    return json(400, {
      detail: "The template breaks the authoring contract",
      errors: [{ rule: "no-flex-grid", message: "display:flex is not supported", element: "<div>" }],
    });
  }
  if (url.pathname === "/v1/templates/preview") {
    return json(200, { url: `${api.url}/files/preview.png`, expires_in: 3600, width: 1, height: 1 });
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
  const { status, message } = await callTool("get_account_info", {}, { authorization: "Bearer sk_bearer" });
  assert.equal(status, 200);
  assert.equal(message.result.isError, false);
  assert.equal(api.requests.length, 1);
  assert.equal(api.requests[0].headers["x-api-key"], "sk_bearer");
  assert.equal(api.requests[0].headers.authorization, undefined);
});

test("an API key in x-api-key goes to the API in x-api-key, unchecked", async () => {
  api.requests.length = 0;
  const { status, message } = await callTool("get_account_info", {}, { "x-api-key": "sk_header" });
  assert.equal(status, 200);
  assert.equal(message.result.isError, false);
  assert.equal(api.requests.length, 1);
  assert.equal(api.requests[0].headers["x-api-key"], "sk_header");
});

test("an OAuth access token is checked once, then goes to the API as a Bearer token", async () => {
  api.requests.length = 0;
  const headers = { authorization: "Bearer tfo_good" };
  const first = await callTool("list_templates", {}, headers);
  assert.equal(first.status, 200);
  assert.equal(first.message.result.isError, false);
  assert.deepEqual(api.requests.map((r) => `${r.method} ${r.path}`), ["GET /v1/account", "GET /v1/templates"]);
  for (const request of api.requests) {
    assert.equal(request.headers.authorization, "Bearer tfo_good");
    assert.equal(request.headers["x-api-key"], undefined);
  }
  await callTool("list_templates", {}, headers);
  assert.equal(api.requests.length, 3, "the verdict is kept for the next request");
});

test("an OAuth access token in x-api-key is taken as well", async () => {
  const { status, message } = await callTool("list_templates", {}, { "x-api-key": "tfo_good" });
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

test("initialize sends the instructions drawn from the authoring contract", async () => {
  const { status, message } = await rpc(
    "initialize",
    { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } },
    withKey,
  );
  assert.equal(status, 200);
  assert.equal(message.result.instructions, manifest.instructions);
  assert.equal(message.result.serverInfo.name, manifest.server.name);
  assert.equal(message.result.serverInfo.title, manifest.server.title);
});

test("tools/list: the tools of the manifest, each with its title and its annotations", async () => {
  const { message } = await rpc("tools/list", {}, withKey);
  const listed = message.result.tools;
  assert.deepEqual(listed.map((tool) => tool.name), manifest.tools.map((tool) => tool.name));
  assert.equal(listed.length, LISTED);
  for (const expected of manifest.tools) {
    const tool = listed.find((candidate) => candidate.name === expected.name);
    assert.equal(tool.title, expected.title, expected.name);
    assert.equal(tool.description, expected.description, expected.name);
    assert.deepEqual(tool.annotations, expected.annotations, expected.name);
    assert.equal(tool.inputSchema.type, "object", expected.name);
  }
});

// --- What each tool does ----------------------------------------------------------------

test("each tool calls its route with the arguments it was given", async () => {
  for (const tool of manifest.tools) {
    api.requests.length = 0;
    const { message } = await callTool(tool.name, tool.arguments);
    assert.equal(message.result.isError, false, tool.name);
    assert.equal(api.requests.length, 1, tool.name);
    const [request] = api.requests;
    assert.equal(request.method, tool.request.method, tool.name);
    assert.equal(request.path, tool.request.path, tool.name);
    assert.deepEqual(request.query, tool.request.query, tool.name);
    assert.deepEqual(request.body, tool.request.body, tool.name);
    const answer = JSON.parse(message.result.content[0].text);
    if (!tool.returns_image) {
      assert.deepEqual(answer, { answered: `${tool.request.method} ${tool.request.path}` }, tool.name);
    }
  }
});

test("the 13 names of before December 2026 are still answered: ten on their route, three retired", async () => {
  const { message } = await rpc("tools/list", {}, withKey);
  const listed = new Set(message.result.tools.map((tool) => tool.name));
  assert.equal(Object.keys(NAMES_OF_2026_12).length, 13);
  const withoutRoute = Object.keys(NAMES_OF_2026_12).filter((name) => NAMES_OF_2026_12[name] === null);
  assert.deepEqual(withoutRoute, NO_LONGER_LISTED);
  for (const [name, route] of Object.entries(NAMES_OF_2026_12)) {
    assert.equal(listed.has(name), !NO_LONGER_LISTED.includes(name), name);
    api.requests.length = 0;
    if (route === null) {
      const call = await callTool(name, OLD_CALLS[name]);
      assert.equal(call.message.error, undefined, `${name} is no longer a name the server answers to`);
      assert.equal(call.message.result.isError, true, name);
      assert.equal(api.requests.length, 0, name);
      continue;
    }
    const [method, path] = route;
    const tool = callOf(name);
    assert.ok(tool, `${name} is no longer a name the server answers to`);
    const call = await callTool(name, tool.arguments);
    assert.equal(call.message.result.isError, false, name);
    assert.equal(call.message.result.content.length, 1, name);
    assert.equal(call.message.result.content[0].type, "text", name);
    assert.equal(`${api.requests[0].method} ${api.requests[0].path}`, `${method} ${path}`, name);
  }
});

// The assistant writes the template itself: TemplateFox no longer has an agent of its
// own. The three tools it had are not offered, and nothing the server says names them.
test("the tools of the retired agent are not listed, and nothing the server says names them", async () => {
  assert.deepEqual(manifest.unlisted.map((tool) => tool.name), NO_LONGER_LISTED);
  const { message } = await rpc("tools/list", {}, withKey);
  const said = [manifest.instructions, JSON.stringify(message.result.tools)].join("\n");
  for (const name of NO_LONGER_LISTED) {
    assert.equal(message.result.tools.some((tool) => tool.name === name), false, `${name} is listed`);
    assert.equal(said.includes(name), false, `${name} is named in the list or in the instructions`);
  }
  assert.equal(message.result.tools.some((tool) => /agent/i.test(JSON.stringify(tool))), false);
  // An OAuth connection is given the same list as a key
  const withToken = await rpc("tools/list", {}, { authorization: "Bearer tfo_good" });
  assert.deepEqual(
    withToken.message.result.tools.map((tool) => tool.name),
    message.result.tools.map((tool) => tool.name),
  );
});

// Until December 2026 these three names had a model of TemplateFox write the template,
// for 25 and 10 credits. They were retired: a call is answered, never sent to the API.
test("a call to a retired tool by its old name says what to call instead, and reaches nothing", async () => {
  const { message: list } = await rpc("tools/list", {}, withKey);
  const listed = new Set(list.result.tools.map((tool) => tool.name));
  for (const name of NO_LONGER_LISTED) {
    const expected = retired(name);
    assert.ok(expected, `${name} is not in the manifest`);
    for (const headers of [withKey, { "x-api-key": "sk_header" }, { authorization: "Bearer tfo_good" }]) {
      api.requests.length = 0;
      const { status, message } = await callTool(name, OLD_CALLS[name], headers);
      assert.equal(status, 200, name);
      assert.equal(message.error, undefined, name);
      // Marked as an error, so that the assistant reads it and does not wait for a job
      assert.equal(message.result.isError, true, name);
      assert.equal(message.result.content.length, 1, name);
      assert.equal(message.result.content[0].type, "text", name);
      assert.equal(message.result.content[0].text, expected.answer, name);
      // Nothing was asked of the API: no job queued, no credit to charge, no model to run
      assert.deepEqual(toolRequests(), [], name);
    }
    // The same indication in the three answers, and only tools the server lists
    const answer = expected.answer;
    assert.ok(answer.startsWith(`${name} was retired`), name);
    assert.ok(answer.includes("no credit was spent"), name);
    for (const tool of WRITE_IT_YOURSELF) {
      assert.ok(answer.includes(tool), `${name} does not say to call ${tool}`);
    }
    for (const tool of expected.instead) {
      assert.ok(listed.has(tool), `${name} sends to ${tool}, which is not listed`);
      assert.ok(answer.includes(tool), `${name} does not name ${tool}`);
    }
    assert.equal(/\d+ credits?/.test(answer), false, `${name} still gives a price`);
  }
});

test("a retired name is answered whatever it is sent, and whoever calls", async () => {
  for (const name of NO_LONGER_LISTED) {
    const { answer } = retired(name);
    api.requests.length = 0;
    // Nothing, something else, or what a client of before sent: no parameter is checked
    for (const args of [{}, undefined, { anything: ["at", "all"] }, OLD_CALLS[name]]) {
      const { status, message } = await callTool(name, args);
      assert.equal(status, 200, name);
      assert.equal(message.error, undefined, name);
      assert.equal(message.result.isError, true, name);
      assert.equal(message.result.content[0].text, answer, name);
    }
    // A team with no credit left gets the same answer: there is nothing to pay for
    for (const key of ["sk_broke", "sk_out_of_credits", "sk_at_the_limit"]) {
      const { message } = await callTool(name, OLD_CALLS[name], { "x-api-key": key });
      assert.equal(message.result.content[0].text, answer, `${name} with ${key}`);
    }
    assert.equal(api.requests.length, 0, name);
  }
  // Even when the API does not answer
  api.down = true;
  try {
    const { message } = await callTool("author_template", OLD_CALLS.author_template);
    assert.equal(message.result.content[0].text, retired("author_template").answer);
  } finally {
    api.down = false;
  }
});

test("a name the server never had is refused", async () => {
  api.requests.length = 0;
  const { message } = await callTool("delete_template", { template_id: "sample" });
  assert.ok(message.error || message.result.isError);
  assert.equal(api.requests.length, 0);
});

test("an error of the API comes back as it is, marked as an error", async () => {
  const { status, message } = await callTool("validate_template", { html: "<html></html>" }, { "x-api-key": "sk_refused" });
  assert.equal(status, 200);
  assert.equal(message.result.isError, true);
  assert.deepEqual(JSON.parse(message.result.content[0].text), {
    detail: "The template breaks the authoring contract",
    errors: [{ rule: "no-flex-grid", message: "display:flex is not supported", element: "<div>" }],
  });
});

// A tool result states why the call was refused and sells nothing: the directories of
// ChatGPT and of Claude refuse a result that promotes a purchase.
test("out of credits: the refusal says so and where the balance is, without a call to buy", async () => {
  for (const key of ["sk_broke", "sk_out_of_credits"]) {
    const { message } = await callTool("generate_image", { template_id: "sample" }, { "x-api-key": key });
    assert.equal(message.result.isError, true, key);
    assert.deepEqual(JSON.parse(message.result.content[0].text), {
      detail: "Insufficient credits. get_account_info gives the credits the team has left.",
    }, key);
  }
});

test("at the template limit of the plan: the refusal gives the count, without a call to upgrade", async () => {
  const { message } = await callTool(
    "create_template",
    { name: "cover", html: "<html></html>" },
    { "x-api-key": "sk_at_the_limit" },
  );
  assert.equal(message.result.isError, true);
  assert.deepEqual(JSON.parse(message.result.content[0].text), {
    detail: "Template limit reached (5/5 on free).",
  });
});

test("preview_template returns the image itself after its address", async () => {
  const tool = manifest.tools.find((candidate) => candidate.returns_image);
  assert.equal(tool.name, "preview_template");
  const { message } = await callTool(tool.name, tool.arguments);
  const [text, image] = message.result.content;
  assert.equal(JSON.parse(text.text).url, `${api.url}/files/preview.png`);
  assert.equal(image.type, "image");
  assert.equal(image.mimeType, "image/png");
  assert.equal(image.data, PNG.toString("base64"));
});

test("a template of 300 kB goes through", async () => {
  api.requests.length = 0;
  const html = "<html>" + "x".repeat(300000) + "</html>";
  const { status, message } = await callTool("validate_template", { html });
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
    for (const name of Object.keys(NAMES_OF_2026_12)) {
      assert.equal(listed.includes(name), !NO_LONGER_LISTED.includes(name), name);
    }

    send({ id: 3, method: "tools/call", params: { name: "get_account_info", arguments: {} } });
    const called = await answerTo(3);
    assert.equal(called.result.isError, false);
    assert.equal(api.requests.length, 1);
    assert.equal(api.requests[0].path, "/v1/account");
    assert.equal(api.requests[0].headers["x-api-key"], "sk_stdio");

    // The package too answers to a name it no longer lists: retired, and nothing is sent
    for (const [id, name] of NO_LONGER_LISTED.map((name, index) => [4 + index, name])) {
      send({ id, method: "tools/call", params: { name, arguments: OLD_CALLS[name] } });
      const old = await answerTo(id);
      assert.equal(old.error, undefined, name);
      assert.equal(old.result.isError, true, name);
      assert.equal(old.result.content[0].text, retired(name).answer, name);
    }
    assert.equal(api.requests.length, 1, "a retired name sent a request to the API");
  } finally {
    child.kill();
  }
});
