import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, type Config } from "../src/config.js";

export interface RecordedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

type Handler = (request: RecordedRequest) => Response | Promise<Response>;

/** A fetch replacement that records requests and answers from a route table. */
export function mockFetch(routes: Record<string, Handler>) {
  const requests: RecordedRequest[] = [];
  const impl = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = input.toString();
    const method = (init.method ?? "GET").toUpperCase();
    const headers = Object.fromEntries(new Headers(init.headers).entries());
    let body: unknown = init.body;
    if (typeof init.body === "string") {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    const request = { url, method, headers, body };
    requests.push(request);

    const key = Object.keys(routes).find((route) => {
      const [routeMethod, routeUrl] = route.split(" ");
      return routeMethod === method && url.startsWith(routeUrl!);
    });
    if (!key) return new Response(`no route for ${method} ${url}`, { status: 599 });
    return routes[key]!(request);
  }) as typeof fetch;
  return { impl, requests };
}

export function json(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    ...init,
    headers: { "content-type": "application/json", ...(init.headers as Record<string, string>) },
  });
}

export async function tempConfig(overrides: NodeJS.ProcessEnv = {}): Promise<Config> {
  const home = await mkdtemp(join(tmpdir(), "mcp-linkedin-test-"));
  return loadConfig({
    LINKEDIN_CLIENT_ID: "client-id",
    LINKEDIN_CLIENT_SECRET: "client-secret",
    MCP_LINKEDIN_HOME: home,
    ...overrides,
  });
}
