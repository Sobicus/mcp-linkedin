import { homedir } from "node:os";
import { join } from "node:path";

export const DEFAULT_API_VERSION = "202611";
export const DEFAULT_REDIRECT_PORT = 8765;

/** Scopes available to any app with the self-serve OIDC + "Share on LinkedIn" products. */
export const DEFAULT_SCOPES = ["openid", "profile", "email", "w_member_social"] as const;

export interface Config {
  clientId: string | undefined;
  clientSecret: string | undefined;
  redirectPort: number;
  redirectUri: string;
  apiVersion: string;
  scopes: readonly string[];
  homeDir: string;
  tokenPath: string;
  dryRun: boolean;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const redirectPort = parsePort(env.LINKEDIN_REDIRECT_PORT) ?? DEFAULT_REDIRECT_PORT;
  const homeDir = env.MCP_LINKEDIN_HOME?.trim() || join(homedir(), ".mcp-linkedin");
  const apiVersion = env.LINKEDIN_API_VERSION?.trim() || DEFAULT_API_VERSION;

  if (!/^\d{6}$/.test(apiVersion)) {
    throw new Error(`LINKEDIN_API_VERSION must look like YYYYMM, got "${apiVersion}"`);
  }

  return {
    clientId: env.LINKEDIN_CLIENT_ID?.trim() || undefined,
    clientSecret: env.LINKEDIN_CLIENT_SECRET?.trim() || undefined,
    redirectPort,
    redirectUri: `http://localhost:${redirectPort}/callback`,
    apiVersion,
    scopes: env.LINKEDIN_SCOPES?.trim() ? env.LINKEDIN_SCOPES.trim().split(/[\s,]+/) : DEFAULT_SCOPES,
    homeDir,
    tokenPath: join(homeDir, "token.json"),
    dryRun: isTruthy(env.MCP_LINKEDIN_DRY_RUN),
  };
}

export function requireAppCredentials(config: Config): { clientId: string; clientSecret: string } {
  if (!config.clientId || !config.clientSecret) {
    throw new Error(
      "LINKEDIN_CLIENT_ID and LINKEDIN_CLIENT_SECRET are not set. " +
        "Create an app at https://www.linkedin.com/developers/apps and pass them as environment variables.",
    );
  }
  return { clientId: config.clientId, clientSecret: config.clientSecret };
}

function parsePort(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`LINKEDIN_REDIRECT_PORT must be a valid port, got "${value}"`);
  }
  return port;
}

function isTruthy(value: string | undefined): boolean {
  return ["1", "true", "yes", "on"].includes(value?.trim().toLowerCase() ?? "");
}
