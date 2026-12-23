/**
 * One-command demo: runs the server in mock mode and plays a realistic
 * assistant conversation against it. No Enchant account or token needed.
 *   npm run demo
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { MockEnchantClient } from "../src/enchant.js";
import { createServer } from "../src/tools.js";

const server = createServer(new MockEnchantClient());
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
const client = new Client({ name: "demo", version: "0.1.0" });
await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

async function ask(question: string, tool: string, args: Record<string, unknown>) {
  console.log(`\nUser: ${question}`);
  console.log(`Assistant calls ${tool}(${JSON.stringify(args)})`);
  const result = await client.callTool({ name: tool, arguments: args });
  const content = result.content as Array<{ type: string; text?: string }>;
  console.log(content.map((c) => c.text ?? "").join("\n"));
}

console.log("Enchant MCP demo (mock data, read-only)");
await ask("How busy is support right now? Anything unassigned?", "ticket_summary", {});
await ask("Show me the open tickets.", "list_tickets", { state: "open", sort: "-updated_at" });
await ask("What's happening on the duplicate-charge ticket?", "get_ticket", { ticketId: "t-1001" });
await client.close();
