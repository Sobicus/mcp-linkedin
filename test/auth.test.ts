import { describe, expect, it } from "vitest";
import { buildAuthorizationUrl, startAuthorization } from "../src/auth/oauth.js";
import { AuthRequiredError, AuthSession } from "../src/auth/session.js";
import { isExpired, TokenStore } from "../src/auth/tokenStore.js";
import { json, mockFetch, tempConfig } from "./helpers.js";

const DAY = 86_400_000;

function tokenRoutes() {
  return mockFetch({
    "POST https://www.linkedin.com/oauth/v2/accessToken": () =>
      json({ access_token: "new-token", expires_in: 60 * 24 * 3600, scope: "openid,profile,email,w_member_social" }),
    "GET https://api.linkedin.com/v2/userinfo": () => json({ sub: "member-1", name: "Test User" }),
  });
}

describe("OAuth", () => {
  it("builds the authorization URL with scopes and redirect", async () => {
    const config = await tempConfig();
    const url = new URL(buildAuthorizationUrl(config, "state-1"));
    expect(url.origin + url.pathname).toBe("https://www.linkedin.com/oauth/v2/authorization");
    expect(url.searchParams.get("client_id")).toBe("client-id");
    expect(url.searchParams.get("redirect_uri")).toBe("http://localhost:8765/callback");
    expect(url.searchParams.get("scope")).toBe("openid profile email w_member_social");
    expect(url.searchParams.get("state")).toBe("state-1");
  });

  it("completes the local callback flow and stores identity", async () => {
    const config = await tempConfig({ LINKEDIN_REDIRECT_PORT: "18765" });
    const { impl, requests } = tokenRoutes();
    const pending = await startAuthorization(config, { fetchImpl: impl });
    const state = new URL(pending.url).searchParams.get("state");

    const bad = await fetch(`http://localhost:18765/callback?code=abc&state=wrong`);
    expect(bad.status).toBe(400);

    const ok = await fetch(`http://localhost:18765/callback?code=abc&state=${state}`);
    expect(ok.status).toBe(200);

    const token = await pending.result;
    expect(token).toMatchObject({ accessToken: "new-token", memberId: "member-1", name: "Test User" });
    expect(token.expiresAt - Date.now()).toBeGreaterThan(59 * DAY);
    const form = new URLSearchParams(requests[0]!.body as string);
    expect(form.get("grant_type")).toBe("authorization_code");
    expect(form.get("code")).toBe("abc");
  });

  it("rejects when the user denies access", async () => {
    const config = await tempConfig({ LINKEDIN_REDIRECT_PORT: "18766" });
    const pending = await startAuthorization(config, { fetchImpl: tokenRoutes().impl });
    const state = new URL(pending.url).searchParams.get("state");
    const failure = pending.result.catch((e: Error) => e);
    await fetch(`http://localhost:18766/callback?error=user_cancelled_login&state=${state}`);
    expect((await failure as Error).message).toContain("user_cancelled_login");
  });
});

describe("AuthSession", () => {
  it("requires sign-in when no token is stored", async () => {
    const session = new AuthSession(await tempConfig());
    await expect(session.getToken()).rejects.toBeInstanceOf(AuthRequiredError);
    await expect(session.status()).resolves.toMatchObject({ signedIn: false });
  });

  it("reports an expired token without refresh as signed out", async () => {
    const config = await tempConfig();
    const store = new TokenStore(config.tokenPath);
    await store.save({ accessToken: "old", expiresAt: Date.now() - 1000, scope: "", obtainedAt: 0 });
    const session = new AuthSession(config, store);
    await expect(session.getToken()).rejects.toThrow(/expired/);
    await expect(session.status()).resolves.toMatchObject({ signedIn: false });
  });

  it("refreshes an expired token when a refresh token is available", async () => {
    const config = await tempConfig();
    const store = new TokenStore(config.tokenPath);
    await store.save({ accessToken: "old", expiresAt: Date.now() - 1000, scope: "", refreshToken: "r1", obtainedAt: 0 });
    const { impl, requests } = tokenRoutes();
    const token = await new AuthSession(config, store, impl).getToken();
    expect(token.accessToken).toBe("new-token");
    expect(new URLSearchParams(requests[0]!.body as string).get("grant_type")).toBe("refresh_token");
    expect((await store.load())!.accessToken).toBe("new-token");
  });

  it("treats tokens close to expiry as expired", () => {
    expect(isExpired({ expiresAt: Date.now() + 60_000 })).toBe(true);
    expect(isExpired({ expiresAt: Date.now() + DAY })).toBe(false);
  });
});
