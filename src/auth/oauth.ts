import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import { requireAppCredentials, type Config } from "../config.js";
import type { StoredToken } from "./tokenStore.js";

const AUTHORIZE_URL = "https://www.linkedin.com/oauth/v2/authorization";
const TOKEN_URL = "https://www.linkedin.com/oauth/v2/accessToken";
const USERINFO_URL = "https://api.linkedin.com/v2/userinfo";

/** How long the local callback server waits for the user to finish signing in. */
const DEFAULT_AUTH_TIMEOUT_MS = 5 * 60 * 1000;

interface TokenResponse {
  access_token: string;
  expires_in: number;
  scope?: string;
  refresh_token?: string;
  refresh_token_expires_in?: number;
}

interface UserInfo {
  sub: string;
  name?: string;
}

export function buildAuthorizationUrl(config: Config, state: string): string {
  const { clientId } = requireAppCredentials(config);
  const url = new URL(AUTHORIZE_URL);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", config.redirectUri);
  url.searchParams.set("state", state);
  url.searchParams.set("scope", config.scopes.join(" "));
  return url.toString();
}

export async function exchangeCode(
  config: Config,
  code: string,
  fetchImpl: typeof fetch = fetch,
): Promise<StoredToken> {
  const { clientId, clientSecret } = requireAppCredentials(config);
  const response = await postForm(fetchImpl, {
    grant_type: "authorization_code",
    code,
    redirect_uri: config.redirectUri,
    client_id: clientId,
    client_secret: clientSecret,
  });
  return withIdentity(toStoredToken(response), fetchImpl);
}

export async function refreshAccessToken(
  config: Config,
  refreshToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<StoredToken> {
  const { clientId, clientSecret } = requireAppCredentials(config);
  const response = await postForm(fetchImpl, {
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: clientId,
    client_secret: clientSecret,
  });
  return withIdentity(toStoredToken(response), fetchImpl);
}

export interface PendingAuthorization {
  /** Open this in a browser to sign in. */
  url: string;
  /** Resolves with the new token once LinkedIn redirects back to the local callback. */
  result: Promise<StoredToken>;
  cancel(): void;
}

/**
 * Starts a one-shot HTTP server on the redirect port and returns the URL to open.
 * The server closes itself after the first valid callback, an error or the timeout.
 */
export async function startAuthorization(
  config: Config,
  options: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<PendingAuthorization> {
  const state = randomBytes(16).toString("hex");
  const url = buildAuthorizationUrl(config, state);
  const timeoutMs = options.timeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS;

  let settle!: { resolve: (token: StoredToken) => void; reject: (error: Error) => void };
  const result = new Promise<StoredToken>((resolve, reject) => {
    settle = { resolve, reject };
  });

  const server: Server = createServer((req, res) => {
    const requestUrl = new URL(req.url ?? "/", config.redirectUri);
    if (requestUrl.pathname !== "/callback") {
      res.writeHead(404).end();
      return;
    }

    const params = requestUrl.searchParams;
    if (params.get("state") !== state) {
      res.writeHead(400, { "content-type": "text/html; charset=utf-8" }).end(page("Invalid state. Start sign-in again."));
      return;
    }

    const error = params.get("error");
    if (error) {
      const description = params.get("error_description") ?? error;
      res.writeHead(400, { "content-type": "text/html; charset=utf-8" }).end(page(`Sign-in failed: ${description}`));
      finish(new Error(`LinkedIn authorization failed: ${description}`));
      return;
    }

    const code = params.get("code");
    if (!code) {
      res.writeHead(400, { "content-type": "text/html; charset=utf-8" }).end(page("No authorization code received."));
      return;
    }

    exchangeCode(config, code, options.fetchImpl).then(
      (token) => {
        res
          .writeHead(200, { "content-type": "text/html; charset=utf-8" })
          .end(page("Signed in to LinkedIn. You can close this tab."));
        finish(undefined, token);
      },
      (exchangeError: Error) => {
        res.writeHead(500, { "content-type": "text/html; charset=utf-8" }).end(page(`Sign-in failed: ${exchangeError.message}`));
        finish(exchangeError);
      },
    );
  });

  const timer = setTimeout(() => finish(new Error("Timed out waiting for LinkedIn sign-in.")), timeoutMs);
  timer.unref();

  let done = false;
  function finish(error?: Error, token?: StoredToken): void {
    if (done) return;
    done = true;
    clearTimeout(timer);
    server.close();
    server.closeAllConnections();
    if (error) settle.reject(error);
    else settle.resolve(token!);
  }

  await new Promise<void>((resolve, reject) => {
    server.once("error", (error: NodeJS.ErrnoException) => {
      reject(
        error.code === "EADDRINUSE"
          ? new Error(`Port ${config.redirectPort} is busy. Set LINKEDIN_REDIRECT_PORT and update the app's redirect URL.`)
          : error,
      );
    });
    server.listen(config.redirectPort, "localhost", () => resolve());
  });

  return { url, result, cancel: () => finish(new Error("Sign-in cancelled.")) };
}

async function postForm(fetchImpl: typeof fetch, form: Record<string, string>): Promise<TokenResponse> {
  const response = await fetchImpl(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
  });
  const body = (await response.json().catch(() => ({}))) as Partial<TokenResponse> & {
    error?: string;
    error_description?: string;
  };
  if (!response.ok || !body.access_token || typeof body.expires_in !== "number") {
    const reason = body.error_description ?? body.error ?? `HTTP ${response.status}`;
    throw new Error(`LinkedIn token request failed: ${reason}`);
  }
  return body as TokenResponse;
}

function toStoredToken(response: TokenResponse, now = Date.now()): StoredToken {
  return {
    accessToken: response.access_token,
    expiresAt: now + response.expires_in * 1000,
    scope: response.scope ?? "",
    refreshToken: response.refresh_token,
    refreshTokenExpiresAt:
      response.refresh_token_expires_in !== undefined ? now + response.refresh_token_expires_in * 1000 : undefined,
    obtainedAt: now,
  };
}

async function withIdentity(token: StoredToken, fetchImpl: typeof fetch): Promise<StoredToken> {
  const response = await fetchImpl(USERINFO_URL, { headers: { authorization: `Bearer ${token.accessToken}` } });
  if (!response.ok) {
    throw new Error(`Signed in, but reading the profile failed (HTTP ${response.status}). Is the "openid profile" scope granted?`);
  }
  const info = (await response.json()) as UserInfo;
  return { ...token, memberId: info.sub, name: info.name };
}

function page(message: string): string {
  const safe = message.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<!doctype html><meta charset="utf-8"><title>mcp-linkedin</title>
<body style="font-family:system-ui,sans-serif;display:grid;place-items:center;height:100vh;margin:0">
<p style="font-size:1.1rem">${safe}</p></body>`;
}
