# TemplateFox MCP Server

MCP (Model Context Protocol) server for [TemplateFox](https://templatefox.com). Your AI assistant (Claude, ChatGPT, Codex, Cursor...) builds PDF and image templates piece by piece, looks at them as it goes, and renders documents from them. You can retouch the same template by hand in the TemplateFox editor at any time.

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

## What you can ask

> "Make me an invoice template: our logo, the client on the right, the lines with quantity, price and total, the VAT, the amount due, and the page number at the bottom of each page."

The assistant creates the template and fills it section by section (`templateCreate`, `sectionCreate`, `textCreate`, `tableCreate`), looks at it with `templatePreview`, and corrects what it sees. Then `pdfGenerate` makes the PDF of a client from your data.

> "On my invoice, add a discount column before the total, turn the green into navy blue, and move the payment terms above the total."

It reads what is there (`sectionList`, `elementList`), changes those three things (`tableColumnCreate`, `colorReplace`, `sectionMove`), and nothing else.

> "Make a 1200x630 cover for my blog posts, with the title, the author and a photo that change for each post."

An image template takes its content layer by layer: `imageGenerate` changes the title, the author and the photo by their names.

Building, changing and looking at a template costs no credit. A PDF or an image costs 1 credit, and so does an operation on a PDF file.

## Available Tools

76 tools. Each one does one thing, and says in its annotations whether it only reads, adds, changes or deletes.

### Templates

| Tool | What it does |
|---|---|
| `exampleList` | List our ready-made templates: invoices, receipts, purchase orders, packing slips, certificates, labels, tickets, social images |
| `templateList` | List the templates of the team: id, name, kind (pdf or image) and dates |
| `templateGet` | Read what a template is made of: its pages with their format and their sections, the fields of data it reads, its colors, its fonts, and the address of the editor |
| `templateCreate` | Create a PDF or image template: blank, from an example, or from a whole page of HTML (see rulesGet) |
| `templatePreview` | Look at a saved template: one picture per sheet, 4 per call (first_sheet for the next ones) |
| `templateUpdate` | Rename a template; its id stays |
| `templateDuplicate` | Copy a template with its pages and its sample data, to try a change without touching the first one |
| `templateDelete` | Delete a template for good, with its pages, its versions and its sample data |

### Render

| Tool | What it does |
|---|---|
| `pdfGenerate` | Generate a PDF from a PDF template and its data (fieldList gives the keys), and return its address (costs 1 credit) |
| `imageGenerate` | Generate a PNG, JPEG or WebP from an image template, with modifications by layer name (layerList gives them), and return its address (costs 1 credit) |
| `pdfJobCreate` | Queue the generation of a large PDF and return a job_id at once (costs 1 credit) |
| `pdfJobGet` | Read where a queued PDF stands (pending, processing, completed or failed), and its address once it is completed |
| `pdfJobList` | List the queued PDFs of the team, with their status |

### Data

| Tool | What it does |
|---|---|
| `fieldList` | List the fields a PDF template reads, with their types: the keys of data in pdfGenerate |
| `layerList` | List the named layers of an image template, with their text and what each one accepts: the names of modifications in imageGenerate |
| `sampleDataGet` | Read the sample data of a template: the values its previews show, and the shape of the data pdfGenerate expects |
| `sampleDataSet` | Replace all the sample data of a template (sampleDataGet reads it) |

### Sections of a page

| Tool | What it does |
|---|---|
| `sectionList` | List what a PDF page stacks from top to bottom: its header, its sections, its footer, each with its id, its height and what it holds |
| `sectionGet` | Read one section, the header or the footer: its settings, and its elements with their places |
| `sectionCreate` | Add a section to an infinite PDF page, or its header or footer |
| `sectionUpdate` | Change the height, the color, the name or the repetition of a section, the header or the footer |
| `sectionMove` | Take a section, with its elements, to another place on its page |
| `sectionDuplicate` | Copy a section with its elements, right after the first one |
| `sectionDelete` | Delete a section, the header or the footer, with the elements it holds |

### Any element

| Tool | What it does |
|---|---|
| `elementList` | List the elements of a page (texts, pictures, tables, shapes...): id, type, place, size and the start of the text |
| `elementGet` | Read everything about one element: its whole text and its style, the columns and the rows of a table, the data of a chart |
| `elementCreate` | Add elements written in HTML, for what no other tool makes: a badge, a group, an SVG drawing |
| `elementUpdate` | Change the place, the size, the section, the order, the name or the CSS of any element |
| `elementMove` | Shift several elements by the same distance, or take them to another section, in one call |
| `elementDuplicate` | Copy an element on its page, a little below the first one unless you give its place |
| `elementDelete` | Delete an element, and what it holds when it is a group |

### Texts, pictures, shapes, charts and codes

| Tool | What it does |
|---|---|
| `textCreate` | Place a text |
| `textUpdate` | Change the words of a text, its font, size, color, alignment or place |
| `pictureCreate` | Place a picture: a logo, a photo, a signature |
| `pictureUpdate` | Change the address of a picture, how it fits its box, its corners, its place or its size |
| `shapeCreate` | Place a line, a rectangle or a circle: a rule under a title, a colored box behind a total |
| `shapeUpdate` | Change the colors, the outline, the place or the size of a line, a rectangle or a circle |
| `chartCreate` | Place a bar, line, pie or doughnut chart |
| `chartUpdate` | Change the data, the type, the title, the legend, the place or the size of a chart |
| `barcodeCreate` | Place a barcode, drawn at each render from a text or from a variable such as {{ order.number }} |
| `barcodeUpdate` | Change the value, the kind, the color, the place or the size of a barcode |
| `qrCodeCreate` | Place a QR code, drawn at each render from an address, a text or a variable such as {{ payment_url }} |
| `qrCodeUpdate` | Change the value, the colors, the place or the size of a QR code |

### Tables

| Tool | What it does |
|---|---|
| `tableCreate` | Place a table |
| `tableUpdate` | Change the look or the place of a whole table: width, row height, lines, header colors, font |
| `tableColumnCreate` | Add a column to a table, with its title and its cell in the row of data: a text, a photo, a barcode or a QR code |
| `tableColumnUpdate` | Change the title, the field, the type, the width or the alignment of a column, by its number (elementGet lists the columns) |
| `tableColumnDelete` | Delete a column of a table, by its number |
| `tableRowCreate` | Add a row to a table: a total, a subtotal, a fixed line |
| `tableRowUpdate` | Change the texts, the height or the look of a row, by its number (elementGet lists the rows, the header first) |
| `tableRowDelete` | Delete a row of a table, by its number, the header included |
| `tableCellUpdate` | Change the text or the look of one cell, by the numbers of its row and its column (a merged cell answers to every column it covers) |

### Pages

| Tool | What it does |
|---|---|
| `pageCreate` | Add a page to a PDF template, blank or from its HTML, with a format, margins and a mode of its own; the mode does not change later |
| `pageUpdate` | Change the format, the orientation, the margins or the background of a PDF page, the size or the background of an image |
| `pageMove` | Give a page of a PDF template another number |
| `pageDuplicate` | Copy a page of a PDF template with its elements, right after the first one |
| `pageDelete` | Delete a page of a PDF template with all it holds |

### Fonts, colors and words

| Tool | What it does |
|---|---|
| `fontList` | List the fonts a template can use: the ones of the editor and the ones the team uploaded |
| `colorReplace` | Replace a color by another everywhere in a template, or on one page: texts, backgrounds, borders, shapes and charts |
| `fontReplace` | Replace a font by another everywhere in a template, or give it one single font when find is left out |
| `textReplace` | Replace a word or a sentence wherever it is written in a template |

### A page in HTML

| Tool | What it does |
|---|---|
| `rulesGet` | Read the rules the HTML of a PDF or of an image follows (places in px, no layout in flex or grid, inline styles), and the presets of images |
| `htmlCheck` | Check the HTML of a page without saving it: what would refuse it and how to fix it, what is worth fixing, the layers of an image and the fields found in it |
| `htmlPreview` | Look at the HTML of a page before you save it, with data for a PDF or modifications for an image |
| `pageHtmlGet` | Read the whole HTML of a page, to write it again at once with pageHtmlSet: the style of its body can go back as it is |
| `pageHtmlSet` | Replace the whole HTML of a page (see rulesGet) |

### Versions

| Tool | What it does |
|---|---|
| `versionList` | List the saved versions of a template: number, tag, description and date |
| `versionCreate` | Save the draft as a version, under a tag such as prod or v1 |
| `versionUpdate` | Change the tag or the description of a version |
| `versionRestore` | Put the pages of a saved version back in the draft, in place of its pages |
| `versionDelete` | Delete a saved version for good |

### PDF files

| Tool | What it does |
|---|---|
| `pdfMerge` | Join two PDFs or more into one, in the order given, from their public addresses (costs 1 credit) |
| `pdfPageExtract` | Make a PDF with only some pages of another one, in the order given (1-3, 5) (costs 1 credit) |
| `pdfRotate` | Turn the pages of a PDF, all by the same angle or each one by its own (costs 1 credit) |

### Account

| Tool | What it does |
|---|---|
| `accountGet` | Read the credits the team has left, and the email of the account |
| `transactionList` | List the credits spent, bought and refunded, the latest first |

### The names of before

Until December 2026 the tools were named the other way round. A client that still calls `generate_pdf`, `generate_pdf_async`, `get_pdf_job_status`, `list_pdf_jobs`, `list_templates`, `get_template_fields`, `get_account_info`, `list_transactions`, `generate_image`, `get_template_layers`, `get_authoring_rules`, `validate_template`, `preview_template`, `create_template`, `update_template_html` and `get_template_html` is answered as before; the server does not list these names.

`author_template`, `revise_template` and `get_agent_job_status` were retired: they had TemplateFox write the template in place of your assistant. A client that still calls one of them gets an answer that says which tools to call instead; nothing is done and no credit is spent.

## Configuration

| Environment Variable | Required | Description |
|---|---|---|
| `TEMPLATEFOX_API_KEY` | stdio only | Your API key (starts with `sk_`). Get one at [app.templatefox.com/dashboard/api](https://app.templatefox.com/dashboard/api) |
| `TEMPLATEFOX_BASE_URL` | No | Override API base URL (default: `https://api.templatefox.com`) |
| `PORT` | No | Serve over HTTP on this port instead of stdio |
| `MCP_PUBLIC_URLS` | No | HTTP only: the public address(es) of the server, separated by spaces. OAuth discovery announces them (default: the TemplateFox addresses) |
| `OAUTH_ISSUER` | No | HTTP only: the OAuth authorization server (default: the API base URL) |
| `OPENAI_APPS_CHALLENGE` | No | HTTP only: the domain-verification token of OpenAI's plugin submission portal, served as plain text at `/.well-known/openai-apps-challenge`. Unset: no such page |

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

## Links

- [TemplateFox Documentation](https://templatefox.com/docs)
- [API Reference](https://api.templatefox.com/docs)
- [Get API Key](https://app.templatefox.com/dashboard/api)
- [GitHub](https://github.com/TemplateFoxPDF/mcp-server)

## License

MIT
