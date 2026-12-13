# mcp-linkedin

An [MCP](https://modelcontextprotocol.io) server that lets AI assistants publish to your LinkedIn profile through the **official LinkedIn API** using OAuth 2.0. No scraping, no browser automation, no stored passwords.

> Not affiliated with or endorsed by LinkedIn.

## Tools

| Tool | What it does |
|---|---|
| `auth_status` | Who is signed in and how many days the token has left |
| `authenticate` | Opens LinkedIn sign-in in the browser and saves the token |
| `sign_out` | Deletes the stored token |
| `get_profile` | Name, email, picture and person URN of the signed-in member |
| `upload_image` | Uploads a local JPG/PNG/GIF and returns an image URN |
| `create_post` | Publishes a text post, optionally with one image or one link preview |
| `delete_post` | Deletes a post by URN |

`create_post` takes plain text. The server converts it to LinkedIn's [little text format](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/little-text-format), escaping `( ) [ ] { } < > @ * _ ~ | \` and turning `#words` into real hashtags. Without this, LinkedIn rejects posts or silently drops text in parentheses.

Every tool has MCP annotations (`readOnlyHint`, `destructiveHint`, ...), so clients can ask for confirmation before publishing or deleting.

## What the official API allows

The tools cover what a self-serve LinkedIn app can do with the `openid profile email w_member_social` scopes:

- ✅ Post as yourself (text, image, link preview), delete your posts, read your basic profile
- ❌ Read the feed, read your own posts or their analytics, messaging, search. These need partner-only access (`r_member_social`, Messaging API).

## Setup

### 1. Create a LinkedIn app

1. Go to <https://www.linkedin.com/developers/apps> and click **Create app**. LinkedIn requires a company page; a personal page you create for this works.
2. In **Products**, add **Sign In with LinkedIn using OpenID Connect** and **Share on LinkedIn**.
3. In **Auth → Authorized redirect URLs**, add `http://localhost:8765/callback`.
4. Copy the **Client ID** and **Primary Client Secret**.

### 2. Connect your MCP client

Claude Desktop (`claude_desktop_config.json`), Cursor, and other clients use the same shape:

```json
{
  "mcpServers": {
    "linkedin": {
      "command": "npx",
      "args": ["-y", "mcp-linkedin"],
      "env": {
        "LINKEDIN_CLIENT_ID": "your-client-id",
        "LINKEDIN_CLIENT_SECRET": "your-client-secret"
      }
    }
  }
}
```

Claude Code:

```bash
claude mcp add linkedin -e LINKEDIN_CLIENT_ID=... -e LINKEDIN_CLIENT_SECRET=... -- npx -y mcp-linkedin
```

### 3. Sign in

Ask the assistant to "connect my LinkedIn". It calls `authenticate` and your browser opens. Or sign in from a terminal:

```bash
LINKEDIN_CLIENT_ID=... LINKEDIN_CLIENT_SECRET=... npx mcp-linkedin auth
```

The token is saved to `~/.mcp-linkedin/token.json`, readable only by you. LinkedIn access tokens last **60 days**, and self-serve apps get no refresh tokens, so sign in again when `auth_status` says it expired. If LinkedIn returns a refresh token (some approved apps get one), the server refreshes automatically.

## Configuration

| Variable | Default | |
|---|---|---|
| `LINKEDIN_CLIENT_ID` | — | Required |
| `LINKEDIN_CLIENT_SECRET` | — | Required |
| `LINKEDIN_REDIRECT_PORT` | `8765` | Change the app's redirect URL to match |
| `LINKEDIN_API_VERSION` | `202611` | `YYYYMM`. LinkedIn supports each version for at least a year |
| `LINKEDIN_SCOPES` | `openid profile email w_member_social` | |
| `MCP_LINKEDIN_HOME` | `~/.mcp-linkedin` | Where the token is stored |
| `MCP_LINKEDIN_DRY_RUN` | `false` | Return the request that would be sent and publish nothing |

## CLI

```
mcp-linkedin            start the MCP server on stdio
mcp-linkedin auth       sign in and save the token
mcp-linkedin status     show sign-in status
mcp-linkedin logout     delete the token
```

## Use as a library

```ts
import { AuthSession, LinkedInClient, loadConfig, personUrn } from "mcp-linkedin";

const config = loadConfig();
const token = await new AuthSession(config).getToken();
const api = new LinkedInClient({ accessToken: token.accessToken, apiVersion: config.apiVersion });
await api.createPost(personUrn(token.memberId!), { text: "Hello from TypeScript #mcp" });
```

## Development

```bash
npm install
npm test             # unit and MCP protocol tests, no network
npm run build
npm run inspect      # open the server in MCP Inspector
cp .env.example .env # fill in credentials, then: npm run auth
```

Use `MCP_LINKEDIN_DRY_RUN=true` to try the tools without publishing anything.

To call a tool against the real API through the MCP protocol:

```bash
node scripts/smoke.mjs get_profile
MCP_LINKEDIN_DRY_RUN=true node scripts/smoke.mjs create_post '{"text":"Hello #mcp"}'
```

### Layout

```
src/
  cli.ts              entry point: stdio server and auth commands
  server.ts           MCP tool definitions
  config.ts           environment configuration
  auth/oauth.ts       authorization code flow with a one-shot localhost callback
  auth/session.ts     token lifecycle: load, refresh, sign in
  auth/tokenStore.ts  token file (0600)
  linkedin/client.ts  Posts, Images and userinfo endpoints
  linkedin/littleText.ts  commentary escaping and hashtags
```

## License

MIT
