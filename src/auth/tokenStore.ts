import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";

export const StoredTokenSchema = z.object({
  accessToken: z.string().min(1),
  /** Epoch milliseconds. */
  expiresAt: z.number(),
  scope: z.string().default(""),
  refreshToken: z.string().optional(),
  refreshTokenExpiresAt: z.number().optional(),
  /** OIDC subject: the member id used in urn:li:person:{sub}. */
  memberId: z.string().optional(),
  name: z.string().optional(),
  obtainedAt: z.number(),
});

export type StoredToken = z.infer<typeof StoredTokenSchema>;

/** Treat a token as expired this long before LinkedIn would reject it. */
const EXPIRY_SKEW_MS = 5 * 60 * 1000;

export class TokenStore {
  constructor(private readonly path: string) {}

  get filePath(): string {
    return this.path;
  }

  async load(): Promise<StoredToken | undefined> {
    let raw: string;
    try {
      raw = await readFile(this.path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
    const parsed = StoredTokenSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      throw new Error(`Token file ${this.path} is corrupted. Run "mcp-linkedin auth" again.`);
    }
    return parsed.data;
  }

  async save(token: StoredToken): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    await writeFile(this.path, JSON.stringify(token, null, 2), { encoding: "utf8", mode: 0o600 });
    // writeFile only applies the mode when it creates the file.
    await chmod(this.path, 0o600).catch(() => undefined);
  }

  async clear(): Promise<void> {
    await rm(this.path, { force: true });
  }
}

export function isExpired(token: Pick<StoredToken, "expiresAt">, now = Date.now()): boolean {
  return token.expiresAt - EXPIRY_SKEW_MS <= now;
}

export function canRefresh(token: StoredToken, now = Date.now()): boolean {
  if (!token.refreshToken) return false;
  return token.refreshTokenExpiresAt === undefined || token.refreshTokenExpiresAt > now;
}

export function daysLeft(token: Pick<StoredToken, "expiresAt">, now = Date.now()): number {
  return Math.max(0, Math.floor((token.expiresAt - now) / 86_400_000));
}
