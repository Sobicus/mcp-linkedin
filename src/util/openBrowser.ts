import { spawn } from "node:child_process";

/** Best-effort: opens a URL in the default browser. Never throws. */
export function openBrowser(url: string): boolean {
  if (!/^https:\/\//.test(url)) return false;
  const [command, args] =
    process.platform === "win32"
      ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(command, args, { stdio: "ignore", detached: true });
    child.on("error", () => undefined);
    child.unref();
    return true;
  } catch {
    return false;
  }
}
