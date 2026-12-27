# TemplateFox MCP Server

MCP (Model Context Protocol) server for [TemplateFox](https://templatefox.com). Your AI assistant (Claude, ChatGPT, Codex, Cursor...) writes image templates to the TemplateFox authoring rules, validates, previews and saves them, then renders images and PDFs from your templates.

## Connect without an API key

Add the remote server to your assistant and sign in to TemplateFox when it asks. Nothing to copy: the assistant is connected to the team you choose, and you can disconnect it from the app at any time.

```
https://mcp.templatefox.com/mcp
```

### Claude Code

```bash
claude mcp add --transport http templatefox https://mcp.templatefox.com/mcp
```

### Claude (web and desktop), ChatGPT, Codex, Cursor and other clients

Add a custom connector (or a remote MCP server) with the address above.

## Connect with an API key

The package runs locally over stdio, with an API key from [app.templatefox.com/dashboard/api](https://app.templatefox.com/dashboard/api).

### Claude Desktop

Add to your Claude Desktop config (`~/Library/Application Support/Claude/claude_desktop_config.json` on macOS):

```json
{
  "mcpServers": {
    "templatefox": {
      "command": "npx",
      "args": ["-y", "@templatefox/mcp-server"],
      "env": {
        "TEMPLATEFOX_API_KEY": "sk_your_api_key_here"
      }
    }
  }
}
```

### Claude Code

```bash
claude mcp add --env TEMPLATEFOX_API_KEY=sk_your_api_key_here templatefox -- npx -y @templatefox/mcp-server
```

### Cursor / Windsurf

Use the same `npx -y @templatefox/mcp-server` command in your MCP server configuration, with `TEMPLATEFOX_API_KEY` in the environment.

### Global Install (alternative)

```bash
npm install -g @templatefox/mcp-server
```

Then use `templatefox-mcp-server` as the command instead of `npx`.

### API key on the remote server

The remote server takes an API key as well, in an HTTP header:

```
Authorization: Bearer sk_your_api_key_here
```

or:

```
x-api-key: sk_your_api_key_here
```

The address the remote server had before this one keeps answering, with a key or with OAuth:

```
https://mcp-server-599407781746.us-central1.run.app/mcp
```

## Configuration

| Environment Variable | Required | Description |
|---|---|---|
| `TEMPLATEFOX_API_KEY` | stdio only | Your API key (starts with `sk_`). Get one at [app.templatefox.com/dashboard/api](https://app.templatefox.com/dashboard/api) |
| `TEMPLATEFOX_BASE_URL` | No | Override API base URL (default: `https://api.templatefox.com`) |
| `PORT` | No | Serve over HTTP on this port instead of stdio |
| `MCP_PUBLIC_URLS` | No | HTTP only: the public address(es) of the server, separated by spaces. OAuth discovery announces them (default: the TemplateFox addresses) |
| `OAUTH_ISSUER` | No | HTTP only: the OAuth authorization server (default: the API base URL) |
| `OPENAI_APPS_CHALLENGE` | No | HTTP only: the domain-verification token of OpenAI's plugin submission portal, served as plain text at `/.well-known/openai-apps-challenge`. Unset: no such page |

## Available Tools

16 tools. Each one says in its annotations whether it only reads, writes, or replaces something, and in its description what it costs.

| Tool | What it does |
|---|---|
| `get_authoring_rules` | Get the authoring contract of TemplateFox image templates: the rules the HTML must follow to render right and stay editable (absolute positioning in px, no flex or grid, inline styles, one .pdf-container frame, one data-layer-name per element the API drives, the fonts available) |
| `validate_template` | Check the HTML of an image template against the authoring contract, without saving anything |
| `preview_template` | Render the HTML of an image template to a PNG, without saving anything, optionally with modifications by layer name to see it with other content (a long title, another image) |
| `create_template` | Save a new image template from an HTML document written to the authoring contract (get_authoring_rules) |
| `update_template_html` | Replace the HTML of an existing image template of the team (template_id from list_templates) with a full HTML document written to the authoring contract |
| `get_template_html` | Get the current HTML of an image template (its draft) with its name and canvas size, to read it or to retouch it before update_template_html |
| `list_templates` | List the templates of the team: id, name and kind (pdf or image), with an optional filter by kind |
| `get_template_layers` | List the named layers of an image template: name, type (background, image, text, shape), current text, and the modifications each layer accepts in generate_image |
| `get_template_fields` | Get the dynamic fields of a PDF template: names, types and whether each is required |
| `generate_image` | Generate an image (PNG, JPEG or WebP) from an image template, with modifications by layer name (get_template_layers lists them) (costs 1 credit) |
| `generate_pdf` | Generate a PDF from a PDF template and its data (get_template_fields lists the fields) (costs 1 credit) |
| `generate_pdf_async` | Queue the generation of a PDF and return a job_id at once, for a large document or to be called back on a webhook_url when the PDF is ready (costs 1 credit) |
| `get_pdf_job_status` | Get the status of an asynchronous PDF job (pending, processing, completed, failed) and the URL of the PDF once completed |
| `list_pdf_jobs` | List the asynchronous PDF jobs of the team, with pagination and an optional filter by status |
| `get_account_info` | Get the account of the team: remaining credits and email address |
| `list_transactions` | List the credit transactions of the team (generations, purchases, refunds, bonuses), with pagination |

### Write a template with your own assistant

The server sends the essentials of the TemplateFox authoring rules when the assistant connects, and `get_authoring_rules` returns them in full: absolute positioning in px, no flex or grid, inline styles, one named layer per element the API drives. The assistant writes the HTML, checks it with `validate_template`, looks at it with `preview_template`, and saves it with `create_template`. None of this costs a credit: the model that writes is yours.

### Tools that were retired

`author_template`, `revise_template` and `get_agent_job_status` were retired in December 2026: they had TemplateFox write or retouch the template in place of your assistant. The server does not list them. A client that still calls one of them by its name gets an answer that says which tools to call instead; nothing is done and no credit is spent.

## Self-host

Run the server in HTTP mode by setting the `PORT` environment variable:

```bash
PORT=8080 MCP_PUBLIC_URLS=http://localhost:8080/mcp node dist/index.js
```

Or with Docker:

```bash
docker build -t templatefox-mcp .
docker run -p 8080:8080 -e MCP_PUBLIC_URLS=http://localhost:8080/mcp templatefox-mcp
```

The MCP endpoint is available at `http://localhost:8080/mcp` and a health check at `http://localhost:8080/health`. Each request carries its own API key or access token; without one the server answers `401` with the address of its OAuth discovery document (`/.well-known/oauth-protected-resource/mcp`).

## Example Usage

Once connected, you can ask your AI assistant:

> "Make me a 1200x630 blog cover template: dark background, a big title, the category in a pill, our logo in the corner. Show it to me, then save it as blog-cover."

The assistant will:
1. Call `get_authoring_rules` to read the rules
2. Write the HTML, and call `validate_template` until nothing is refused
3. Call `preview_template` and show you the image
4. Call `create_template` to save it
5. Call `generate_image` with a title and a category whenever you need a cover (1 credit per image)

## Links

- [TemplateFox Documentation](https://templatefox.com/docs)
- [API Reference](https://api.templatefox.com/docs)
- [Get API Key](https://app.templatefox.com/dashboard/api)
- [GitHub](https://github.com/TemplateFoxPDF/mcp-server)

## License

MIT
