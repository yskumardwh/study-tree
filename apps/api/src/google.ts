import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { StudyPlan } from "./study-plan.ts";

/**
 * R6 step 7 (20 Dec 2026): Google Calendar and Drive through Google's own MCP servers. Study tree is an MCP client: it
 * calls Google's create_event and create_file tools with the student's OAuth token. No model chooses these calls:
 * the student sees what will be written and clicks yes (that click is the approval).
 *
 * Facts from Google's pages (read 20 Dec): endpoints https://calendarmcp.googleapis.com/mcp/v1 and
 * https://drivemcp.googleapis.com/mcp/v1self, streamable HTTP, "Authorization: Bearer"; the OAuth client must be marked
 * "Use this client for an AI-powered agent"; create_event needs calendar.events, create_file drive.file; creating a
 * private event with no guests, or a private file, needs no approval prompt from Google.
 * Setup: docs/google.md. The token is kept in its own file beside the database folder, never in the database (the
 * database is copied to OneDrive by the daily backup) and never printed.
 */

export const GOOGLE_SCOPES = ["https://www.googleapis.com/auth/calendar.events", "https://www.googleapis.com/auth/drive.file"];
export const GOOGLE_MCP = {
  calendar: "https://calendarmcp.googleapis.com/mcp/v1",
  // v1self: Google's address for clients that cannot show Google's approval prompts (MCP elicitation), like this
  // one; it keeps the tools that need no prompt, create_file among them.
  drive: "https://drivemcp.googleapis.com/mcp/v1self",
} as const;
export type GoogleService = keyof typeof GOOGLE_MCP;

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";

export interface GoogleConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  /** Where the browser goes back to after signing in (the web app). */
  returnUrl: string;
  /** The token file; null keeps it in memory (tests). */
  tokenFile: string | null;
}

/** GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET (in .env, put there by the student); null if either is missing. */
export function googleConfigFrom(env: NodeJS.ProcessEnv, dataDir: string): GoogleConfig | null {
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  const port = env.API_PORT ?? "4310";
  return {
    clientId,
    clientSecret,
    redirectUri: env.GOOGLE_REDIRECT_URI?.trim() || `http://127.0.0.1:${port}/api/google/callback`,
    returnUrl: env.GOOGLE_RETURN_URL?.trim() || "http://127.0.0.1:5310/",
    tokenFile: dataDir === "memory" ? null : join(dirname(resolve(dataDir)), "google-token.json"),
  };
}

interface Token {
  refreshToken: string;
  accessToken: string;
  /** ms since 1970 */
  expiresAt: number;
  scope: string;
  connectedAt: string;
}

export class GoogleError extends Error {}

/** The student's Google sign-in: the consent link, the code exchange, a fresh access token, and signing out. */
export class GoogleAuth {
  private memory: Token | null = null;
  private readonly states = new Map<string, number>();

  constructor(readonly config: GoogleConfig, private readonly fetchFn: typeof fetch = fetch) {}

  private read(): Token | null {
    if (!this.config.tokenFile) return this.memory;
    if (!existsSync(this.config.tokenFile)) return null;
    try {
      return JSON.parse(readFileSync(this.config.tokenFile, "utf8")) as Token;
    } catch {
      return null;
    }
  }

  private write(t: Token | null): void {
    if (!this.config.tokenFile) {
      this.memory = t;
      return;
    }
    if (t) writeFileSync(this.config.tokenFile, JSON.stringify(t), { mode: 0o600 });
    else rmSync(this.config.tokenFile, { force: true });
  }

  status(): { connected: boolean; scopes: string[]; connectedAt: string | null } {
    const t = this.read();
    return { connected: Boolean(t), scopes: t ? t.scope.split(" ") : [], connectedAt: t?.connectedAt ?? null };
  }

  /** The consent link. offline + consent: Google gives a refresh token (web clients default to online access). */
  consentUrl(): string {
    const state = randomBytes(16).toString("hex");
    this.states.set(state, Date.now() + 10 * 60_000);
    const q = new URLSearchParams({
      client_id: this.config.clientId,
      redirect_uri: this.config.redirectUri,
      response_type: "code",
      scope: GOOGLE_SCOPES.join(" "),
      access_type: "offline",
      prompt: "consent",
      include_granted_scopes: "true",
      state,
    });
    return `${AUTH_URL}?${q}`;
  }

  async finish(code: string, state: string): Promise<void> {
    const until = this.states.get(state);
    this.states.delete(state);
    if (!until || until < Date.now()) throw new GoogleError("This sign-in link is old. Start again from study tree.");
    const t = await this.tokenCall({ code, grant_type: "authorization_code", redirect_uri: this.config.redirectUri });
    if (!t.refresh_token) throw new GoogleError("Google gave no lasting sign-in. Remove study tree's access in your Google Account, then connect again.");
    const missing = GOOGLE_SCOPES.filter((s) => !t.scope.split(" ").includes(s));
    if (missing.length) throw new GoogleError(`Google did not give study tree ${missing.map((s) => s.split("/").pop()).join(" and ")}. Connect again and tick every box.`);
    this.write({ refreshToken: t.refresh_token, accessToken: t.access_token, expiresAt: Date.now() + (t.expires_in - 60) * 1000, scope: t.scope, connectedAt: new Date().toISOString() });
  }

  /** A valid access token, refreshed when it is within a minute of expiring. */
  async accessToken(): Promise<string> {
    const t = this.read();
    if (!t) throw new GoogleError("Google is not connected. Connect it in My books first.");
    if (t.expiresAt > Date.now()) return t.accessToken;
    const r = await this.tokenCall({ refresh_token: t.refreshToken, grant_type: "refresh_token" });
    this.write({ ...t, accessToken: r.access_token, expiresAt: Date.now() + (r.expires_in - 60) * 1000, scope: r.scope ?? t.scope });
    return r.access_token;
  }

  /** Signs out: Google forgets study tree's access, and the token file goes. */
  async disconnect(): Promise<void> {
    const t = this.read();
    this.write(null);
    if (t) await this.fetchFn(REVOKE_URL, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: t.refreshToken }) }).catch(() => undefined);
  }

  private async tokenCall(body: Record<string, string>): Promise<{ access_token: string; refresh_token?: string; expires_in: number; scope: string }> {
    const res = await this.fetchFn(TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ ...body, client_id: this.config.clientId, client_secret: this.config.clientSecret }),
    });
    const json = (await res.json().catch(() => ({}))) as { error?: string; error_description?: string };
    if (!res.ok) {
      // invalid_grant: the student removed the access, or the refresh token expired (Testing mode: 7 days).
      if (json.error === "invalid_grant") {
        this.write(null);
        throw new GoogleError("Google's sign-in has ended. Connect Google again.");
      }
      throw new GoogleError(`Google sign-in failed (${json.error ?? res.status}).`);
    }
    return json as never;
  }
}

/** An MCP client connected to one of Google's servers (or, in tests, a stand-in). */
export type GoogleConnect = (service: GoogleService) => Promise<Client>;

export function googleMcp(auth: GoogleAuth): GoogleConnect {
  return async (service) => {
    const token = await auth.accessToken();
    const client = new Client({ name: "study-tree", version: "0.1.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(GOOGLE_MCP[service]), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    return client;
  };
}

/** A tool's answer: its structured content, or the JSON in its text. Google's errors come back as GoogleError. */
async function callTool(client: Client, name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const r = await client.callTool({ name, arguments: args });
  const text = (r.content as { type: string; text?: string }[] | undefined)?.map((c) => c.text ?? "").join("") ?? "";
  if (r.isError) throw new GoogleError(`Google refused ${name}: ${text.slice(0, 300) || "no reason given"}`);
  if (r.structuredContent && typeof r.structuredContent === "object") return r.structuredContent as Record<string, unknown>;
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { text };
  }
}

/** The day's study, as the calendar event's text. */
const dayText = (items: StudyPlan["days"][number]["items"]) =>
  items.map((x) => (x.kind === "new" ? `Learn: ${x.title} (${x.minutes} min)` : x.kind === "revise" ? `Revise: ${x.title} (${x.minutes} min)` : `Practise: past papers and your weakest topics (${x.minutes} min)`)).join("\n");

const nextDay = (d: string) => {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + 1);
  return t.toISOString().slice(0, 10);
};

export interface SentEvent { date: string; id: string; link: string | null }

/**
 * The plan into the student's primary Google Calendar: one all-day event a day with study (the answer to Q1) and
 * one on the exam day. Free (shown as available), no guests, no notifications. Stops at the first refusal and says
 * which days went in.
 */
export async function planToCalendar(connect: GoogleConnect, p: { subjectName: string; examDate: string; plan: StudyPlan }): Promise<{ sent: SentEvent[]; error: string | null }> {
  const client = await connect("calendar");
  const sent: SentEvent[] = [];
  try {
    const days = [...p.plan.days.filter((d) => d.items.length).map((d) => ({ date: d.date, summary: `Study ${p.subjectName}: ${d.minutes} min`, description: dayText(d.items) })), { date: p.examDate, summary: `Exam: ${p.subjectName}`, description: "Good luck." }];
    for (const d of days) {
      try {
        const ev = await callTool(client, "create_event", {
          summary: d.summary,
          description: d.description,
          allDay: true,
          startTime: d.date,
          endTime: nextDay(d.date),
          availability: "AVAILABILITY_FREE",
          notificationLevel: "NONE",
        });
        sent.push({ date: d.date, id: String(ev.id ?? ""), link: typeof ev.htmlLink === "string" ? ev.htmlLink : null });
      } catch (e) {
        return { sent, error: `${e instanceof Error ? e.message : String(e)} (${sent.length} of ${days.length} days were added)` };
      }
    }
    return { sent, error: null };
  } finally {
    await client.close().catch(() => undefined);
  }
}

/**
 * A topic's notes into Google Drive as a Google Doc (the answer to Q2: one document per topic). Markdown first, so
 * headings and lists become a formatted Doc; if Google won't take Markdown, plain text.
 */
export async function notesToDrive(connect: GoogleConnect, file: { title: string; markdown: string }): Promise<{ id: string; link: string | null; as: "markdown" | "text" }> {
  const client = await connect("drive");
  try {
    const make = (contentMimeType: string) => callTool(client, "create_file", { title: file.title, contentMimeType, textContent: file.markdown });
    let made: Record<string, unknown>;
    let as: "markdown" | "text" = "markdown";
    try {
      made = await make("text/markdown");
    } catch {
      made = await make("text/plain");
      as = "text";
    }
    return { id: String(made.id ?? ""), link: typeof made.viewUrl === "string" ? made.viewUrl : null, as };
  } finally {
    await client.close().catch(() => undefined);
  }
}
