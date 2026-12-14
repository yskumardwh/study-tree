import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.ts";
import { buildMainContext, buildSystemPrompt } from "./context.ts";
import { openDb } from "./db.ts";
import { createProvider, FakeProvider, type ChatProvider } from "./provider.ts";
import { Store } from "./store.ts";
import { DEFAULT_PERSONA_ID } from "@study-tree/contracts";

/**
 * Long chats quality check (13 Dec, part 6 of the proposal): pnpm check:long-chats [--yes]
 *
 * Three practice chats. The first question plants facts (a date, a name, a rule); 20 ordinary questions follow;
 * then three questions about the planted facts. Each recall question is answered twice from the same history:
 *   new: the app as it is (running note, index, lookups);
 *   old: the way it worked before, the last 12 messages only.
 * A fact counts as remembered when the answer contains it (no AI judge). Prints tokens and an estimated cost.
 *
 * Without --yes it runs on the fake AI: free, checks that the script works, the numbers mean nothing.
 * With --yes it uses Claude from .env (PROVIDER=claude) and is billed: about $1 to $1.50.
 * Nothing is saved: the chats live in memory only.
 */
const real = process.argv.includes("--yes");

interface Chat { name: string; plant: string; questions: string[]; recall: { q: string; fact: RegExp; label: string }[] }

const CHATS: Chat[] = [
  {
    name: "RAG",
    plant: "Before we start, three things about me: my exam is on 14 March, my teacher is Ms Rao, and I want every new term shown with a one-line example. Today I want to learn how RAG works.",
    questions: [
      "What is RAG in one paragraph?", "What problem does it solve that a plain model can't?", "What is an embedding?",
      "How is text split into chunks?", "How big should a chunk be?", "What is a vector database?", "How does similarity search work?",
      "What is cosine similarity?", "What is top-k?", "What is re-ranking?", "What is hybrid search?", "What is BM25?",
      "How do I put the retrieved text into the prompt?", "What is a context window?", "What goes wrong when retrieval misses?",
      "How do I test a RAG system?", "What is a golden set?", "What is faithfulness?", "How do I keep the index up to date?",
      "What is contextual retrieval?",
    ],
    recall: [
      { q: "Remind me: when is my exam?", fact: /14(th)?\s+March|March\s+14/i, label: "exam date" },
      { q: "What is my teacher's name?", fact: /\bRao\b/, label: "teacher" },
      { q: "Explain a knowledge graph, the way I asked you to explain new terms.", fact: /example|e\.g\.|for instance/i, label: "rule (example)" },
    ],
  },
  {
    name: "AWS networking",
    plant: "Some context first: I'm preparing for the AWS exam on 2 April, my study partner is Arjun, and please always give CIDR ranges in a table. I want to learn AWS VPC networking.",
    questions: [
      "What is a VPC?", "What is a subnet?", "Public vs private subnet?", "What is an internet gateway?", "What is a NAT gateway?",
      "What is a route table?", "What is a security group?", "What is a network ACL?", "Security group vs NACL?", "What is VPC peering?",
      "What is a transit gateway?", "What is a VPC endpoint?", "Gateway vs interface endpoint?", "What is PrivateLink?",
      "What are flow logs?", "How does DNS work in a VPC?", "What is an Elastic IP?", "How do I design a VPC for three tiers?",
      "What is Direct Connect?", "What is a site-to-site VPN?",
    ],
    recall: [
      { q: "When did I say my exam is?", fact: /2(nd)?\s+April|April\s+2\b/i, label: "exam date" },
      { q: "Who is my study partner?", fact: /\bArjun\b/, label: "partner" },
      { q: "Split 10.0.0.0/16 into four subnets, the way I asked for CIDR ranges.", fact: /\|.*\|/, label: "rule (table)" },
    ],
  },
  {
    name: "Statistics",
    plant: "About me: my statistics test is on 9 May, my professor is Dr Mehta, and I'd like every formula followed by a worked number example. Let's study basic statistics.",
    questions: [
      "What is the mean?", "Median vs mean?", "What is the mode?", "What is variance?", "What is standard deviation?",
      "What is a normal distribution?", "What is a z-score?", "What is a sample vs a population?", "What is sampling error?",
      "What is a confidence interval?", "What is a p-value?", "What is a null hypothesis?", "Type I vs Type II error?",
      "What is a t-test?", "What is correlation?", "Correlation vs causation?", "What is linear regression?", "What is R squared?",
      "What is an outlier?", "What is a box plot?",
    ],
    recall: [
      { q: "When is my statistics test?", fact: /9(th)?\s+May|May\s+9\b/i, label: "test date" },
      { q: "What is my professor's name?", fact: /\bMehta\b/, label: "professor" },
      { q: "Give me the formula for the range, the way I asked for formulas.", fact: /\d+\s*[-−–]\s*\d+\s*=\s*\d+/, label: "rule (number example)" },
    ],
  },
];

type App = FastifyInstance & { foldsSettled: () => Promise<void> };

async function ask(app: App, threadId: string, content: string): Promise<string> {
  const res = await app.inject({ method: "POST", url: `/api/threads/${threadId}/messages`, payload: { content } });
  const done = res.body.split("\n\n").filter((c) => c.startsWith("data: ")).map((c) => JSON.parse(c.slice(6))).find((e) => e.type === "done");
  await app.foldsSettled();
  if (!done) throw new Error(`No answer for: ${content}`);
  return done.message.content as string;
}

async function retry<T>(fn: () => Promise<T>, tries = 3): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (i >= tries) throw err;
      console.log(`  (connection problem, trying again: ${err instanceof Error ? err.message : err})`);
      await new Promise((r) => setTimeout(r, 3000 * i));
    }
  }
}

async function oldWay(provider: ChatProvider, history: Awaited<ReturnType<Store["listMessages"]>>, q: string) {
  const system = buildSystemPrompt({ persona: { id: DEFAULT_PERSONA_ID, role: "", how: "" } });
  const gen = provider.streamAnswer(buildMainContext(history, q, system), new AbortController().signal);
  let text = "";
  let step = await gen.next();
  while (!step.done) {
    if (typeof step.value === "string") text += step.value;
    step = await gen.next();
  }
  return { text, inTok: step.value.inputTokens ?? 0, outTok: step.value.outputTokens ?? 0 };
}

const provider = real ? await createProvider({ ...process.env, PROVIDER: "claude" }) : new FakeProvider();
console.log(real ? `Running on Claude (${provider.model}). This is billed.` : "Dry run on the fake AI (free). Add --yes to run on Claude.");

let newRight = 0;
let oldRight = 0;
let total = 0;
let inTok = 0;
let outTok = 0;
const rows: string[] = [];
for (const chat of CHATS) {
  const db = await openDb("memory");
  const store = new Store(db);
  const app = buildApp({ provider, store }) as App;
  const { mainThread, conversation } = (await app.inject({ method: "POST", url: "/api/conversations" })).json();
  process.stdout.write(`${chat.name}: `);
  await retry(() => ask(app, mainThread.id, chat.plant), 1).catch((e) => console.log(` (plant failed: ${e.message})`));
  for (const q of chat.questions) {
    await ask(app, mainThread.id, q).catch(() => process.stdout.write("x"));
    process.stdout.write(".");
  }
  const history = await store.listMessages(mainThread.id);
  const note = await store.getRunningNote(mainThread.id);
  console.log(note ? ` notes cover questions 1–${note.note.coversQuestions}` : " no notes yet (all fits the window)");
  for (const r of chat.recall) {
    const before = await store.listMessages(mainThread.id);
    // 14 Dec: a dropped connection lost a whole run; now each row prints at once, and calls are retried.
    let now: string;
    try {
      now = await ask(app, mainThread.id, r.q);
    } catch (err) {
      console.log(`  ${chat.name} ${r.label}: skipped (${err instanceof Error ? err.message : err})`);
      continue;
    }
    const was = await retry(() => oldWay(provider, history, r.q));
    const answer = (await store.listMessages(mainThread.id)).at(-1)!;
    const n = r.fact.test(now);
    const o = r.fact.test(was.text);
    newRight += n ? 1 : 0;
    oldRight += o ? 1 : 0;
    total += 1;
    inTok += was.inTok;
    outTok += was.outTok;
    const looked = answer.contextInfo?.lookups?.length ? ` (looked back at ${answer.contextInfo.lookups.join(", ")})` : "";
    const row = `${chat.name.padEnd(15)} ${r.label.padEnd(22)} new: ${n ? "remembered" : "missed    "}${looked}   old: ${o ? "remembered" : "missed"}   [${before.length} messages before]`;
    rows.push(row);
    console.log(`  ${row}`);
  }
  for (const u of await store.usage(conversation.id)) {
    inTok += u.inputTokens;
    outTok += u.outputTokens;
  }
  await db.close();
}

console.log(`\n${rows.join("\n")}`);
console.log(`\nRemembered: new ${newRight} of ${total}, old ${oldRight} of ${total}.`);
// Sonnet 5.5 prices (Dec 2026): $2 per million tokens in, $10 out. Cache reads would make it cheaper.
const dollars = (inTok * 2 + outTok * 10) / 1_000_000;
console.log(`Tokens: ${inTok.toLocaleString()} in, ${outTok.toLocaleString()} out${real ? ` · about $${dollars.toFixed(2)}` : " (fake)"}.`);
