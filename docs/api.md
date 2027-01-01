# API and MCP reference

Use MCP to read and write campaigns from an AI client or a script.

## MCP endpoint

The endpoint is `/api/mcp` on your CampaignRepo server. It takes JSON-RPC 2.0 over HTTP `POST`, one request per call, and answers in plain JSON. It reports protocol version `2024-11-05`. The code is in [route.ts](../app/api/mcp/route.ts).

## Tokens

Sign in, open the dashboard, find **MCP access tokens**, type a name and press **Mint token**. The token is shown once, so copy it then. You can revoke it from the same panel.

Send it in the `Authorization: Bearer` header. The server also accepts `?token=` or `?access_token=` in the URL, for clients that can't set headers. Prefer the header, because addresses end up in logs. A signed-in browser session works too.

## Example

List the tools, then call one. Replace the token and the address with yours.

```bash
TOKEN=crepo_your_token

curl -s http://localhost:3000/api/mcp \
  -H "Authorization: Bearer $TOKEN" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'

curl -s http://localhost:3000/api/mcp \
  -H "Authorization: Bearer $TOKEN" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"search_all_repos","arguments":{"query":"dragon"}}}'
```

A tool's answer is a text block in `result.content[0].text`. Most tools put JSON in that string. `get_repo_setup_instructions` returns a sentence.

The other methods are `initialize`, which works without a token, and `resources/list`, which returns your campaigns.

## Tools

`*` marks a required input. `campaignId` is the number in the campaign's URL. A `slug` is a page's file name in `wiki/pages` without `.md`. The `tools/list` answer has the full input schema, including the allowed values for `category`.

| Tool | What it does | Inputs | Who can use it |
|---|---|---|---|
| `search_campaign` | Searches one campaign | `campaignId`\*, `query`\* | Any member |
| `search_all_repos` | Searches all your campaigns | `query`\* | Any member |
| `get_page` | Reads one page | `campaignId`\*, `slug`\* | Any member |
| `create_page` | Creates one page, unapproved | `campaignId`\*, `name`\*, `category`, `content` | GM or owner |
| `create_pages` | Creates many unapproved pages in one commit | `campaignId`\*, `pages`\* (each with `name`\*, `category`, `content`) | GM or owner |
| `propose_page_update` | Changes a page and marks it unapproved | `campaignId`\*, `slug`\*, `content`, `frontmatter` | GM or owner |
| `update_pages` | Changes frontmatter on many pages together | `campaignId`\*, `updates`\* (each with `slug`\*, `category`, `frontmatter`) | GM or owner |
| `list_templates` | Lists the campaign's templates | `campaignId`\* | GM or owner |
| `create_template` | Creates a template, already approved | `campaignId`\*, `name`\*, `gameType`, `category`, `summary`, `tags`, `content` | GM or owner |
| `list_media` | Lists media files with Markdown links | `campaignId`\* | GM or owner |
| `upload_media` | Uploads a file to the media folder | `campaignId`\*, `fileName`\*, `base64`\*, `alt` | GM or owner |
| `get_campaign_graph` | Returns page relationships and the timeline | `campaignId`\* | Any member |
| `list_review_queue` | Lists unapproved and rejected pages | `campaignId`\* | GM or owner |
| `review_page` | Approves or rejects a page | `campaignId`\*, `slug`\*, `decision`\* (`approved` or `rejected`) | GM or owner |
| `get_repo_setup_instructions` | Returns instructions for setting up the campaign's files | `campaignId`\* | Any member |

## Who can see what

| Caller | Result |
|---|---|
| Owner or GM | All tools |
| Player | The `Any member` tools |
| Signed in, not a member of that campaign | Search finds nothing in it. Other tools fail |
| No valid token and not signed in | `401` with JSON-RPC error `-32001`. `initialize` still answers |

A player sees a page only if it is both `visibility: players` and `approvalStatus: approved`.

## Writing pages

- Pages from `create_page`, `create_pages` and `propose_page_update` wait for a GM to approve them.
- `update_pages` keeps each page's status unless you send a new `approvalStatus`. It lists slugs it couldn't find under `missing`, and pages waiting for a conflict choice under `conflicts`.
- `create_template` is approved straight away.
- For bulk work, use `create_pages` and `update_pages`. Each sends all its pages in one commit, so GitHub doesn't slow you down.
- A page's slug comes from its name. `create_pages` never replaces a page: it skips names already in use and lists them under `existing`. `create_page` replaces a page with the same slug in a local folder campaign, so search first.
- `upload_media` may convert a PNG or JPEG to WebP and change the extension. Link with the `markdown` or `path` it returns.

## Limits

- A failed tool call throws. You get an HTTP error, not a JSON-RPC error object. An unknown tool name is different: it returns `404` with JSON-RPC error `-32601`.
- In GitHub campaigns, `update_pages`, `propose_page_update` and `review_page` save at once and upload within 15 minutes. `syncPending` is `true` while an upload is waiting. Other writes go straight to storage and aren't retried. [architecture.md](architecture.md) explains how saves made in the app are handled.

## HTTP routes

The app's other routes serve its own screens. They are internal and can change without notice. Only the sync, repair and muted tags routes also accept an API token.
