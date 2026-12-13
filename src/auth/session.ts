import type { Config } from "../config.js";
import { refreshAccessToken, startAuthorization, type PendingAuthorization } from "./oauth.js";
import { canRefresh, daysLeft, isExpired, TokenStore, type StoredToken } from "./tokenStore.js";

export class AuthRequiredError extends Error {
  constructor(message = 'Not signed in to LinkedIn. Call the "authenticate" tool or run "mcp-linkedin auth".') {
    super(message);
    this.name = "AuthRequiredError";
  }
}

export type AuthStatus =
  | { signedIn: false; reason: string }
  | { signedIn: true; name?: string; memberId?: string; expiresAt: string; daysLeft: number; scopes: string[]; refreshable: boolean };

/** Owns the stored token: loads it, refreshes it when possible and runs the browser sign-in. */
export class AuthSession {
  private pending: PendingAuthorization | undefined;

  constructor(
    private readonly config: Config,
    private readonly store: TokenStore = new TokenStore(config.tokenPath),
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  /** Returns a usable token or throws AuthRequiredError. */
  async getToken(): Promise<StoredToken> {
    const token = await this.store.load();
    if (!token) throw new AuthRequiredError();
    if (!isExpired(token)) return token;

    if (canRefresh(token)) {
      const refreshed = await refreshAccessToken(this.config, token.refreshToken!, this.fetchImpl);
      await this.store.save(refreshed);
      return refreshed;
    }
    throw new AuthRequiredError("The LinkedIn token has expired. Sign in again to get a new one.");
  }

  async status(): Promise<AuthStatus> {
    const token = await this.store.load();
    if (!token) return { signedIn: false, reason: "No token stored." };
    if (isExpired(token) && !canRefresh(token)) return { signedIn: false, reason: "The token has expired." };
    return {
      signedIn: true,
      name: token.name,
      memberId: token.memberId,
      expiresAt: new Date(token.expiresAt).toISOString(),
      daysLeft: daysLeft(token),
      scopes: token.scope.split(/[\s,]+/).filter(Boolean),
      refreshable: canRefresh(token),
    };
  }

  /**
   * Starts browser sign-in. The token is saved in the background when the user finishes.
   * A second call while one is in progress returns the same URL.
   */
  async beginSignIn(onDone?: (error?: Error) => void): Promise<string> {
    if (this.pending) return this.pending.url;

    const pending = await startAuthorization(this.config, { fetchImpl: this.fetchImpl });
    this.pending = pending;
    pending.result
      .then((token) => this.store.save(token))
      .then(
        () => onDone?.(),
        (error: Error) => onDone?.(error),
      )
      .finally(() => {
        if (this.pending === pending) this.pending = undefined;
      });
    return pending.url;
  }

  /** Waits for the sign-in started by beginSignIn. */
  async waitForSignIn(): Promise<StoredToken> {
    if (!this.pending) throw new Error("No sign-in in progress.");
    const token = await this.pending.result;
    await this.store.save(token);
    return token;
  }

  get signInInProgress(): boolean {
    return this.pending !== undefined;
  }

  async signOut(): Promise<void> {
    this.pending?.cancel();
    await this.store.clear();
  }
}
