import type { CallToolResult, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { apiRequest, fetchPicture, MissingApiKey } from "./api-client.js";
import { OLD_NAMES, RETIRED_NAMES, TOOLS } from "./generated.js";

type Values = Record<string, unknown>;

/** A tool and the route it doubles, as scripts/generate_mcp.py writes them. */
export interface Tool {
  name: string;
  title: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, { type?: string; default?: unknown; [keyword: string]: unknown }>;
    required?: string[];
  };
  annotations: ToolAnnotations;
  route: {
    method: string;
    path: string;
    query: string[];
    /** Undefined: the route takes no body. */
    body?: string[];
    /** Parameters the route takes and the tool does not offer. */
    hidden?: string[];
    /** Parameters that an empty text takes off: the route wants null for that. */
    clearable?: string[];
    /** What is sent when nothing is said, where the route would choose otherwise. */
    defaults?: Values;
  };
  /** The answer has pictures to show. */
  pictures?: boolean;
}

const byName = new Map(TOOLS.map((tool) => [tool.name, tool]));

/** What tools/list answers: neither the routes, nor the names that are no longer listed. */
export const listedTools = TOOLS.map(({ name, title, description, inputSchema, annotations }) => ({
  name,
  title,
  description,
  inputSchema,
  annotations,
}));

export async function callTool(name: string, given: Values = {}): Promise<CallToolResult> {
  if (Object.hasOwn(RETIRED_NAMES, name)) return refusal(RETIRED_NAMES[name]);
  const old = Object.hasOwn(OLD_NAMES, name);
  const tool = byName.get(old ? OLD_NAMES[name] : name);
  if (!tool) return refusal(`There is no tool named ${name}. Nothing was done.`);

  const values = valuesOf(tool, given);
  const problem =
    (old ? missing(tool, values, inPath) : (unknown(tool, given) ?? missing(tool, values))) ?? astray(tool, values);
  if (problem) return refusal(`${name} ${problem} Nothing was done.`);

  const { method, path, query, body } = tool.route;
  try {
    const { ok, data } = await apiRequest(
      method,
      path.replace(/\{(\w+)\}/g, (_, key: string) => encodeURIComponent(String(values[key]))),
      body && pick(values, body),
      pick(values, query),
    );
    const content: CallToolResult["content"] = [{ type: "text", text: JSON.stringify(data) }];
    if (ok && tool.pictures) content.push(...(await picturesOf(data)));
    return { content, isError: !ok };
  } catch (error) {
    if (error instanceof MissingApiKey) return refusal(error.message);
    return refusal(
      tool.annotations.readOnlyHint
        ? "The TemplateFox API did not answer. Try again in a minute."
        : "The TemplateFox API did not answer, and the change may have been made: read what is there before you try again.",
    );
  }
}

function refusal(text: string): CallToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

/** What was given, as the route takes it, and the values of what was left out. */
function valuesOf(tool: Tool, given: Values): Values {
  const { properties } = tool.inputSchema;
  const values: Values = { ...tool.route.defaults };
  for (const [key, property] of Object.entries(properties)) {
    if (inPath(tool, key) && "default" in property) values[key] = property.default;
  }
  for (const [key, value] of Object.entries(given)) {
    if (value === undefined || value === null) continue; // some clients send null for what is not given
    const taken = value === "" && tool.route.clearable?.includes(key);
    values[key] = taken ? null : letters(parsed(value, properties[key]?.type));
  }
  return values;
}

/** Some clients send an object or a list as its JSON text. */
function parsed(value: unknown, type: string | undefined): unknown {
  if (typeof value !== "string" || (type !== "object" && type !== "array")) return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/** Small models write é as the six characters \u00e9, which would be printed as they are. */
function letters(value: unknown): unknown {
  if (typeof value === "string") {
    return value.replace(/\\u([0-9a-f]{4})/gi, (written, code: string) => {
      const letter = parseInt(code, 16);
      return letter < 0x80 ? written : String.fromCharCode(letter);
    });
  }
  if (Array.isArray(value)) return value.map(letters);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, letters(inner)]));
}

function unknown(tool: Tool, given: Values): string | undefined {
  const known = Object.keys(tool.inputSchema.properties);
  const names = Object.keys(given).filter((key) => !known.includes(key));
  if (!names.length) return undefined;
  return `does not take ${names.join(", ")}. ${known.length ? `It takes ${known.join(", ")}.` : "It takes nothing."}`;
}

/** Under its old name, a tool asks only for what its address needs: what it asks for since, it did without. */
const inPath = (tool: Tool, key: string) => tool.route.path.includes(`{${key}}`);

function missing(tool: Tool, values: Values, asked: (tool: Tool, key: string) => boolean = () => true): string | undefined {
  const names = (tool.inputSchema.required ?? []).filter(
    (key) => asked(tool, key) && (values[key] === undefined || values[key] === ""),
  );
  return names.length ? `needs ${names.join(", ")}.` : undefined;
}

/** `versions/..` is the address of the template itself: deleting that version would delete them all. */
function astray(tool: Tool, values: Values): string | undefined {
  const names = Object.keys(values).filter((key) => inPath(tool, key) && /^\.{1,2}$|[/\\]/.test(String(values[key])));
  return names.length ? `takes an id for ${names.join(", ")}, as the tools give it.` : undefined;
}

function pick(values: Values, keys: string[]): Values {
  return Object.fromEntries(keys.filter((key) => key in values).map((key) => [key, values[key]]));
}

// Claude refuses an answer over 1 MB, a picture counted in base64: 4 sheets hold in it.
const PICTURES_MAX_CHARS = 950_000;

/** The pictures of an answer, one per sheet: the assistant has to see them. */
async function picturesOf(data: unknown): Promise<CallToolResult["content"]> {
  const { images, url } = data as { images?: { sheet: number; url: string }[]; url?: string };
  const sheets = images?.length ? images : [{ sheet: 1, url }];
  const pictures = await Promise.all(sheets.map((sheet) => fetchPicture(sheet.url)));
  const content: CallToolResult["content"] = [];
  const left: number[] = [];
  let room = PICTURES_MAX_CHARS;
  pictures.forEach((picture, index) => {
    if (!picture || picture.data.length > room) {
      left.push(sheets[index].sheet);
      return;
    }
    room -= picture.data.length;
    content.push({ type: "image", ...picture });
  });
  if (left.length) {
    content.push({ type: "text", text: `Not shown here: sheet ${left.join(", ")}. The url of each one opens it.` });
  }
  return content;
}
