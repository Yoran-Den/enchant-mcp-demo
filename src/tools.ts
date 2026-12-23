import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  formatCustomer,
  formatTicket,
  formatTicketLine,
  type EnchantClient,
} from "./enchant.js";

function textResult(text: string) {
  return { content: [{ type: "text" as const, text }] };
}

function errorResult(err: unknown) {
  return {
    content: [
      { type: "text" as const, text: `Error: ${err instanceof Error ? err.message : String(err)}` },
    ],
    isError: true,
  };
}

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, openWorldHint: true } as const;

const isoDateTime = z
  .string()
  .refine((v) => !Number.isNaN(Date.parse(v)), "must be an ISO 8601 date-time, e.g. 2026-12-01T00:00:00Z")
  .describe("Only tickets updated since this ISO 8601 date-time (UTC)");

export function createServer(client: EnchantClient): McpServer {
  const server = new McpServer({ name: "enchant-mcp-demo", version: "0.1.0" });

  server.registerTool(
    "list_tickets",
    {
      description:
        "List Enchant tickets, most recent first by default, with optional filters " +
        "(state, inbox, assignee, channel type, updated-since). Start here to find " +
        "the ticket id other tools need, or to answer 'what's open / unassigned / new?'.",
      inputSchema: {
        state: z.enum(["open", "hold", "closed"]).optional().describe("Ticket state filter"),
        inboxId: z.string().min(1).optional().describe("Only tickets in this inbox"),
        userId: z.string().min(1).optional().describe("Only tickets assigned to this user id (from list_users)"),
        type: z
          .enum(["email", "chat", "phone", "sms", "whatsapp", "web", "twitter", "twitter_dm", "fb_messenger", "instagram_dm", "call"])
          .optional()
          .describe("Channel the ticket came in on"),
        sinceUpdatedAt: isoDateTime.optional(),
        perPage: z.number().int().min(1).max(100).optional().describe("Max tickets to return (1-100, default 10)"),
        page: z.number().int().min(1).max(10_000).optional().describe("Page number, starting from 1"),
        sort: z
          .enum(["updated_at", "-updated_at", "created_at", "-created_at"])
          .optional()
          .describe("Sort order (default: newest created first; use -updated_at for recently active)"),
      },
      annotations: READ_ONLY,
    },
    async (params) => {
      try {
        const tickets = await client.listTickets(params);
        if (tickets.length === 0) return textResult("No tickets match those filters.");
        return textResult(
          [`${tickets.length} ticket(s):`, ...tickets.map(formatTicketLine)].join("\n"),
        );
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "get_ticket",
    {
      description:
        "Get one ticket in full: subject, state, customer, assignee, labels and the " +
        "complete conversation (customer replies, agent replies and internal notes).",
      inputSchema: {
        ticketId: z.string().min(1).describe("The ticket id, from list_tickets"),
      },
      annotations: READ_ONLY,
    },
    async ({ ticketId }) => {
      try {
        return textResult(formatTicket(await client.getTicket(ticketId)));
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "ticket_summary",
    {
      description:
        "Summarize the current ticket load from a sample of recent tickets: counts by " +
        "state and channel, how many are unassigned, and the oldest still-open ticket. " +
        "Useful for 'how busy is support right now and what's slipping?'.",
      inputSchema: {
        sinceUpdatedAt: isoDateTime.optional(),
        sampleSize: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe("Recent tickets to sample (1-100, default 100)"),
      },
      annotations: READ_ONLY,
    },
    async ({ sinceUpdatedAt, sampleSize }) => {
      try {
        const tickets = await client.listTickets({
          perPage: sampleSize ?? 100,
          sort: "-updated_at",
          sinceUpdatedAt,
        });
        if (tickets.length === 0) return textResult("No tickets in the sample window.");
        const by = (key: (t: (typeof tickets)[number]) => string) => {
          const counts = new Map<string, number>();
          for (const t of tickets) counts.set(key(t), (counts.get(key(t)) ?? 0) + 1);
          return [...counts.entries()]
            .sort((a, b) => b[1] - a[1])
            .map(([k, n]) => `${k}: ${n}`)
            .join(", ");
        };
        const unassigned = tickets.filter((t) => !t.user_id && t.state === "open");
        const open = tickets
          .filter((t) => t.state === "open")
          .sort((a, b) => (a.created_at ?? "").localeCompare(b.created_at ?? ""));
        const lines = [
          `Sampled ${tickets.length} most recently updated ticket(s)${sinceUpdatedAt ? ` since ${sinceUpdatedAt}` : ""}.`,
          `By state: ${by((t) => t.state)}`,
          `By channel: ${by((t) => t.type ?? "unknown")}`,
          `Open and unassigned: ${unassigned.length}`,
        ];
        if (open.length > 0) {
          lines.push(`Oldest open ticket: ${formatTicketLine(open[0]).replace(/^- /, "")}`);
        }
        return textResult(lines.join("\n"));
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "search_customers",
    {
      description:
        "Find Enchant customers by exact email address, or list recent customers when " +
        "no email is given. Returns name, contact details and the customer summary note.",
      inputSchema: {
        email: z.string().email().optional().describe("Exact email address to look up"),
        perPage: z.number().int().min(1).max(100).optional().describe("Max customers to return (1-100, default 10)"),
        page: z.number().int().min(1).max(10_000).optional().describe("Page number, starting from 1"),
      },
      annotations: READ_ONLY,
    },
    async (params) => {
      try {
        const customers = await client.listCustomers(params);
        if (customers.length === 0) {
          return textResult(
            params.email ? `No customer found with email ${params.email}.` : "No customers found.",
          );
        }
        return textResult(
          [`${customers.length} customer(s):`, ...customers.map(formatCustomer)].join("\n"),
        );
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "list_users",
    {
      description:
        "List the help desk team members (id, name, email). Use the ids to filter " +
        "list_tickets by assignee.",
      inputSchema: {},
      annotations: READ_ONLY,
    },
    async () => {
      try {
        const users = await client.listUsers();
        if (users.length === 0) return textResult("No users found in this help desk.");
        return textResult(
          users
            .map((u) => `- ${[u.first_name, u.last_name].filter(Boolean).join(" ") || u.id} <${u.email ?? "?"}> (id: ${u.id})`)
            .join("\n"),
        );
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  return server;
}
