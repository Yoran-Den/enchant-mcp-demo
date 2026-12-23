import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { EnchantApiClient, MockEnchantClient, plainText } from "../src/enchant.js";
import { createServer } from "../src/tools.js";

async function connectedClient() {
  const server = createServer(new MockEnchantClient());
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "0.0.1" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

function textOf(result: Awaited<ReturnType<Client["callTool"]>>): string {
  const content = result.content as Array<{ type: string; text?: string }>;
  return content.map((c) => c.text ?? "").join("\n");
}

test("registers exactly the five read-only tools, all annotated readOnlyHint", async () => {
  const client = await connectedClient();
  const { tools } = await client.listTools();
  assert.deepEqual(
    tools.map((t) => t.name).sort(),
    ["get_ticket", "list_tickets", "list_users", "search_customers", "ticket_summary"],
  );
  for (const tool of tools) {
    assert.equal(tool.annotations?.readOnlyHint, true, `${tool.name} must be read-only`);
    assert.equal(tool.annotations?.destructiveHint, false, `${tool.name} must not be destructive`);
  }
});

test("list_tickets filters by state and shows assignment", async () => {
  const client = await connectedClient();
  const text = textOf(
    await client.callTool({ name: "list_tickets", arguments: { state: "open", sort: "-updated_at" } }),
  );
  assert.match(text, /2 ticket\(s\)/);
  assert.match(text, /Charged twice for January/);
  assert.match(text, /unassigned/);
  assert.doesNotMatch(text, /Password reset/);
});

test("get_ticket returns the full conversation including internal notes", async () => {
  const client = await connectedClient();
  const text = textOf(await client.callTool({ name: "get_ticket", arguments: { ticketId: "t-1001" } }));
  assert.match(text, /Ticket #1001 \[open\] Charged twice/);
  assert.match(text, /Customer: Ana Rivera \(email: ana@example\.com\)/);
  assert.match(text, /Labels: Billing/);
  assert.match(text, /internal note/);
  assert.match(text, /refund queued/);
});

test("ticket_summary counts states, channels and unassigned", async () => {
  const client = await connectedClient();
  const text = textOf(await client.callTool({ name: "ticket_summary", arguments: {} }));
  assert.match(text, /By state: open: 2, closed: 1/);
  assert.match(text, /By channel: email: 2, chat: 1/);
  assert.match(text, /Open and unassigned: 1/);
  assert.match(text, /Oldest open ticket: #1001/);
});

test("search_customers finds by exact email and reports misses", async () => {
  const client = await connectedClient();
  const hit = textOf(
    await client.callTool({ name: "search_customers", arguments: { email: "ana@example.com" } }),
  );
  assert.match(hit, /Ana Rivera/);
  assert.match(hit, /Pro plan/);
  const miss = textOf(
    await client.callTool({ name: "search_customers", arguments: { email: "nobody@example.com" } }),
  );
  assert.match(miss, /No customer found/);
});

test("list_users returns team members with ids", async () => {
  const client = await connectedClient();
  const text = textOf(await client.callTool({ name: "list_users", arguments: {} }));
  assert.match(text, /Mary Chen <mary@example\.com> \(id: u-mary\)/);
});

test("invalid arguments are rejected by schema validation", async () => {
  const client = await connectedClient();
  const badPage = await client.callTool({
    name: "list_tickets",
    arguments: { perPage: 500 },
  });
  assert.equal(badPage.isError, true);
  const badDate = await client.callTool({
    name: "list_tickets",
    arguments: { sinceUpdatedAt: "last tuesday" },
  });
  assert.equal(badDate.isError, true);
  const badEmail = await client.callTool({
    name: "search_customers",
    arguments: { email: "not-an-email" },
  });
  assert.equal(badEmail.isError, true);
});

test("missing site/token produces clear, actionable errors (no network call)", async () => {
  const savedSite = process.env.ENCHANT_SITE;
  const savedToken = process.env.ENCHANT_API_TOKEN;
  delete process.env.ENCHANT_SITE;
  delete process.env.ENCHANT_API_TOKEN;
  try {
    const noSite = new EnchantApiClient({
      fetchFn: async () => {
        throw new Error("fetch must not be called without config");
      },
    });
    await assert.rejects(() => noSite.listTickets(), /ENCHANT_SITE is not set/);
    const noToken = new EnchantApiClient({
      site: "acme",
      fetchFn: async () => {
        throw new Error("fetch must not be called without a token");
      },
    });
    await assert.rejects(() => noToken.listTickets(), /ENCHANT_API_TOKEN is not set/);
    const badSite = new EnchantApiClient({ site: "https://acme.enchant.com", token: "t" });
    await assert.rejects(() => badSite.listTickets(), /not a valid help desk identifier/);
  } finally {
    if (savedSite !== undefined) process.env.ENCHANT_SITE = savedSite;
    if (savedToken !== undefined) process.env.ENCHANT_API_TOKEN = savedToken;
  }
});

test("API client sends Bearer auth to the documented endpoints (stubbed fetch)", async () => {
  const calls: Array<{ url: string; auth: string | null; method?: string }> = [];
  const stubFetch = (async (url: URL | string, init?: RequestInit) => {
    calls.push({
      url: String(url),
      auth: new Headers(init?.headers).get("Authorization"),
      method: init?.method,
    });
    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
  const client = new EnchantApiClient({ site: "acme", token: "test-token", fetchFn: stubFetch });
  await client.listTickets({ state: "open", perPage: 25, sort: "-updated_at" });
  await client.getTicket("51e6e9");
  await client.listCustomers({ email: "ana@example.com" });
  assert.equal(calls.length, 3);
  for (const c of calls) {
    assert.equal(c.method, "GET");
    assert.equal(c.auth, "Bearer test-token");
  }
  assert.match(calls[0].url, /^https:\/\/acme\.enchant\.com\/api\/v1\/tickets\?/);
  assert.match(calls[0].url, /state=open/);
  assert.match(calls[0].url, /per_page=25/);
  assert.match(calls[1].url, /\/tickets\/51e6e9\?embed=messages%2Ccustomer%2Clabels%2Cuser/);
  assert.match(calls[2].url, /contacts\.type=email/);
  assert.match(calls[2].url, /contacts\.value=ana%40example\.com/);
});

test("429 is retried honoring Rate-Limit-Reset and then succeeds", async () => {
  let calls = 0;
  const sleeps: number[] = [];
  const stubFetch = (async () => {
    calls++;
    if (calls === 1) {
      return new Response("rate limited", { status: 429, headers: { "Rate-Limit-Reset": "2" } });
    }
    return new Response(JSON.stringify([{ id: "t1", state: "open" }]), { status: 200 });
  }) as typeof fetch;
  const client = new EnchantApiClient({
    site: "acme",
    token: "t",
    fetchFn: stubFetch,
    sleepFn: async (ms) => { sleeps.push(ms); },
  });
  const tickets = await client.listTickets();
  assert.equal(tickets[0].id, "t1");
  assert.equal(calls, 2);
  assert.deepEqual(sleeps, [2000]);
});

test("401 fails fast with an actionable hint and no retry", async () => {
  let calls = 0;
  const stubFetch = (async () => {
    calls++;
    return new Response("unauthorized", { status: 401 });
  }) as typeof fetch;
  const client = new EnchantApiClient({ site: "acme", token: "bad", fetchFn: stubFetch, sleepFn: async () => {} });
  await assert.rejects(() => client.listTickets(), /401.*ENCHANT_API_TOKEN is correct/s);
  assert.equal(calls, 1);
});

test("persistent 5xx exhausts retries and explains itself", async () => {
  let calls = 0;
  const stubFetch = (async () => {
    calls++;
    return new Response("oops", { status: 503 });
  }) as typeof fetch;
  const client = new EnchantApiClient({ site: "acme", token: "t", fetchFn: stubFetch, sleepFn: async () => {} });
  await assert.rejects(() => client.listTickets(), /503.*already retried/s);
  assert.equal(calls, 3);
});

test("404 hints at verifying IDs and the site subdomain", async () => {
  const stubFetch = (async () => new Response("not found", { status: 404 })) as typeof fetch;
  const client = new EnchantApiClient({ site: "acme", token: "t", fetchFn: stubFetch, sleepFn: async () => {} });
  await assert.rejects(() => client.getTicket("nope"), /404.*list_tickets.*ENCHANT_SITE/s);
});

test("plainText strips HTML from message bodies", () => {
  assert.equal(plainText("<p>Hi there,<br>thanks!</p>", true), "Hi there,\nthanks!");
  assert.equal(plainText("plain & simple", false), "plain & simple");
  assert.equal(plainText(undefined), "(no body)");
});
