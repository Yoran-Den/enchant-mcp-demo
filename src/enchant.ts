/**
 * Minimal read-only client for the Enchant REST API.
 *
 * Endpoints verified against Enchant's official API reference
 * (https://dev.enchant.com/api/v1), checked 2026-12-23:
 *   GET /tickets            (filters: state, inbox_id, user_id, label_id,
 *                            type, spam, trash, since_created_at,
 *                            since_updated_at, page, per_page 0-100, sort)
 *   GET /tickets/{id}       (embed: user, inbox, customer, labels, messages)
 *   GET /users
 *   GET /customers          (contacts.type / contacts.value lookup, paging)
 *   GET /customers/{id}
 * Base URL: https://{site}.enchant.com/api/v1 where {site} is the help
 * desk identifier. Auth: Authorization: Bearer <access token> — each API
 * app instance installed in help desk settings has its own token.
 * Rate limit: 100 credits/minute per account (embedding/counting cost
 * extra credits), burst limit 6 requests/second; 429 responses carry a
 * Rate-Limit-Reset header (seconds until reset).
 *
 * This client intentionally implements GET requests only. Per Enchant's
 * docs, an API access token gives unrestricted access to account data and
 * should be guarded like a password — it is not scope-limited, so the
 * read-only guarantee comes from this code never issuing a write request.
 */

export interface Ticket {
  id: string;
  number?: number;
  customer_id?: string;
  user_id?: string | null;
  inbox_id?: string;
  label_ids?: string[];
  state: string;
  subject?: string | null;
  type?: string;
  spam?: boolean;
  trash?: boolean;
  updated_at?: string;
  created_at?: string;
  summary?: string | null;
  messages?: Message[];
  customer?: Customer;
  labels?: Array<{ id: string; name: string }>;
  user?: User | null;
  [key: string]: unknown;
}

export interface Message {
  id: string;
  type: string; // "reply" | "note"
  direction?: string; // "in" | "out" (replies)
  from_name?: string | null;
  from?: string | null;
  to?: string | null;
  body?: string;
  htmlized?: boolean;
  user_id?: string | null;
  attachments?: Array<{ id: string; name: string; size: number; type: string }>;
  created_at?: string;
  [key: string]: unknown;
}

export interface User {
  id: string;
  first_name?: string;
  last_name?: string;
  email?: string;
  [key: string]: unknown;
}

export interface Customer {
  id: string;
  first_name?: string | null;
  last_name?: string | null;
  summary?: string | null;
  contacts?: Array<{ id: string; type: string; value: string }>;
  [key: string]: unknown;
}

export interface ListTicketsParams {
  state?: "open" | "hold" | "closed";
  inboxId?: string;
  userId?: string;
  type?: string;
  sinceUpdatedAt?: string;
  perPage?: number;
  page?: number;
  sort?: "updated_at" | "-updated_at" | "created_at" | "-created_at";
}

export interface EnchantClient {
  listTickets(params?: ListTicketsParams): Promise<Ticket[]>;
  getTicket(ticketId: string): Promise<Ticket>;
  listUsers(): Promise<User[]>;
  listCustomers(params?: { email?: string; perPage?: number; page?: number }): Promise<Customer[]>;
}

export class EnchantApiClient implements EnchantClient {
  private readonly token: string | undefined;
  private readonly site: string | undefined;
  private readonly fetchFn: typeof fetch;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly maxRetries: number;
  private readonly timeoutMs: number;

  constructor(opts?: {
    token?: string;
    site?: string;
    fetchFn?: typeof fetch;
    sleepFn?: (ms: number) => Promise<void>;
    maxRetries?: number;
    timeoutMs?: number;
  }) {
    this.token = opts?.token ?? process.env.ENCHANT_API_TOKEN;
    this.site = opts?.site ?? process.env.ENCHANT_SITE;
    this.fetchFn = opts?.fetchFn ?? fetch;
    this.sleepFn = opts?.sleepFn ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.maxRetries = opts?.maxRetries ?? 2;
    this.timeoutMs = opts?.timeoutMs ?? 15_000;
  }

  private baseUrl(): string {
    if (!this.site) {
      throw new Error(
        "ENCHANT_SITE is not set. Set it to your help desk identifier — " +
          "the subdomain in https://<site>.enchant.com — via the ENCHANT_SITE " +
          "environment variable. To try the demo without an account, set ENCHANT_MOCK=1.",
      );
    }
    if (!/^[a-z0-9][a-z0-9-]*$/i.test(this.site)) {
      throw new Error(
        `ENCHANT_SITE "${this.site}" is not a valid help desk identifier. ` +
          "Use just the subdomain, e.g. ENCHANT_SITE=acme for https://acme.enchant.com.",
      );
    }
    return `https://${this.site}.enchant.com/api/v1`;
  }

  private async get<T>(path: string, query?: Record<string, string | number | undefined>): Promise<T> {
    const base = this.baseUrl();
    if (!this.token) {
      throw new Error(
        "ENCHANT_API_TOKEN is not set. Install the API app from the apps tab " +
          "of your Enchant help desk settings to get an access token, and pass " +
          "it to this server via the ENCHANT_API_TOKEN environment variable. " +
          "To try the demo without an account, set ENCHANT_MOCK=1.",
      );
    }
    const url = new URL(`${base}${path}`);
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v !== undefined) url.searchParams.set(k, String(v));
    }

    // Bounded retries for transient failures only (429 rate limit, 5xx).
    // Auth/client errors fail fast with an actionable hint. All requests are
    // idempotent GETs, so retrying is safe.
    let lastError: Error | undefined;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      let res: Response;
      try {
        res = await this.fetchFn(url, {
          method: "GET",
          headers: { Authorization: `Bearer ${this.token}`, Accept: "application/json" },
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (err) {
        const timedOut = err instanceof Error && err.name === "TimeoutError";
        lastError = new Error(
          timedOut
            ? `Enchant API request timed out after ${this.timeoutMs}ms on GET ${path}. Check your network connection and retry.`
            : `Could not reach the Enchant API on GET ${path} (${err instanceof Error ? err.message : String(err)}). Check your network connection and that ENCHANT_SITE is your help desk subdomain.`,
        );
        if (attempt < this.maxRetries) {
          await this.sleepFn(500 * 2 ** attempt);
          continue;
        }
        throw lastError;
      }

      if (res.ok) return (await res.json()) as T;

      const body = (await res.text().catch(() => "")).slice(0, 300);
      const retryable = res.status === 429 || res.status >= 500;
      if (retryable && attempt < this.maxRetries) {
        // Enchant signals the wait via Rate-Limit-Reset (seconds); fall back
        // to Retry-After, then exponential backoff. Cap the wait at 10s.
        const reset = Number(res.headers.get("rate-limit-reset") ?? res.headers.get("retry-after"));
        const waitMs = Number.isFinite(reset) && reset > 0
          ? Math.min(reset * 1000, 10_000)
          : 500 * 2 ** attempt;
        await this.sleepFn(waitMs);
        continue;
      }
      const hint =
        res.status === 401 || res.status === 403
          ? " Check that ENCHANT_API_TOKEN is correct and not revoked (help desk settings -> apps -> API app), and that ENCHANT_SITE matches the help desk the token belongs to."
          : res.status === 404
            ? " The ticket or customer ID was not found — call list_tickets or search_customers to verify IDs, and check ENCHANT_SITE is your help desk subdomain."
            : res.status === 429
              ? " Enchant allows 100 credits/minute per account (burst 6 requests/second); this server already retried — wait for the rate limit to reset and try again."
              : res.status >= 500
                ? " This looks like an Enchant-side error; this server already retried — try again in a minute."
                : res.status === 400
                  ? " Check the parameters (timestamps must be UTC ISO 8601, per_page between 0 and 100)."
                  : "";
      throw new Error(`Enchant API ${res.status} on GET ${path}: ${body}${hint}`);
    }
    throw lastError ?? new Error(`Enchant API request failed on GET ${path}`);
  }

  listTickets(params: ListTicketsParams = {}): Promise<Ticket[]> {
    return this.get<Ticket[]>("/tickets", {
      state: params.state,
      inbox_id: params.inboxId,
      user_id: params.userId,
      type: params.type,
      since_updated_at: params.sinceUpdatedAt,
      per_page: params.perPage,
      page: params.page,
      sort: params.sort,
    });
  }

  getTicket(ticketId: string): Promise<Ticket> {
    // Embedding costs extra rate-limit credits; these four are the ones an
    // assistant needs to answer "what's happening on this ticket?".
    return this.get<Ticket>(`/tickets/${encodeURIComponent(ticketId)}`, {
      embed: "messages,customer,labels,user",
    });
  }

  listUsers(): Promise<User[]> {
    return this.get<User[]>("/users");
  }

  listCustomers(params: { email?: string; perPage?: number; page?: number } = {}): Promise<Customer[]> {
    return this.get<Customer[]>("/customers", {
      ...(params.email
        ? { "contacts.type": "email", "contacts.value": params.email }
        : {}),
      per_page: params.perPage,
      page: params.page,
    });
  }
}

/** Fixture data so the demo runs end-to-end with no Enchant account. */
export class MockEnchantClient implements EnchantClient {
  private readonly users: User[] = [
    { id: "u-mary", first_name: "Mary", last_name: "Chen", email: "mary@example.com" },
    { id: "u-john", first_name: "John", last_name: "Smith", email: "john@example.com" },
  ];

  private readonly customers: Customer[] = [
    {
      id: "c-ana",
      first_name: "Ana",
      last_name: "Rivera",
      summary: "Pro plan, renews in March",
      contacts: [{ id: "ct-1", type: "email", value: "ana@example.com" }],
    },
    {
      id: "c-ben",
      first_name: "Ben",
      last_name: "Okafor",
      summary: null,
      contacts: [{ id: "ct-2", type: "email", value: "ben@example.com" }],
    },
  ];

  private readonly tickets: Ticket[] = [
    {
      id: "t-1001",
      number: 1001,
      customer_id: "c-ana",
      user_id: "u-mary",
      inbox_id: "inbox-support",
      label_ids: ["lbl-billing"],
      state: "open",
      subject: "Charged twice for January",
      type: "email",
      spam: false,
      trash: false,
      created_at: "2026-12-22T09:12:00Z",
      updated_at: "2026-12-22T11:40:00Z",
      summary: "Customer reports a duplicate charge and asks for a refund of one.",
      labels: [{ id: "lbl-billing", name: "Billing" }],
      customer: this.customers[0],
      user: this.users[0],
      messages: [
        {
          id: "m-1",
          type: "reply",
          direction: "in",
          from_name: "Ana Rivera",
          from: "ana@example.com",
          to: "support@example.com",
          body: "Hi, I was charged twice for January. Can you refund one of them?",
          htmlized: false,
          user_id: null,
          attachments: [],
          created_at: "2026-12-22T09:12:00Z",
        },
        {
          id: "m-2",
          type: "note",
          from_name: "Mary Chen",
          body: "Duplicate confirmed in billing; refund queued, waiting on finance.",
          htmlized: false,
          user_id: "u-mary",
          attachments: [],
          created_at: "2026-12-22T11:40:00Z",
        },
      ],
    },
    {
      id: "t-1002",
      number: 1002,
      customer_id: "c-ben",
      user_id: null,
      inbox_id: "inbox-support",
      label_ids: [],
      state: "open",
      subject: "How do I export my data?",
      type: "chat",
      spam: false,
      trash: false,
      created_at: "2026-12-22T15:03:00Z",
      updated_at: "2026-12-22T15:03:00Z",
      summary: "Asking where the data export option lives.",
      labels: [],
      customer: this.customers[1],
      user: null,
      messages: [
        {
          id: "m-3",
          type: "reply",
          direction: "in",
          from_name: "Ben Okafor",
          from: "ben@example.com",
          body: "Where do I export all my data? I can't find the button.",
          htmlized: false,
          user_id: null,
          attachments: [],
          created_at: "2026-12-22T15:03:00Z",
        },
      ],
    },
    {
      id: "t-1003",
      number: 1003,
      customer_id: "c-ana",
      user_id: "u-john",
      inbox_id: "inbox-support",
      label_ids: ["lbl-bug"],
      state: "closed",
      subject: "Password reset link expired",
      type: "email",
      spam: false,
      trash: false,
      created_at: "2026-12-20T08:30:00Z",
      updated_at: "2026-12-20T10:05:00Z",
      summary: "Reset link expired before use; resolved with a fresh link.",
      labels: [{ id: "lbl-bug", name: "Bug" }],
      customer: this.customers[0],
      user: this.users[1],
      messages: [
        {
          id: "m-4",
          type: "reply",
          direction: "in",
          from_name: "Ana Rivera",
          from: "ana@example.com",
          body: "The password reset link says expired.",
          htmlized: false,
          user_id: null,
          attachments: [],
          created_at: "2026-12-20T08:30:00Z",
        },
        {
          id: "m-5",
          type: "reply",
          direction: "out",
          from_name: "John Smith",
          to: "ana@example.com",
          body: "Sorry about that — I've sent a fresh link, valid for 24 hours.",
          htmlized: false,
          user_id: "u-john",
          attachments: [],
          created_at: "2026-12-20T10:05:00Z",
        },
      ],
    },
  ];

  async listTickets(params: ListTicketsParams = {}): Promise<Ticket[]> {
    let rows = this.tickets.map(({ messages, customer, labels, user, ...rest }) => rest as Ticket);
    if (params.state) rows = rows.filter((t) => t.state === params.state);
    if (params.inboxId) rows = rows.filter((t) => t.inbox_id === params.inboxId);
    if (params.userId) rows = rows.filter((t) => t.user_id === params.userId);
    if (params.type) rows = rows.filter((t) => t.type === params.type);
    if (params.sinceUpdatedAt) rows = rows.filter((t) => (t.updated_at ?? "") >= params.sinceUpdatedAt!);
    const sort = params.sort ?? "-created_at";
    const field = sort.replace("-", "") as "created_at" | "updated_at";
    rows.sort((a, b) =>
      sort.startsWith("-")
        ? (b[field] ?? "").localeCompare(a[field] ?? "")
        : (a[field] ?? "").localeCompare(b[field] ?? ""),
    );
    const perPage = params.perPage ?? 10;
    const page = params.page ?? 1;
    return rows.slice((page - 1) * perPage, page * perPage);
  }

  async getTicket(ticketId: string): Promise<Ticket> {
    const ticket = this.tickets.find((t) => t.id === ticketId);
    if (!ticket) throw new Error(`Ticket not found: ${ticketId} (mock data)`);
    return ticket;
  }

  async listUsers(): Promise<User[]> {
    return this.users;
  }

  async listCustomers(params: { email?: string; perPage?: number; page?: number } = {}): Promise<Customer[]> {
    let rows = [...this.customers];
    if (params.email) {
      rows = rows.filter((c) =>
        c.contacts?.some((ct) => ct.type === "email" && ct.value === params.email),
      );
    }
    const perPage = params.perPage ?? 10;
    const page = params.page ?? 1;
    return rows.slice((page - 1) * perPage, page * perPage);
  }
}

export function createClientFromEnv(): EnchantClient {
  return process.env.ENCHANT_MOCK === "1" ? new MockEnchantClient() : new EnchantApiClient();
}

/** Strip HTML tags/entities from message bodies for model-friendly text. */
export function plainText(body: string | undefined, htmlized?: boolean): string {
  if (!body) return "(no body)";
  if (!htmlized) return body.trim();
  return body
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function formatTicketLine(t: Ticket): string {
  const who = t.user_id ? `assigned to ${t.user_id}` : "unassigned";
  return `- #${t.number ?? t.id} [${t.state}] ${t.subject ?? "(no subject)"} (${t.type ?? "?"}, ${who}, updated ${t.updated_at ?? "?"}, id: ${t.id})`;
}

/** Compact, model-friendly rendering of one ticket with its conversation. */
export function formatTicket(t: Ticket): string {
  const lines = [
    `Ticket #${t.number ?? t.id} [${t.state}] ${t.subject ?? "(no subject)"}`,
    `Type: ${t.type ?? "?"} | Inbox: ${t.inbox_id ?? "?"} | Created: ${t.created_at ?? "?"} | Updated: ${t.updated_at ?? "?"}`,
  ];
  if (t.customer) {
    const name = [t.customer.first_name, t.customer.last_name].filter(Boolean).join(" ") || t.customer.id;
    const contact = t.customer.contacts?.map((c) => `${c.type}: ${c.value}`).join(", ");
    lines.push(`Customer: ${name}${contact ? ` (${contact})` : ""}`);
    if (t.customer.summary) lines.push(`Customer summary: ${t.customer.summary}`);
  }
  lines.push(`Assigned to: ${t.user ? `${t.user.first_name ?? ""} ${t.user.last_name ?? ""}`.trim() || t.user.id : t.user_id ?? "unassigned"}`);
  if (t.labels && t.labels.length > 0) lines.push(`Labels: ${t.labels.map((l) => l.name).join(", ")}`);
  if (t.summary) lines.push(`Summary: ${t.summary}`);
  if (t.messages && t.messages.length > 0) {
    lines.push("", "Conversation:");
    for (const m of t.messages) {
      const kind = m.type === "note" ? "internal note" : m.direction === "out" ? "reply out" : "reply in";
      const from = m.from_name ?? m.from ?? (m.user_id ? `user ${m.user_id}` : "customer");
      lines.push(`[${m.created_at ?? "?"}] ${from} (${kind}): ${plainText(m.body, m.htmlized)}`);
      for (const a of m.attachments ?? []) {
        lines.push(`  attachment: ${a.name} (${a.type}, ${a.size} bytes, id: ${a.id})`);
      }
    }
  }
  return lines.join("\n");
}

export function formatCustomer(c: Customer): string {
  const name = [c.first_name, c.last_name].filter(Boolean).join(" ") || "(no name)";
  const contacts = c.contacts?.map((ct) => `${ct.type}: ${ct.value}`).join(", ") ?? "";
  return `- ${name} (id: ${c.id})${contacts ? ` — ${contacts}` : ""}${c.summary ? ` — ${c.summary}` : ""}`;
}
