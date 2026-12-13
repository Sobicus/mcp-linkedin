// Manual check against the real LinkedIn API through the MCP protocol.
// Usage: node scripts/smoke.mjs <tool> '<json args>'   (run `npm run build` first)
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const [tool = "auth_status", rawArgs = "{}"] = process.argv.slice(2);

const transport = new StdioClientTransport({
  command: process.execPath,
  args: ["dist/cli.js"],
  env: { ...process.env },
  stderr: "inherit",
});
const client = new Client({ name: "smoke", version: "0.0.0" });
await client.connect(transport);

const result = await client.callTool({ name: tool, arguments: JSON.parse(rawArgs) });
for (const item of result.content) if (item.type === "text") console.log(item.text);
if (result.isError) process.exitCode = 1;
await client.close();
