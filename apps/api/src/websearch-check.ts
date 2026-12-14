import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.ts";
import { openDb } from "./db.ts";
import { createProvider, FakeProvider } from "./provider.ts";
import { Store } from "./store.ts";

/**
 * Web search real check (13 Dec): pnpm check:web-search [--yes]
 * One answer with web search on, to confirm it works end to end: searches, sources, the search count.
 * Without --yes: a free dry run on the fake AI. With --yes: Claude from .env, billed, about 5 cents.
 * Nothing is saved: the chat lives in memory only.
 */
const real = process.argv.includes("--yes");
const provider = real ? await createProvider({ ...process.env, PROVIDER: "claude" }) : new FakeProvider();
console.log(real ? "Running on Claude with web search. This is billed (about 5 cents)." : "Dry run on the fake AI (free). Add --yes to run on Claude.");

const db = await openDb("memory");
const app: FastifyInstance = buildApp({ provider, store: new Store(db) });
const { conversation, mainThread } = (await app.inject({ method: "POST", url: "/api/conversations" })).json();
await app.inject({ method: "PATCH", url: `/api/conversations/${conversation.id}`, payload: { webSearch: true } });
const question = real
  ? "What is the latest stable release of Node.js, and when did it come out? Keep it short."
  : "latest Node.js release? [search]";
const res = await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/messages`, payload: { content: question } });
const events = res.body.split("\n\n").filter((c) => c.startsWith("data: ")).map((c) => JSON.parse(c.slice(6)));
const done = events.find((e) => e.type === "done");
const error = events.find((e) => e.type === "error");
if (!done) {
  console.log(`Failed: ${error?.error ?? "no answer"}`);
  process.exit(1);
}
const search = done.message.contextInfo?.search;
console.log(`\nAnswer:\n${done.message.content}\n`);
console.log(`Searched for: ${(search?.queries ?? []).map((q: string) => `"${q}"`).join(", ") || "(nothing)"}`);
console.log(`Sources:\n${(search?.sources ?? []).map((s: { title: string; url: string }, i: number) => `  ${i + 1}. ${s.title} (${s.url})`).join("\n") || "  (none)"}`);
console.log(`Tokens: ${done.message.inputTokens} in, ${done.message.outputTokens} out.`);
await db.close();
