import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { apiRequest, fetchImage } from "./api-client.js";

// Names that were listed once and are not any more: the tools of the hosted authoring
// agent, retired. They are registered, so a call by one of these names is answered (by
// what to call instead, without a request to the API); tools/list leaves them out.
export const UNLISTED_TOOLS: ReadonlySet<string> = new Set(["author_template", "revise_template", "get_agent_job_status"]);

type AnyHandler = (...args: unknown[]) => unknown;

// McpServer sets its tools/list handler when the first tool is registered. That handler
// is wrapped on its way in: it answers as before, minus the names that are not listed.
// Returns a function that tells whether the handler went through here.
function listWithoutUnlistedTools(server: McpServer): () => boolean {
  const lowLevel = server.server as unknown as {
    setRequestHandler: (schema: unknown, handler: AnyHandler) => void;
  };
  const setRequestHandler = lowLevel.setRequestHandler.bind(lowLevel);
  let wrapped = false;
  lowLevel.setRequestHandler = (schema, handler) => {
    if (schema !== ListToolsRequestSchema) {
      setRequestHandler(schema, handler);
      return;
    }
    wrapped = true;
    setRequestHandler(schema, async (...args) => {
      const result = (await handler(...args)) as { tools: Array<{ name: string }> };
      return { ...result, tools: result.tools.filter((tool) => !UNLISTED_TOOLS.has(tool.name)) };
    });
  };
  return () => wrapped;
}

export function registerTools(server: McpServer): void {
  const listIsFiltered = listWithoutUnlistedTools(server);

  // getAuthoringContract -> get_authoring_rules (read)
  server.registerTool(
    "get_authoring_rules",
    {
      title: "Get Authoring Rules",
      description: "Get the authoring contract of TemplateFox image templates: the rules the HTML must follow to render right and stay editable (absolute positioning in px, no flex or grid, inline styles, one .pdf-container frame, one data-layer-name per element the API drives, the fonts available). Returns the full text in Markdown, its version (it changes when the text does) and the canvas presets. Costs no credit.",
      inputSchema: {
      },
      annotations: { title: "Get Authoring Rules", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      const url = "/v1/templates/authoring-contract";
      const result = await apiRequest("GET", url);
      return {
        content: [{ type: "text", text: JSON.stringify(result.data, null, 2) }],
        isError: !result.ok,
      };
    },
  );

  // validateTemplate -> validate_template (read)
  server.registerTool(
    "validate_template",
    {
      title: "Validate Template HTML",
      description: "Check the HTML of an image template against the authoring contract, without saving anything. Takes the full HTML document and its canvas (preset, or width and height in px). Returns valid, the errors that would refuse a save (each with its rule, a message that says how to fix it and the element concerned), the warnings, and the layers generate_image will be able to modify. Costs no credit.",
      inputSchema: {
        preset: z.enum(["instagram-square", "instagram-story", "og-image", "twitter-card", "pinterest-pin", "square-512"]).optional().describe("Canvas preset (or pass `width` + `height`): `instagram-square` 1080x1080, `instagram-story` 1080x1920, `og-image` 1200x630, `twitter-card` 1600x900, `pinterest-pin` 1000x1500, `square-512` 512x512"),
        width: z.number().int().min(16).max(8000).optional().describe("Canvas width in px"),
        height: z.number().int().min(16).max(8000).optional().describe("Canvas height in px"),
        html: z.string().describe("The full HTML document of the template, written to the authoring contract (`GET /v1/templates/authoring-contract`)."),
      },
      annotations: { title: "Validate Template HTML", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ preset, width, height, html }) => {
      const url = "/v1/templates/validate";
      const result = await apiRequest("POST", url, { preset, width, height, html });
      return {
        content: [{ type: "text", text: JSON.stringify(result.data, null, 2) }],
        isError: !result.ok,
      };
    },
  );

  // previewTemplate -> preview_template (read)
  server.registerTool(
    "preview_template",
    {
      title: "Preview Template HTML",
      description: "Render the HTML of an image template to a PNG, without saving anything, optionally with modifications by layer name to see it with other content (a long title, another image). Returns the image itself and a short-lived signed URL to it, at the canvas size (1200 px wide at most). HTML that breaks the authoring contract is not rendered: the answer lists the broken rules. Costs no credit; previews are limited per team, per minute and per day.",
      inputSchema: {
        preset: z.enum(["instagram-square", "instagram-story", "og-image", "twitter-card", "pinterest-pin", "square-512"]).optional().describe("Canvas preset (or pass `width` + `height`): `instagram-square` 1080x1080, `instagram-story` 1080x1920, `og-image` 1200x630, `twitter-card` 1600x900, `pinterest-pin` 1000x1500, `square-512` 512x512"),
        width: z.number().int().min(16).max(8000).optional().describe("Canvas width in px"),
        height: z.number().int().min(16).max(8000).optional().describe("Canvas height in px"),
        html: z.string().describe("The full HTML document of the template, written to the authoring contract (`GET /v1/templates/authoring-contract`)."),
        modifications: z.array(z.object({ name: z.string().describe("Name of the layer to modify (set via the editor's Layers panel). Matched against the element's `data-layer-name`, falling back to its `id`."), text: z.string().optional().describe("Replace the element's text content. Rendered as literal text (HTML and `{{ }}` are not interpreted)."), image_url: z.string().optional().describe("Set the image source. For an `<img>` element this sets `src`; for any other element it sets a `background-image`."), color: z.string().optional().describe("CSS color applied to the element's text (`color`)."), background: z.string().optional().describe("CSS color applied to the element's background (`background-color`)."), hidden: z.boolean().optional().describe("Hide (`true`) or show (`false`) the element.") })).optional().describe("Optional modifications by layer name, as in `/v1/image/create`: see the template with other content before saving it."),
      },
      annotations: { title: "Preview Template HTML", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ preset, width, height, html, modifications }) => {
      const url = "/v1/templates/preview";
      const result = await apiRequest("POST", url, { preset, width, height, html, modifications });
      const content: Array<
        { type: "text"; text: string } | { type: "image"; data: string; mimeType: string }
      > = [{ type: "text", text: JSON.stringify(result.data, null, 2) }];
      if (result.ok) {
        const image = await fetchImage((result.data as { url?: unknown } | null)?.url);
        if (image) content.push({ type: "image", data: image.data, mimeType: image.mimeType });
      }
      return { content, isError: !result.ok };
    },
  );

  // createTemplate -> create_template (write)
  server.registerTool(
    "create_template",
    {
      title: "Create Template",
      description: "Save a new image template from an HTML document written to the authoring contract (get_authoring_rules). Takes a name, the full HTML and a canvas (preset, or width and height in px). Returns the template id and its layers, ready for generate_image. HTML that breaks the contract is refused with the list of broken rules, and nothing is saved. The template counts in the template limit of the plan; a name already used by the team is refused. Costs no credit.",
      inputSchema: {
        preset: z.enum(["instagram-square", "instagram-story", "og-image", "twitter-card", "pinterest-pin", "square-512"]).optional().describe("Canvas preset (or pass `width` + `height`): `instagram-square` 1080x1080, `instagram-story` 1080x1920, `og-image` 1200x630, `twitter-card` 1600x900, `pinterest-pin` 1000x1500, `square-512` 512x512"),
        width: z.number().int().min(16).max(8000).optional().describe("Canvas width in px"),
        height: z.number().int().min(16).max(8000).optional().describe("Canvas height in px"),
        name: z.string().describe("Template name"),
        html: z.string().describe("The full HTML document of the template, written to the authoring contract (`GET /v1/templates/authoring-contract`)."),
      },
      annotations: { title: "Create Template", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ preset, width, height, name, html }) => {
      const url = "/v1/templates";
      const result = await apiRequest("POST", url, { preset, width, height, name, html });
      return {
        content: [{ type: "text", text: JSON.stringify(result.data, null, 2) }],
        isError: !result.ok,
      };
    },
  );

  // updateTemplateContent -> update_template_html (overwrite)
  server.registerTool(
    "update_template_html",
    {
      title: "Replace Template HTML",
      description: "Replace the HTML of an existing image template of the team (template_id from list_templates) with a full HTML document written to the authoring contract. The previous HTML of the draft is overwritten; the name, the canvas size and the versions already published do not change. HTML that breaks the contract is refused with the list of broken rules, and the template keeps its previous HTML. Costs no credit.",
      inputSchema: {
        template_id: z.string().describe("Template short ID (12 characters)"),
        html: z.string().describe("The full HTML document of the template, written to the authoring contract (`GET /v1/templates/authoring-contract`)."),
      },
      annotations: { title: "Replace Template HTML", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ template_id, html }) => {
      const url = `/v1/templates/${template_id}/content`;
      const result = await apiRequest("PUT", url, { html });
      return {
        content: [{ type: "text", text: JSON.stringify(result.data, null, 2) }],
        isError: !result.ok,
      };
    },
  );

  // getTemplateContent -> get_template_html (read)
  server.registerTool(
    "get_template_html",
    {
      title: "Get Template HTML",
      description: "Get the current HTML of an image template (its draft) with its name and canvas size, to read it or to retouch it before update_template_html. Image templates only. Costs no credit.",
      inputSchema: {
        template_id: z.string().describe("Template short ID (12 characters)"),
      },
      annotations: { title: "Get Template HTML", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ template_id }) => {
      const url = `/v1/templates/${template_id}/content`;
      const result = await apiRequest("GET", url);
      return {
        content: [{ type: "text", text: JSON.stringify(result.data, null, 2) }],
        isError: !result.ok,
      };
    },
  );

  // listTemplates -> list_templates (read)
  server.registerTool(
    "list_templates",
    {
      title: "List Templates",
      description: "List the templates of the team: id, name and kind (pdf or image), with an optional filter by kind. Costs no credit.",
      inputSchema: {
        kind: z.string().optional().describe("Filter by product kind: `pdf` or `image`"),
      },
      annotations: { title: "List Templates", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ kind }) => {
      const url = "/v1/templates";
      const result = await apiRequest("GET", url, undefined, { kind });
      return {
        content: [{ type: "text", text: JSON.stringify(result.data, null, 2) }],
        isError: !result.ok,
      };
    },
  );

  // getTemplateLayers -> get_template_layers (read)
  server.registerTool(
    "get_template_layers",
    {
      title: "Get Image Template Layers",
      description: "List the named layers of an image template: name, type (background, image, text, shape), current text, and the modifications each layer accepts in generate_image. Costs no credit.",
      inputSchema: {
        template_id: z.string().describe("Template short ID (12 characters)"),
      },
      annotations: { title: "Get Image Template Layers", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ template_id }) => {
      const url = `/v1/templates/${template_id}/layers`;
      const result = await apiRequest("GET", url);
      return {
        content: [{ type: "text", text: JSON.stringify(result.data, null, 2) }],
        isError: !result.ok,
      };
    },
  );

  // getTemplateFields -> get_template_fields (read)
  server.registerTool(
    "get_template_fields",
    {
      title: "Get PDF Template Fields",
      description: "Get the dynamic fields of a PDF template: names, types and whether each is required. They are the keys of data in generate_pdf. Costs no credit.",
      inputSchema: {
        template_id: z.string().describe("Template short ID (12 characters)"),
      },
      annotations: { title: "Get PDF Template Fields", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ template_id }) => {
      const url = `/v1/templates/${template_id}/fields`;
      const result = await apiRequest("GET", url);
      return {
        content: [{ type: "text", text: JSON.stringify(result.data, null, 2) }],
        isError: !result.ok,
      };
    },
  );

  // createImage -> generate_image (write)
  server.registerTool(
    "generate_image",
    {
      title: "Generate Image",
      description: "Generate an image (PNG, JPEG or WebP) from an image template, with modifications by layer name (get_template_layers lists them). Returns a URL to the image; keep export_type at its default, url (binary is not supported over MCP). Costs 1 credit per image, refunded if the generation fails.",
      inputSchema: {
        template_id: z.string().describe("Template short ID (12 characters)"),
        modifications: z.array(z.object({ name: z.string().describe("Name of the layer to modify (set via the editor's Layers panel). Matched against the element's `data-layer-name`, falling back to its `id`."), text: z.string().optional().describe("Replace the element's text content. Rendered as literal text (HTML and `{{ }}` are not interpreted)."), image_url: z.string().optional().describe("Set the image source. For an `<img>` element this sets `src`; for any other element it sets a `background-image`."), color: z.string().optional().describe("CSS color applied to the element's text (`color`)."), background: z.string().optional().describe("CSS color applied to the element's background (`background-color`)."), hidden: z.boolean().optional().describe("Hide (`true`) or show (`false`) the element.") })).optional().describe("Modify template elements by their layer name (set in the editor's Layers panel). Each item targets a layer and can set its text, image, colors, or visibility. Unknown layer names are skipped and reported in the response `warnings`."),
        data: z.record(z.string(), z.unknown()).optional().describe("Optional key-value data merged into `{{ }}` template variables. For most image templates, prefer `modifications` instead."),
        format: z.enum(["png", "jpeg", "webp"]).optional().describe("Output image format: `png` (default), `jpeg` or `webp`."),
        width: z.number().int().min(100).max(4000).optional().describe("Output width in pixels (height follows the template aspect ratio). Defaults to the template's native pixel width."),
        quality: z.number().int().min(1).max(100).optional().describe("Compression quality for `jpeg`/`webp` (1-100). Ignored for `png`."),
        export_type: z.enum(["url", "binary"]).optional().describe("Export format: `url` uploads to CDN and returns URL, `binary` returns raw image bytes"),
        expiration: z.number().int().min(60).max(604800).optional().describe("URL expiration in seconds. Min: 60 (1 min), Max: 604800 (7 days). Only applies to `url` export type."),
        filename: z.string().optional().describe("Custom filename (without extension). If not provided, defaults to 'document'. Only applies to `url` export type. With `store_s3`, the same filename overwrites the previous object; without a filename, each document gets its own key."),
        store_s3: z.boolean().optional().describe("Upload to your configured S3 bucket instead of CDN. Ignored when `export_type` is `binary`: the bytes are returned and nothing is uploaded."),
        s3_filepath: z.string().optional().describe("Custom path prefix in your S3 bucket. Uses default prefix if not provided."),
        s3_bucket: z.string().optional().describe("Override the default bucket configured in your S3 integration."),
        version: z.string().optional().describe("Optional version tag (e.g. `prod`) or version number (e.g. `3`). When omitted, uses the current draft."),
      },
      annotations: { title: "Generate Image", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ template_id, modifications, data, format, width, quality, export_type, expiration, filename, store_s3, s3_filepath, s3_bucket, version }) => {
      const url = "/v1/image/create";
      const result = await apiRequest("POST", url, { template_id, modifications, data, format, width, quality, export_type, expiration, filename, store_s3, s3_filepath, s3_bucket, version });
      return {
        content: [{ type: "text", text: JSON.stringify(result.data, null, 2) }],
        isError: !result.ok,
      };
    },
  );

  // createPdf -> generate_pdf (write)
  server.registerTool(
    "generate_pdf",
    {
      title: "Generate PDF",
      description: "Generate a PDF from a PDF template and its data (get_template_fields lists the fields). Returns a URL to the PDF; keep export_type at its default, url (binary is not supported over MCP). Costs 1 credit per PDF, refunded if the generation fails.",
      inputSchema: {
        template_id: z.string().describe("Template short ID (12 characters)"),
        data: z.record(z.string(), z.unknown()).describe("Key-value data to render in the template. Keys must match template variables."),
        export_type: z.enum(["url", "binary"]).optional().describe("Export format: `url` uploads to CDN and returns URL, `binary` returns raw PDF bytes"),
        expiration: z.number().int().min(60).max(604800).optional().describe("URL expiration in seconds. Min: 60 (1 min), Max: 604800 (7 days). Only applies to `url` export type."),
        filename: z.string().optional().describe("Custom filename for the PDF (without .pdf extension). If not provided, defaults to 'document'. Only applies to `url` export type. With `store_s3`, the same filename overwrites the previous object; without a filename, each document gets its own key."),
        store_s3: z.boolean().optional().describe("Upload to your configured S3 bucket instead of CDN. Ignored when `export_type` is `binary`: the bytes are returned and nothing is uploaded."),
        s3_filepath: z.string().optional().describe("Custom path prefix in your S3 bucket. Uses default prefix if not provided."),
        s3_bucket: z.string().optional().describe("Override the default bucket configured in your S3 integration."),
        pdf_variant: z.enum(["pdf/a-1b", "pdf/a-2b", "pdf/a-3b"]).optional().describe("Generate a standards-compliant PDF variant. Use `pdf/a-2b` for archival compliance (most common). Use `pdf/a-3b` if you need file attachments (e.g. Factur-X, ZUGFeRD). When not set, a standard PDF is generated."),
        version: z.string().optional().describe("Optional version tag (e.g. `prod`) or version number (e.g. `3`). When omitted, uses the current draft."),
      },
      annotations: { title: "Generate PDF", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ template_id, data, export_type, expiration, filename, store_s3, s3_filepath, s3_bucket, pdf_variant, version }) => {
      const url = "/v1/pdf/create";
      const result = await apiRequest("POST", url, { template_id, data, export_type, expiration, filename, store_s3, s3_filepath, s3_bucket, pdf_variant, version });
      return {
        content: [{ type: "text", text: JSON.stringify(result.data, null, 2) }],
        isError: !result.ok,
      };
    },
  );

  // createPdfAsync -> generate_pdf_async (write)
  server.registerTool(
    "generate_pdf_async",
    {
      title: "Queue PDF Generation",
      description: "Queue the generation of a PDF and return a job_id at once, for a large document or to be called back on a webhook_url when the PDF is ready. get_pdf_job_status gives the status and the URL. Costs 1 credit, refunded if the job fails.",
      inputSchema: {
        template_id: z.string().describe("Template short ID (12 characters)"),
        data: z.record(z.string(), z.unknown()).describe("Key-value data to render in the template."),
        export_type: z.enum(["url"]).optional().describe("Export format. Currently only `url` is supported for async."),
        expiration: z.number().int().min(60).max(604800).optional().describe("URL expiration in seconds (60-604800). Default: 86400 (24 hours)."),
        filename: z.string().optional().describe("Custom filename for the PDF (without .pdf extension). If not provided, defaults to 'document'. With `store_s3`, the same filename overwrites the previous object; without a filename, each document gets its own key."),
        store_s3: z.boolean().optional().describe("Upload to your configured S3 bucket instead of CDN."),
        s3_filepath: z.string().optional().describe("Custom path prefix in your S3 bucket."),
        s3_bucket: z.string().optional().describe("Override the default bucket configured in your S3 integration."),
        webhook_url: z.string().optional().describe("URL to receive POST notification when job completes or fails. Must be a public HTTPS URL."),
        webhook_secret: z.string().optional().describe("Secret for HMAC-SHA256 signing of webhook payloads (min 16 chars)."),
        pdf_variant: z.enum(["pdf/a-1b", "pdf/a-2b", "pdf/a-3b"]).optional().describe("Generate a standards-compliant PDF variant. Use `pdf/a-2b` for archival compliance (most common). Use `pdf/a-3b` if you need file attachments (e.g. Factur-X). When not set, a standard PDF is generated."),
        version: z.string().optional().describe("Optional version tag (e.g. `prod`) or version number (e.g. `3`). When omitted, uses the current draft."),
      },
      annotations: { title: "Queue PDF Generation", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ template_id, data, export_type, expiration, filename, store_s3, s3_filepath, s3_bucket, webhook_url, webhook_secret, pdf_variant, version }) => {
      const url = "/v1/pdf/create-async";
      const result = await apiRequest("POST", url, { template_id, data, export_type, expiration, filename, store_s3, s3_filepath, s3_bucket, webhook_url, webhook_secret, pdf_variant, version });
      return {
        content: [{ type: "text", text: JSON.stringify(result.data, null, 2) }],
        isError: !result.ok,
      };
    },
  );

  // getPdfJob -> get_pdf_job_status (read)
  server.registerTool(
    "get_pdf_job_status",
    {
      title: "Get PDF Job Status",
      description: "Get the status of an asynchronous PDF job (pending, processing, completed, failed) and the URL of the PDF once completed. Costs no credit.",
      inputSchema: {
        job_id: z.string().describe("Async job ID (UUID returned by the create-async endpoint)"),
      },
      annotations: { title: "Get PDF Job Status", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ job_id }) => {
      const url = `/v1/pdf/jobs/${job_id}`;
      const result = await apiRequest("GET", url);
      return {
        content: [{ type: "text", text: JSON.stringify(result.data, null, 2) }],
        isError: !result.ok,
      };
    },
  );

  // listPdfJobs -> list_pdf_jobs (read)
  server.registerTool(
    "list_pdf_jobs",
    {
      title: "List PDF Jobs",
      description: "List the asynchronous PDF jobs of the team, with pagination and an optional filter by status. Costs no credit.",
      inputSchema: {
        limit: z.number().int().min(0).optional().describe("Maximum number of results to return (capped at 100)"),
        offset: z.number().int().min(0).optional().describe("Number of results to skip (for pagination)"),
        status: z.enum(["pending", "processing", "completed", "failed"]).optional().describe("Filter jobs by status"),
      },
      annotations: { title: "List PDF Jobs", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ limit, offset, status }) => {
      const url = "/v1/pdf/jobs";
      const result = await apiRequest("GET", url, undefined, { limit, offset, status });
      return {
        content: [{ type: "text", text: JSON.stringify(result.data, null, 2) }],
        isError: !result.ok,
      };
    },
  );

  // getAccount -> get_account_info (read)
  server.registerTool(
    "get_account_info",
    {
      title: "Get Account Info",
      description: "Get the account of the team: remaining credits and email address. Costs no credit.",
      inputSchema: {
      },
      annotations: { title: "Get Account Info", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      const url = "/v1/account";
      const result = await apiRequest("GET", url);
      return {
        content: [{ type: "text", text: JSON.stringify(result.data, null, 2) }],
        isError: !result.ok,
      };
    },
  );

  // listTransactions -> list_transactions (read)
  server.registerTool(
    "list_transactions",
    {
      title: "List Credit Transactions",
      description: "List the credit transactions of the team (generations, purchases, refunds, bonuses), with pagination. Costs no credit.",
      inputSchema: {
        limit: z.number().int().min(1).max(1000).optional().describe("Number of records to return"),
        offset: z.number().int().min(0).optional().describe("Number of records to skip"),
      },
      annotations: { title: "List Credit Transactions", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ limit, offset }) => {
      const url = "/v1/account/transactions";
      const result = await apiRequest("GET", url, undefined, { limit, offset });
      return {
        content: [{ type: "text", text: JSON.stringify(result.data, null, 2) }],
        isError: !result.ok,
      };
    },
  );

  // author_template (retired, not listed): calls nothing, says what to call instead
  server.registerTool(
    "author_template",
    {
      title: "Author Template (retired)",
      description: "author_template was retired: TemplateFox no longer has an agent of its own that writes templates. Nothing was done and no credit was spent. Write the HTML of the template yourself, at no credit cost: get_authoring_rules for the rules, then validate_template, preview_template and create_template.",
      annotations: { title: "Author Template (retired)", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => ({
      content: [{ type: "text" as const, text: "author_template was retired: TemplateFox no longer has an agent of its own that writes templates. Nothing was done and no credit was spent. Write the HTML of the template yourself, at no credit cost: get_authoring_rules for the rules, then validate_template, preview_template and create_template." }],
      isError: true,
    }),
  );

  // revise_template (retired, not listed): calls nothing, says what to call instead
  server.registerTool(
    "revise_template",
    {
      title: "Revise Template (retired)",
      description: "revise_template was retired: TemplateFox no longer has an agent of its own that retouches templates. Nothing was done and no credit was spent. Write the HTML of the template yourself, at no credit cost: get_authoring_rules for the rules, then validate_template, preview_template and create_template (for a template that exists: get_template_html to read it, then update_template_html in place of create_template).",
      annotations: { title: "Revise Template (retired)", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => ({
      content: [{ type: "text" as const, text: "revise_template was retired: TemplateFox no longer has an agent of its own that retouches templates. Nothing was done and no credit was spent. Write the HTML of the template yourself, at no credit cost: get_authoring_rules for the rules, then validate_template, preview_template and create_template (for a template that exists: get_template_html to read it, then update_template_html in place of create_template)." }],
      isError: true,
    }),
  );

  // get_agent_job_status (retired, not listed): calls nothing, says what to call instead
  server.registerTool(
    "get_agent_job_status",
    {
      title: "Get Authoring Job Status (retired)",
      description: "get_agent_job_status was retired with author_template and revise_template: there are no authoring jobs any more. Nothing was done and no credit was spent. A job queued before the retirement either finished (list_templates shows the template it wrote) or is refunded (list_transactions shows the refund). Write the HTML of the template yourself, at no credit cost: get_authoring_rules for the rules, then validate_template, preview_template and create_template.",
      annotations: { title: "Get Authoring Job Status (retired)", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => ({
      content: [{ type: "text" as const, text: "get_agent_job_status was retired with author_template and revise_template: there are no authoring jobs any more. Nothing was done and no credit was spent. A job queued before the retirement either finished (list_templates shows the template it wrote) or is refunded (list_transactions shows the refund). Write the HTML of the template yourself, at no credit cost: get_authoring_rules for the rules, then validate_template, preview_template and create_template." }],
      isError: true,
    }),
  );

  // Never list by accident a name that is meant to be left out.
  if (!listIsFiltered()) {
    throw new Error("tools/list is not filtered: the unlisted tools would be listed");
  }
}
