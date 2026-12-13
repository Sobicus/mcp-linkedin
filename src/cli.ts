#!/usr/bin/env node
import { existsSync } from "node:fs";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { AuthSession } from "./auth/session.js";
import { loadConfig } from "./config.js";
import { createServer } from "./server.js";
import { openBrowser } from "./util/openBrowser.js";
import { VERSION } from "./version.js";

const HELP = `mcp-linkedin ${VERSION}

Usage:
  mcp-linkedin            Start the MCP server on stdio (what MCP clients run)
  mcp-linkedin auth       Sign in to LinkedIn in the browser and save the token
  mcp-linkedin status     Show who is signed in and when the token expires
  mcp-linkedin logout     Delete the stored token

Environment:
  LINKEDIN_CLIENT_ID, LINKEDIN_CLIENT_SECRET   from https://www.linkedin.com/developers/apps
  LINKEDIN_REDIRECT_PORT                       default 8765 (redirect: http://localhost:8765/callback)
  LINKEDIN_API_VERSION                         default 202611
  MCP_LINKEDIN_HOME                            token folder, default ~/.mcp-linkedin
  MCP_LINKEDIN_DRY_RUN=true                    build requests without publishing
`;

async function main(): Promise<void> {
  // Convenience for local development; MCP clients pass env vars in their own config.
  if (existsSync(".env")) process.loadEnvFile(".env");

  const command = process.argv[2];
  const config = loadConfig();

  switch (command) {
    case undefined:
    case "serve": {
      const server = createServer({ config });
      await server.connect(new StdioServerTransport());
      console.error(`[mcp-linkedin] ${VERSION} running on stdio${config.dryRun ? " (dry run)" : ""}`);
      return;
    }
    case "auth": {
      const session = new AuthSession(config);
      const url = await session.beginSignIn();
      console.log(openBrowser(url) ? "Opened the browser to sign in. If it did not open, visit:" : "Open this URL to sign in:");
      console.log(`\n  ${url}\n`);
      console.log("Waiting for LinkedIn...");
      const token = await session.waitForSignIn();
      const days = Math.floor((token.expiresAt - Date.now()) / 86_400_000);
      console.log(`Signed in as ${token.name ?? token.memberId}. Token valid for ${days} days, saved to ${config.tokenPath}`);
      return;
    }
    case "status": {
      console.log(JSON.stringify(await new AuthSession(config).status(), null, 2));
      return;
    }
    case "logout": {
      await new AuthSession(config).signOut();
      console.log("Signed out.");
      return;
    }
    case "-v":
    case "--version":
      console.log(VERSION);
      return;
    case "-h":
    case "--help":
    case "help":
      console.log(HELP);
      return;
    default:
      console.error(`Unknown command "${command}".\n\n${HELP}`);
      process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
