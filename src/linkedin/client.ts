import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { toCommentary } from "./littleText.js";

const REST_BASE = "https://api.linkedin.com/rest";
const USERINFO_URL = "https://api.linkedin.com/v2/userinfo";

export type Visibility = "PUBLIC" | "CONNECTIONS";

export interface ArticleContent {
  url: string;
  title?: string;
  description?: string;
  /** urn:li:image:... uploaded via uploadImage. */
  thumbnail?: string;
}

export interface CreatePostInput {
  text: string;
  visibility?: Visibility;
  /** urn:li:image:... uploaded via uploadImage. */
  imageUrn?: string;
  imageAltText?: string;
  article?: ArticleContent;
  /** Convert #words to LinkedIn hashtags (default true). */
  hashtags?: boolean;
}

export interface CreatedPost {
  urn: string;
  url: string;
}

export interface Profile {
  memberId: string;
  personUrn: string;
  name?: string;
  givenName?: string;
  familyName?: string;
  email?: string;
  picture?: string;
  locale?: unknown;
}

export class LinkedInApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "LinkedInApiError";
  }
}

const IMAGE_TYPES: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
};

export interface LinkedInClientOptions {
  accessToken: string;
  apiVersion: string;
  fetchImpl?: typeof fetch;
}

/** Thin, typed wrapper over the LinkedIn REST endpoints available with w_member_social. */
export class LinkedInClient {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: LinkedInClientOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async getProfile(): Promise<Profile> {
    const response = await this.fetchImpl(USERINFO_URL, {
      headers: { authorization: `Bearer ${this.options.accessToken}` },
    });
    await ensureOk(response, "Reading profile");
    const info = (await response.json()) as Record<string, unknown>;
    const memberId = String(info.sub);
    return {
      memberId,
      personUrn: personUrn(memberId),
      name: info.name as string | undefined,
      givenName: info.given_name as string | undefined,
      familyName: info.family_name as string | undefined,
      email: info.email as string | undefined,
      picture: info.picture as string | undefined,
      locale: info.locale,
    };
  }

  /** Builds the exact request body sent to POST /rest/posts. Exposed for dry runs and tests. */
  buildPostBody(authorUrn: string, input: CreatePostInput): Record<string, unknown> {
    if (input.imageUrn && input.article) {
      throw new Error("A post can have either an image or an article link, not both.");
    }

    const body: Record<string, unknown> = {
      author: authorUrn,
      commentary: toCommentary(input.text, { hashtags: input.hashtags }),
      visibility: input.visibility ?? "PUBLIC",
      distribution: {
        feedDistribution: "MAIN_FEED",
        targetEntities: [],
        thirdPartyDistributionChannels: [],
      },
      lifecycleState: "PUBLISHED",
      isReshareDisabledByAuthor: false,
    };

    if (input.imageUrn) {
      body.content = {
        media: { id: input.imageUrn, ...(input.imageAltText ? { altText: input.imageAltText } : {}) },
      };
    } else if (input.article) {
      const { url, title, description, thumbnail } = input.article;
      body.content = {
        article: {
          source: url,
          ...(title ? { title } : {}),
          ...(description ? { description } : {}),
          ...(thumbnail ? { thumbnail } : {}),
        },
      };
    }
    return body;
  }

  async createPost(authorUrn: string, input: CreatePostInput): Promise<CreatedPost> {
    const response = await this.rest("/posts", {
      method: "POST",
      body: JSON.stringify(this.buildPostBody(authorUrn, input)),
    });
    await ensureOk(response, "Creating post");
    const urn = response.headers.get("x-restli-id");
    if (!urn) throw new LinkedInApiError(response.status, "LinkedIn did not return the id of the created post.");
    return { urn, url: postUrl(urn) };
  }

  async deletePost(postUrn: string): Promise<void> {
    if (!/^urn:li:(share|ugcPost):\d+$/.test(postUrn)) {
      throw new Error(`Expected a post URN like urn:li:share:123, got "${postUrn}".`);
    }
    const response = await this.rest(`/posts/${encodeURIComponent(postUrn)}`, {
      method: "DELETE",
      headers: { "x-restli-method": "DELETE" },
    });
    await ensureOk(response, "Deleting post");
  }

  /** Uploads a JPG, PNG or GIF from disk and returns its urn:li:image:... */
  async uploadImage(ownerUrn: string, filePath: string): Promise<string> {
    const contentType = IMAGE_TYPES[extname(filePath).toLowerCase()];
    if (!contentType) throw new Error(`Unsupported image type "${extname(filePath)}". Use JPG, PNG or GIF.`);
    const bytes = await readFile(filePath);

    const init = await this.rest("/images?action=initializeUpload", {
      method: "POST",
      body: JSON.stringify({ initializeUploadRequest: { owner: ownerUrn } }),
    });
    await ensureOk(init, "Initializing image upload");
    const { value } = (await init.json()) as { value: { uploadUrl: string; image: string } };

    const upload = await this.fetchImpl(value.uploadUrl, {
      method: "PUT",
      headers: { authorization: `Bearer ${this.options.accessToken}`, "content-type": contentType },
      body: bytes,
    });
    await ensureOk(upload, "Uploading image");
    return value.image;
  }

  private rest(path: string, init: RequestInit): Promise<Response> {
    return this.fetchImpl(`${REST_BASE}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${this.options.accessToken}`,
        "linkedin-version": this.options.apiVersion,
        "x-restli-protocol-version": "2.0.0",
        "content-type": "application/json",
        ...(init.headers as Record<string, string> | undefined),
      },
    });
  }
}

export function personUrn(memberId: string): string {
  return `urn:li:person:${memberId}`;
}

export function postUrl(postUrn: string): string {
  return `https://www.linkedin.com/feed/update/${postUrn}/`;
}

async function ensureOk(response: Response, action: string): Promise<void> {
  if (response.ok) return;
  const text = await response.text().catch(() => "");
  let details: unknown = text;
  let message = text.slice(0, 500);
  try {
    details = JSON.parse(text);
    const body = details as { message?: string; serviceErrorCode?: number };
    if (body.message) message = body.message;
  } catch {
    // not JSON
  }
  throw new LinkedInApiError(response.status, `${action} failed (HTTP ${response.status}): ${message || response.statusText}`, details);
}
