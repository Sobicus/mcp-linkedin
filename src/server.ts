import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { AuthSession } from "./auth/session.js";
import type { Config } from "./config.js";
import { LinkedInClient, personUrn, type CreatePostInput } from "./linkedin/client.js";
import { MAX_COMMENTARY_LENGTH } from "./linkedin/littleText.js";
import { openBrowser } from "./util/openBrowser.js";
import { VERSION } from "./version.js";

export interface ServerDeps {
  config: Config;
  session?: AuthSession;
  fetchImpl?: typeof fetch;
  /** Opens the sign-in URL. Defaults to the system browser. */
  openUrl?: (url: string) => boolean;
}

export function createServer(deps: ServerDeps): McpServer {
  const { config } = deps;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const session = deps.session ?? new AuthSession(config, undefined, fetchImpl);
  const openUrl = deps.openUrl ?? openBrowser;

  const server = new McpServer(
    { name: "mcp-linkedin", version: VERSION },
    {
      instructions:
        "Publishes to the signed-in member's LinkedIn profile through the official API. " +
        "Check auth_status first; if not signed in, call authenticate and ask the user to finish sign-in in the browser. " +
        "Posts go live immediately: confirm the final text with the user before calling create_post.",
    },
  );

  async function client(): Promise<{ api: LinkedInClient; author: string }> {
    const token = await session.getToken();
    const api = new LinkedInClient({ accessToken: token.accessToken, apiVersion: config.apiVersion, fetchImpl });
    const memberId = token.memberId ?? (await api.getProfile()).memberId;
    return { api, author: personUrn(memberId) };
  }

  server.registerTool(
    "auth_status",
    {
      title: "LinkedIn sign-in status",
      description: "Shows whether a LinkedIn account is connected, whose it is and when the token expires.",
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    () => run(async () => ({ ...(await session.status()), signInInProgress: session.signInInProgress, dryRun: config.dryRun })),
  );

  server.registerTool(
    "authenticate",
    {
      title: "Sign in to LinkedIn",
      description:
        "Starts LinkedIn sign-in (OAuth 2.0). Opens the browser and returns the sign-in URL. " +
        "The token is saved once the user approves access; then call auth_status to confirm.",
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    () =>
      run(async () => {
        const url = await session.beginSignIn((error) => {
          if (error) console.error(`[mcp-linkedin] sign-in failed: ${error.message}`);
          else console.error("[mcp-linkedin] signed in");
        });
        const opened = openUrl(url);
        return {
          url,
          browserOpened: opened,
          next: opened
            ? "Finish sign-in in the browser tab that opened, then call auth_status."
            : "Open the URL in a browser, approve access, then call auth_status.",
        };
      }),
  );

  server.registerTool(
    "sign_out",
    {
      title: "Sign out of LinkedIn",
      description: "Deletes the stored LinkedIn token from this computer.",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    () =>
      run(async () => {
        await session.signOut();
        return { signedOut: true };
      }),
  );

  server.registerTool(
    "get_profile",
    {
      title: "Get LinkedIn profile",
      description: "Returns the signed-in member's name, email, picture and person URN.",
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    () =>
      run(async () => {
        const { api } = await client();
        return api.getProfile();
      }),
  );

  server.registerTool(
    "upload_image",
    {
      title: "Upload image",
      description:
        "Uploads a JPG, PNG or GIF from a local file path and returns an image URN to pass to create_post as image_urn.",
      inputSchema: {
        path: z.string().min(1).describe("Absolute path to a .jpg, .jpeg, .png or .gif file"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    ({ path }) =>
      run(async () => {
        if (config.dryRun) return { dryRun: true, imageUrn: "urn:li:image:DRY_RUN", path };
        const { api, author } = await client();
        return { imageUrn: await api.uploadImage(author, path) };
      }),
  );

  server.registerTool(
    "create_post",
    {
      title: "Publish LinkedIn post",
      description:
        "Publishes a post on the signed-in member's profile. Plain text: special characters are escaped " +
        "automatically and #words become hashtags. Optionally attach one image (image_path or image_urn) " +
        "or one link preview (article_url). The post is public immediately.",
      inputSchema: {
        text: z.string().min(1).max(MAX_COMMENTARY_LENGTH).describe("Post text, plain text with line breaks"),
        visibility: z.enum(["PUBLIC", "CONNECTIONS"]).default("PUBLIC").describe("Who can see the post"),
        image_path: z.string().optional().describe("Local image file to upload and attach"),
        image_urn: z.string().regex(/^urn:li:image:/).optional().describe("Image already uploaded with upload_image"),
        image_alt_text: z.string().max(4086).optional().describe("Alt text for the image"),
        article_url: z.url().optional().describe("Link to attach as an article preview"),
        article_title: z.string().max(400).optional().describe("Title for the link preview (LinkedIn does not fetch it)"),
        article_description: z.string().max(4086).optional().describe("Description for the link preview"),
        hashtags: z.boolean().default(true).describe("Turn #words into LinkedIn hashtags"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    (args) =>
      run(async () => {
        if (args.image_path && args.image_urn) throw new Error("Pass either image_path or image_urn, not both.");
        const hasImage = Boolean(args.image_path || args.image_urn);
        if (hasImage && args.article_url) throw new Error("A post can have an image or a link preview, not both.");

        const input: CreatePostInput = {
          text: args.text,
          visibility: args.visibility,
          imageAltText: args.image_alt_text,
          hashtags: args.hashtags,
          imageUrn: args.image_urn,
          article: args.article_url
            ? { url: args.article_url, title: args.article_title, description: args.article_description }
            : undefined,
        };

        if (config.dryRun) {
          const preview = new LinkedInClient({ accessToken: "dry-run", apiVersion: config.apiVersion, fetchImpl });
          if (args.image_path) input.imageUrn = "urn:li:image:DRY_RUN";
          return { dryRun: true, request: preview.buildPostBody("urn:li:person:DRY_RUN", input) };
        }

        const { api, author } = await client();
        if (args.image_path) input.imageUrn = await api.uploadImage(author, args.image_path);
        const post = await api.createPost(author, input);
        return { published: true, ...post };
      }),
  );

  server.registerTool(
    "delete_post",
    {
      title: "Delete LinkedIn post",
      description: "Deletes a post of the signed-in member by its URN (urn:li:share:... or urn:li:ugcPost:...).",
      inputSchema: {
        post_urn: z.string().regex(/^urn:li:(share|ugcPost):\d+$/).describe("URN returned by create_post"),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    ({ post_urn }) =>
      run(async () => {
        if (config.dryRun) return { dryRun: true, deleted: post_urn };
        const { api } = await client();
        await api.deletePost(post_urn);
        return { deleted: post_urn };
      }),
  );

  return server;
}

async function run(action: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    const result = await action();
    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { isError: true, content: [{ type: "text", text: message }] };
  }
}
