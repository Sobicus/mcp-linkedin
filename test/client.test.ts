import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LinkedInApiError, LinkedInClient } from "../src/linkedin/client.js";
import { json, mockFetch } from "./helpers.js";

const AUTHOR = "urn:li:person:abc123";

function client(fetchImpl: typeof fetch) {
  return new LinkedInClient({ accessToken: "token", apiVersion: "202611", fetchImpl });
}

describe("LinkedInClient.createPost", () => {
  it("sends a versioned request and returns the post URN from x-restli-id", async () => {
    const { impl, requests } = mockFetch({
      "POST https://api.linkedin.com/rest/posts": () =>
        new Response(null, { status: 201, headers: { "x-restli-id": "urn:li:share:7001" } }),
    });

    const post = await client(impl).createPost(AUTHOR, { text: "Hello (world) #mcp" });

    expect(post).toEqual({ urn: "urn:li:share:7001", url: "https://www.linkedin.com/feed/update/urn:li:share:7001/" });
    const [request] = requests;
    expect(request!.headers).toMatchObject({
      authorization: "Bearer token",
      "linkedin-version": "202611",
      "x-restli-protocol-version": "2.0.0",
    });
    expect(request!.body).toEqual({
      author: AUTHOR,
      commentary: "Hello \\(world\\) {hashtag|\\#|mcp}",
      visibility: "PUBLIC",
      distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
      lifecycleState: "PUBLISHED",
      isReshareDisabledByAuthor: false,
    });
  });

  it("attaches an article preview", () => {
    const body = client(fetch).buildPostBody(AUTHOR, {
      text: "Read this",
      article: { url: "https://example.com/a", title: "A" },
    });
    expect(body.content).toEqual({ article: { source: "https://example.com/a", title: "A" } });
  });

  it("refuses image and article together", () => {
    expect(() =>
      client(fetch).buildPostBody(AUTHOR, { text: "x", imageUrn: "urn:li:image:1", article: { url: "https://e.com" } }),
    ).toThrow(/either an image or an article/);
  });

  it("surfaces LinkedIn error messages", async () => {
    const { impl } = mockFetch({
      "POST https://api.linkedin.com/rest/posts": () =>
        json({ message: "Not enough permissions", status: 403 }, { status: 403 }),
    });
    const error = await client(impl).createPost(AUTHOR, { text: "x" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LinkedInApiError);
    expect((error as LinkedInApiError).status).toBe(403);
    expect((error as Error).message).toContain("Not enough permissions");
  });
});

describe("LinkedInClient.uploadImage", () => {
  it("initializes the upload, PUTs the bytes and returns the image URN", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mcp-linkedin-img-"));
    const file = join(dir, "pic.png");
    await writeFile(file, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    const { impl, requests } = mockFetch({
      "POST https://api.linkedin.com/rest/images?action=initializeUpload": () =>
        json({ value: { uploadUrl: "https://upload.example/1", image: "urn:li:image:XYZ", uploadUrlExpiresAt: 0 } }),
      "PUT https://upload.example/1": () => new Response(null, { status: 201 }),
    });

    await expect(client(impl).uploadImage(AUTHOR, file)).resolves.toBe("urn:li:image:XYZ");
    expect(requests[0]!.body).toEqual({ initializeUploadRequest: { owner: AUTHOR } });
    expect(requests[1]!.headers["content-type"]).toBe("image/png");
  });

  it("rejects unsupported formats before calling LinkedIn", async () => {
    const { impl, requests } = mockFetch({});
    await expect(client(impl).uploadImage(AUTHOR, "photo.webp")).rejects.toThrow(/Unsupported image type/);
    expect(requests).toHaveLength(0);
  });
});

describe("LinkedInClient.deletePost", () => {
  it("URL-encodes the URN", async () => {
    const { impl, requests } = mockFetch({
      "DELETE https://api.linkedin.com/rest/posts/": () => new Response(null, { status: 204 }),
    });
    await client(impl).deletePost("urn:li:share:7001");
    expect(requests[0]!.url).toBe("https://api.linkedin.com/rest/posts/urn%3Ali%3Ashare%3A7001");
  });

  it("validates the URN", async () => {
    await expect(client(fetch).deletePost("7001")).rejects.toThrow(/Expected a post URN/);
  });
});
