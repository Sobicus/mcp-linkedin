import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { TokenStore } from "../src/auth/tokenStore.js";
import type { Config } from "../src/config.js";
import { createServer } from "../src/server.js";
import { mockFetch, tempConfig } from "./helpers.js";

async function connect(config: Config, fetchImpl?: typeof fetch) {
  const server = createServer({ config, fetchImpl, openUrl: () => false });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

function text(result: Awaited<ReturnType<Client["callTool"]>>): string {
  return (result.content as Array<{ type: string; text: string }>)[0]!.text;
}

async function signIn(config: Config) {
  await new TokenStore(config.tokenPath).save({
    accessToken: "token",
    expiresAt: Date.now() + 30 * 86_400_000,
    scope: "openid profile w_member_social",
    memberId: "member-1",
    name: "Test User",
    obtainedAt: Date.now(),
  });
}

describe("MCP server", () => {
  it("lists the LinkedIn tools with annotations", async () => {
    const client = await connect(await tempConfig());
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "auth_status",
      "authenticate",
      "create_post",
      "delete_post",
      "get_profile",
      "sign_out",
      "upload_image",
    ]);
    expect(tools.find((t) => t.name === "delete_post")!.annotations?.destructiveHint).toBe(true);
  });

  it("returns a helpful error when not signed in", async () => {
    const client = await connect(await tempConfig());
    const result = await client.callTool({ name: "create_post", arguments: { text: "hi" } });
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/authenticate/);
  });

  it("publishes a post as the signed-in member", async () => {
    const config = await tempConfig();
    await signIn(config);
    const { impl, requests } = mockFetch({
      "POST https://api.linkedin.com/rest/posts": () =>
        new Response(null, { status: 201, headers: { "x-restli-id": "urn:li:share:42" } }),
    });
    const client = await connect(config, impl);

    const result = await client.callTool({ name: "create_post", arguments: { text: "Hello #mcp" } });

    expect(result.isError).toBeFalsy();
    expect(JSON.parse(text(result))).toMatchObject({ published: true, urn: "urn:li:share:42" });
    expect(requests[0]!.body).toMatchObject({ author: "urn:li:person:member-1" });
  });

  it("builds but does not send the request in dry-run mode", async () => {
    const config = await tempConfig({ MCP_LINKEDIN_DRY_RUN: "true" });
    const { impl, requests } = mockFetch({});
    const client = await connect(config, impl);

    const result = await client.callTool({
      name: "create_post",
      arguments: { text: "Draft", article_url: "https://example.com", article_title: "Example" },
    });

    expect(JSON.parse(text(result))).toMatchObject({
      dryRun: true,
      request: { commentary: "Draft", content: { article: { source: "https://example.com", title: "Example" } } },
    });
    expect(requests).toHaveLength(0);
  });

  it("rejects an image together with a link preview", async () => {
    const config = await tempConfig({ MCP_LINKEDIN_DRY_RUN: "true" });
    const client = await connect(config);
    const result = await client.callTool({
      name: "create_post",
      arguments: { text: "x", image_urn: "urn:li:image:1", article_url: "https://example.com" },
    });
    expect(result.isError).toBe(true);
  });

  it("reports auth status", async () => {
    const config = await tempConfig();
    await signIn(config);
    const client = await connect(config);
    const status = JSON.parse(text(await client.callTool({ name: "auth_status", arguments: {} })));
    expect(status).toMatchObject({ signedIn: true, name: "Test User", daysLeft: 29 });
  });
});
