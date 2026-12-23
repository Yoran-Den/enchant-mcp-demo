# Enchant MCP — read-only proof of concept

> **Unofficial demo.** An independent proof of concept, not an Enchant product
> and not affiliated with Enchant. It shows what an official Enchant MCP
> server could look like — and it already works.

Intercom ships an official hosted MCP server, so its users can ask Claude or
ChatGPT about their support queue without leaving the chat. Enchant users
who want the same today have to hand their API token — which Enchant's own
docs describe as giving "unrestricted access to your account data" — to a
third-party hosted MCP service. This demo gives Enchant the same capability
with the token never leaving your machine: list and inspect tickets, read
full conversations, summarize the queue, look up customers. **GET requests
only — nothing can be created, replied to, assigned, closed or deleted.**

*14 passing tests, MIT licensed. A founding-pilot offer to make this
Enchant's official server is at the [bottom](#from-demo-to-official-the-roadmap).*

## See it run (30 seconds, no account)

```bash
npm install && npm run demo
```

Real output from that command (mock fixture data):

```text
Enchant MCP demo (mock data, read-only)

User: How busy is support right now? Anything unassigned?
Assistant calls ticket_summary({})
Sampled 3 most recently updated ticket(s).
By state: open: 2, closed: 1
By channel: email: 2, chat: 1
Open and unassigned: 1
Oldest open ticket: #1001 [open] Charged twice for January (email, assigned to u-mary, updated 2026-12-22T11:40:00Z, id: t-1001)

User: Show me the open tickets.
Assistant calls list_tickets({"state":"open","sort":"-updated_at"})
2 ticket(s):
- #1002 [open] How do I export my data? (chat, unassigned, updated 2026-12-22T15:03:00Z, id: t-1002)
- #1001 [open] Charged twice for January (email, assigned to u-mary, updated 2026-12-22T11:40:00Z, id: t-1001)

User: What's happening on the duplicate-charge ticket?
Assistant calls get_ticket({"ticketId":"t-1001"})
Ticket #1001 [open] Charged twice for January
Type: email | Inbox: inbox-support | Created: 2026-12-22T09:12:00Z | Updated: 2026-12-22T11:40:00Z
Customer: Ana Rivera (email: ana@example.com)
Customer summary: Pro plan, renews in March
Assigned to: Mary Chen
Labels: Billing
Summary: Customer reports a duplicate charge and asks for a refund of one.

Conversation:
[2026-12-22T09:12:00Z] Ana Rivera (reply in): Hi, I was charged twice for January. Can you refund one of them?
[2026-12-22T11:40:00Z] Mary Chen (internal note): Duplicate confirmed in billing; refund queued, waiting on finance.
```

## Tools

All five tools are annotated `readOnlyHint: true` / `destructiveHint: false`;
the server only ever issues `GET` requests to Enchant's documented REST API
(endpoints verified against https://dev.enchant.com/api/v1, 2026-12-23).

| Tool | What it does |
| --- | --- |
| `list_tickets` | Tickets with state / inbox / assignee / channel / updated-since filters, sorting, pagination |
| `get_ticket` | One ticket in full: customer, assignee, labels, complete conversation incl. internal notes |
| `ticket_summary` | Queue snapshot from recent tickets: counts by state and channel, unassigned count, oldest open ticket |
| `search_customers` | Find a customer by exact email, or list recent customers |
| `list_users` | Team members (ids feed the `list_tickets` assignee filter) |

## Use it with your real Enchant account

Requirements: Node.js 18+.

```bash
npm install
npm run build
```

1. In Enchant, open your help desk settings → **Apps** and install the
   **API** app; copy its access token. Note your help desk identifier — the
   subdomain in `https://<site>.enchant.com`.
2. Pass both via environment variables — never commit them:

```bash
ENCHANT_SITE=<your-subdomain> ENCHANT_API_TOKEN=<your-token> npm start
```

### Connect Claude Desktop

Add to `claude_desktop_config.json` (adjust the path):

```json
{
  "mcpServers": {
    "enchant-demo": {
      "command": "node",
      "args": ["/absolute/path/to/enchant-mcp-demo/dist/index.js"],
      "env": { "ENCHANT_SITE": "<your-subdomain>", "ENCHANT_API_TOKEN": "<your-token>" }
    }
  }
}
```

For mock mode, replace the env with `{ "ENCHANT_MOCK": "1" }` and ask about
the open tickets.

### Connect Cursor

Add to `.cursor/mcp.json` with the same shape as above.

### Try asking

- "How busy is support right now? Anything open and unassigned?"
- "Show me open tickets updated since yesterday, oldest first."
- "Summarize ticket #1001 — what does the customer want and what have we told them?"
- "Do we have a customer with email ana@example.com? What do we know about them?"

## Security model

- **Read-only by construction.** Only these endpoints are implemented:
  `GET /tickets`, `GET /tickets/{id}` (with `embed=messages,customer,labels,user`),
  `GET /users`, `GET /customers`. There is no code path that issues a write
  request — no replies, no assignment changes, no closing tickets.
- **Your token stays local.** Read from `ENCHANT_API_TOKEN`, sent only to
  `https://<your-site>.enchant.com`, never logged. `ENCHANT_SITE` is
  validated as a bare subdomain so the token can't be pointed at another host.
- **Know the token's blast radius.** Per Enchant's docs, an API access token
  "gives the holder unrestricted access to your account data" and "should be
  guarded like a password" — it is not scope-limited, so the same token could
  reply to or delete tickets via other endpoints. This server never does,
  but treat the token like a password. Third-party hosted MCP servers ask
  users to hand this token to someone else's server; that trust gap is
  exactly what an official server with OAuth and read-only scopes would close.
- **Failure behavior.** 15s request timeout; bounded retries (2, with
  backoff and `Rate-Limit-Reset` support) on `429`/`5xx` only;
  `401`/`403`/`404` fail fast with a hint telling you what to fix. Enchant's
  limit is 100 credits/minute per account (embedding costs extra credits),
  burst 6 requests/second.

## From demo to official: the roadmap

| | This demo | Founding pilot | Official hosted version |
| --- | --- | --- | --- |
| Auth | API token in local config | API token, documented setup | OAuth sign-in, per-user, revocable* |
| Permissions | Read-only by code discipline | Read-only, audited tool set | Read-only scopes enforced server-side* |
| Hosting | User's machine (stdio) | Packaged stdio release | Hosted remote endpoint, zero install |
| Distribution | Manual config JSON | MCP Registry + Smithery listing | Claude / ChatGPT connector directories |
| Maintenance | Snapshot | 3 months included | Spec updates, monitoring, support |

\* OAuth and server-enforced scopes need cooperation with Enchant's own auth
system; scope and timeline are agreed with the Enchant team before work
starts — no promises the API can't keep.

**Founding pilot — $590 fixed, 7 days, no hourly billing.** For the first
few SaaS teams: this demo hardened into a production-ready read-only server
(stdio package) that Enchant can ship under its own name, Registry/Smithery
listing, setup docs for Claude and Cursor, and an acceptance checklist agreed
up front — paid 50% on start, 50% only after the checklist passes. Three
months of maintenance included, then $99/month, cancel anytime. The hosted
OAuth version (which is also what ChatGPT connectors require) is a second
phase, quoted fixed after a short scoping call (typically ~$1,490).

## Development

```bash
npm run demo    # mock-mode conversation, no account needed
npm test        # 14 unit tests (mock client + stubbed fetch)
npm run build   # TypeScript -> dist/
```

Layout: `src/enchant.ts` (API client + mock + formatting),
`src/tools.ts` (MCP tool registration), `src/index.ts` (stdio entry),
`scripts/demo.ts`, `test/tools.test.ts`.

MIT licensed. Built by [Den](https://github.com/Yoran-Den).
