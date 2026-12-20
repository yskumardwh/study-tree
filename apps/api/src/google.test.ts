import { rmSync } from "node:fs";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { buildApp } from "./app.ts";
import { openDb, type Db } from "./db.ts";
import { GOOGLE_SCOPES, GoogleAuth, GoogleError, type GoogleConfig, type GoogleConnect } from "./google.ts";
import { Library, materialDirFrom } from "./library.ts";
import { FakeProvider } from "./provider.ts";
import { Store } from "./store.ts";

/**
 * R6 step 7 (20 Dec 2026): Google Calendar and Drive against a fake Google: an MCP server in memory with Google's
 * tool names and fields (create_event: summary, startTime, endTime, allDay...; create_file: title, contentMimeType,
 * textContent), and a fake token endpoint. No network.
 */

const CONFIG: GoogleConfig = { clientId: "id", clientSecret: "secret", redirectUri: "http://127.0.0.1:4310/api/google/callback", returnUrl: "http://127.0.0.1:5310/", tokenFile: null };

/** Google's token endpoint, faked: a code gives a token with both scopes; a refresh gives a new access token. */
function fakeTokenFetch(opts: { scope?: string; refreshFails?: boolean } = {}) {
  const calls: Record<string, string>[] = [];
  const fn = (async (url: string | URL, init?: RequestInit) => {
    const body = Object.fromEntries(new URLSearchParams(String(init?.body)));
    calls.push({ url: String(url), ...body });
    if (String(url).includes("revoke")) return new Response("{}");
    if (body.grant_type === "refresh_token" && opts.refreshFails) return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
    return new Response(JSON.stringify({ access_token: `access-${calls.length}`, refresh_token: body.grant_type === "authorization_code" ? "refresh" : undefined, expires_in: body.grant_type === "authorization_code" ? 3600 : 3600, scope: opts.scope ?? GOOGLE_SCOPES.join(" ") }));
  }) as typeof fetch;
  return { fn, calls };
}

/** Google's MCP servers, faked. Each call is recorded; Drive refuses Markdown when asked to. */
function fakeGoogle(opts: { noMarkdown?: boolean; failOnEvent?: number } = {}) {
  const events: Record<string, unknown>[] = [];
  const files: Record<string, unknown>[] = [];
  const tokens: string[] = [];
  const server = () => {
    const s = new McpServer({ name: "fake-google", version: "1" });
    s.registerTool("create_event", { inputSchema: z.object({ summary: z.string(), startTime: z.string(), endTime: z.string(), allDay: z.boolean().optional(), description: z.string().optional(), availability: z.string().optional(), notificationLevel: z.string().optional() }) }, async (args) => {
      if (opts.failOnEvent === events.length + 1) return { content: [{ type: "text", text: "Rate limit exceeded" }], isError: true };
      events.push(args);
      const ev = { id: `e${events.length}`, htmlLink: `https://calendar.google.com/event?eid=e${events.length}`, summary: args.summary };
      return { content: [{ type: "text", text: JSON.stringify(ev) }] };
    });
    s.registerTool("create_file", { inputSchema: z.object({ title: z.string(), contentMimeType: z.string(), textContent: z.string() }) }, async (args) => {
      if (opts.noMarkdown && args.contentMimeType === "text/markdown") return { content: [{ type: "text", text: "Unsupported content mime type" }], isError: true };
      files.push(args);
      return { content: [{ type: "text", text: JSON.stringify({ id: `f${files.length}`, title: args.title, viewUrl: `https://docs.google.com/document/d/f${files.length}` }) }] };
    });
    return s;
  };
  const connect = (auth: GoogleAuth): GoogleConnect => async () => {
    tokens.push(await auth.accessToken());
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server().connect(a);
    const client = new Client({ name: "study-tree", version: "0" });
    await client.connect(b);
    return client;
  };
  return { events, files, tokens, connect };
}

async function signIn(auth: GoogleAuth) {
  const state = new URL(auth.consentUrl()).searchParams.get("state")!;
  await auth.finish("code", state);
}

describe("Google sign-in", () => {
  it("asks for offline access to calendar events and app-made Drive files, with a state", () => {
    const url = new URL(new GoogleAuth(CONFIG).consentUrl());
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/drive.file");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.get("redirect_uri")).toBe(CONFIG.redirectUri);
    expect(url.searchParams.get("state")).toMatch(/^[0-9a-f]{32}$/);
  });

  it("keeps the token, refreshes it when old, and signs out", async () => {
    const t = fakeTokenFetch();
    const auth = new GoogleAuth(CONFIG, t.fn);
    await expect(auth.accessToken()).rejects.toBeInstanceOf(GoogleError);
    await expect(auth.finish("code", "made-up-state")).rejects.toThrow("This sign-in link is old");
    await signIn(auth);
    expect(auth.status().connected).toBe(true);
    expect(t.calls[0]).toMatchObject({ grant_type: "authorization_code", code: "code", client_id: "id", client_secret: "secret" });
    expect(await auth.accessToken()).toBe("access-1");
    // An hour later: a refresh.
    (auth as unknown as { memory: { expiresAt: number } }).memory.expiresAt = Date.now() - 1;
    expect(await auth.accessToken()).toBe("access-2");
    expect(t.calls[1]).toMatchObject({ grant_type: "refresh_token", refresh_token: "refresh" });
    await auth.disconnect();
    expect(auth.status().connected).toBe(false);
    expect(t.calls[2]).toMatchObject({ url: "https://oauth2.googleapis.com/revoke", token: "refresh" });
  });

  it("refuses a sign-in without both permissions, and forgets an ended one", async () => {
    const partial = new GoogleAuth(CONFIG, fakeTokenFetch({ scope: GOOGLE_SCOPES[0]! }).fn);
    await expect(signIn(partial)).rejects.toThrow("did not give study tree drive.file");
    expect(partial.status().connected).toBe(false);
    const ended = new GoogleAuth(CONFIG, fakeTokenFetch({ refreshFails: true }).fn);
    await signIn(ended);
    (ended as unknown as { memory: { expiresAt: number } }).memory.expiresAt = 0;
    await expect(ended.accessToken()).rejects.toThrow("Connect Google again");
    expect(ended.status().connected).toBe(false);
  });
});

describe("Google routes", () => {
  let db: Db;
  let library: Library;
  let auth: GoogleAuth;
  let google: ReturnType<typeof fakeGoogle>;
  let app: ReturnType<typeof buildApp>;
  const start = async (opts: Parameters<typeof fakeGoogle>[0] = {}) => {
    google = fakeGoogle(opts);
    app = buildApp({ provider: new FakeProvider(), store: new Store(db), library, google: { auth, connect: google.connect(auth) } });
  };

  beforeEach(async () => {
    db = await openDb("memory");
    library = new Library(db, materialDirFrom({}, "memory"));
    auth = new GoogleAuth(CONFIG, fakeTokenFetch().fn);
    await db.exec(`
      INSERT INTO subjects (id, name, exam_kind) VALUES ('s1', 'Physiology', 'university');
      INSERT INTO syllabus_topics (id, subject_id, position, title, source, status) VALUES ('a', 's1', 0, 'Heart anatomy', 'ai', 'taught'), ('b', 's1', 1, 'Cardiac cycle', 'ai', 'not_started');
    `);
    await library.coach.savePlan({
      subjectId: "s1", examDate: "2027-01-03", minutesPerDay: 60, daysOff: [], summary: "ok", model: "fake",
      plan: { days: [
        { date: "2026-12-21", minutes: 40, items: [{ kind: "new", topicId: "b", title: "Cardiac cycle", minutes: 40 }] },
        { date: "2026-12-22", minutes: 0, items: [] },
        { date: "2026-12-31", minutes: 10, items: [{ kind: "revise", topicId: "b", title: "Cardiac cycle", minutes: 10, round: 1 }] },
      ], dropped: [], bufferFrom: null, notes: [] },
    });
  });
  afterEach(async () => {
    await library.idle();
    await app?.close();
    await db.close();
    rmSync(library.dir, { recursive: true, force: true });
  });

  it("is off when not set up", async () => {
    app = buildApp({ provider: new FakeProvider(), store: new Store(db), library });
    expect((await app.inject({ method: "GET", url: "/api/google" })).json()).toEqual({ configured: false, connected: false, connectedAt: null });
    expect((await app.inject({ method: "POST", url: "/api/subjects/s1/plan/to-calendar" })).json().error).toContain("docs/google.md");
  });

  it("sends the browser to Google and back, and says when sign-in failed", async () => {
    await start();
    const go = await app.inject({ method: "GET", url: "/api/google/connect" });
    expect(go.statusCode).toBe(302);
    const state = new URL(go.headers.location as string).searchParams.get("state")!;
    const back = await app.inject({ method: "GET", url: `/api/google/callback?code=c&state=${state}` });
    expect(back.headers.location).toBe("http://127.0.0.1:5310/?google=connected");
    expect((await app.inject({ method: "GET", url: "/api/google" })).json()).toMatchObject({ configured: true, connected: true });
    const denied = await app.inject({ method: "GET", url: "/api/google/callback?error=access_denied" });
    expect(new URL(denied.headers.location as string).searchParams.get("reason")).toBe("You did not allow study tree in Google.");
  });

  it("puts the plan in the calendar: one all-day event per study day and the exam, free, no notifications", async () => {
    await start();
    await signIn(auth);
    const r = (await app.inject({ method: "POST", url: "/api/subjects/s1/plan/to-calendar" })).json();
    expect(r).toEqual({ added: 3, of: 3, error: null, link: "https://calendar.google.com/event?eid=e1" });
    expect(google.events).toEqual([
      { summary: "Study Physiology: 40 min", description: "Learn: Cardiac cycle (40 min)", allDay: true, startTime: "2026-12-21", endTime: "2026-12-22", availability: "AVAILABILITY_FREE", notificationLevel: "NONE" },
      { summary: "Study Physiology: 10 min", description: "Revise: Cardiac cycle (10 min)", allDay: true, startTime: "2026-12-31", endTime: "2027-01-01", availability: "AVAILABILITY_FREE", notificationLevel: "NONE" },
      { summary: "Exam: Physiology", description: "Good luck.", allDay: true, startTime: "2027-01-03", endTime: "2027-01-04", availability: "AVAILABILITY_FREE", notificationLevel: "NONE" },
    ]);
    expect(google.tokens).toEqual(["access-1"]);
    const sent = (await app.inject({ method: "GET", url: "/api/subjects/s1/google" })).json();
    expect(sent.plan).toMatchObject({ events: 3, link: "https://calendar.google.com/event?eid=e1" });
  });

  it("says how far it got when Google refuses a day", async () => {
    await start({ failOnEvent: 2 });
    await signIn(auth);
    const r = (await app.inject({ method: "POST", url: "/api/subjects/s1/plan/to-calendar" })).json();
    expect(r.added).toBe(1);
    expect(r.error).toBe("Google refused create_event: Rate limit exceeded (1 of 3 days were added)");
  });

  it("saves a topic's notes as a Google Doc, as Markdown, or as text if Google won't take Markdown", async () => {
    await start();
    await expect((await app.inject({ method: "POST", url: "/api/topics/a/notes/to-drive" })).json().error).toBe("Google is not connected. Connect it in My books first.");
    await signIn(auth);
    const r = (await app.inject({ method: "POST", url: "/api/topics/a/notes/to-drive" })).json();
    expect(r).toEqual({ link: "https://docs.google.com/document/d/f1", as: "markdown" });
    expect(google.files[0]).toMatchObject({ title: "Study tree - Physiology - Heart anatomy", contentMimeType: "text/markdown" });
    expect(String(google.files[0]!.textContent)).toMatch(/^# Heart anatomy\n/);
    expect((await app.inject({ method: "GET", url: "/api/subjects/s1/google" })).json().notes).toMatchObject([{ topicId: "a", link: "https://docs.google.com/document/d/f1" }]);

    await app.close();
    await start({ noMarkdown: true });
    const plain = (await app.inject({ method: "POST", url: "/api/topics/a/notes/to-drive" })).json();
    expect(plain.as).toBe("text");
    expect(google.files[0]).toMatchObject({ contentMimeType: "text/plain" });
  });
});
