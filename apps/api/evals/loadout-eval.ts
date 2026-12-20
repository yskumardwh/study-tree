import { readFileSync, writeFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { z } from "zod";
import { createStudyTreeMcp } from "../src/mcp-server.ts";
import { logSpend } from "../src/retrieval/bench.ts";
import { RETRIEVAL_DIR } from "../src/retrieval/common.ts";
import { FakeEmbedder, VoyageEmbedder, type Embedder } from "../src/retrieval/vectors.ts";
import { VOYAGE_PRICE_PER_M } from "../src/smart-search.ts";
import { byMeaning, byWords, served, type ToolDef } from "../src/tool-loadout.ts";

/**
 * R6 step 8 (20 Dec 2026): the tool loadout eval. 25 student requests, each with the tools it needs; for each way of
 * choosing, are the needed tools among the 4 chosen out of all 30? And how many input tokens do the tool definitions
 * cost with 4 against all 30 (Anthropic's token counting, free)?
 *
 * The 30 tools: study tree's MCP server (6), the coach's own (3), Google Calendar's (9) and Drive's (12), the last two
 * exactly as Google's MCP servers list them (evals/google-tools.json, read 20 Dec without signing in).
 *
 * Run: pnpm tsx --env-file=../../.env evals/loadout-eval.ts            free: words, and meaning with the fake embedder
 *      pnpm tsx --env-file=../../.env evals/loadout-eval.ts --paid     adds meaning with Voyage (a fraction of a cent)
 */

const K = 4;
const MODEL = "claude-haiku-5-5";

/** Each need is a list of tools any one of which does the job. */
const REQUESTS: { id: string; text: string; needs: string[][] }[] = [
  { id: "r01", text: "What are my weak topics in Anatomy?", needs: [["my_weak_topics", "read_progress"]] },
  { id: "r02", text: "Make me revision cards for the cardiac cycle", needs: [["make_cards"]] },
  { id: "r03", text: "What does my textbook say about the renin angiotensin system?", needs: [["search_my_books"]] },
  { id: "r04", text: "Put my study plan in my Google Calendar", needs: [["my_plan"], ["create_event"]] },
  { id: "r05", text: "What should I study today?", needs: [["my_plan"]] },
  { id: "r06", text: "Show me how the ideas in Blood pressure connect to each other", needs: [["show_map"]] },
  { id: "r07", text: "Which subjects do I have in study tree?", needs: [["my_subjects"]] },
  { id: "r08", text: "My exam is on 15 January, I can study 2 hours a day but not on Sundays. Plan it for me.", needs: [["read_progress", "my_weak_topics"], ["make_plan"]] },
  { id: "r09", text: "Yes, the plan looks good, save it", needs: [["save_plan"]] },
  { id: "r10", text: "Save my notes on Heart anatomy to Google Drive as a doc", needs: [["create_file"]] },
  { id: "r11", text: "Do I have anything on my calendar on Saturday?", needs: [["list_events", "search_events"]] },
  { id: "r12", text: "Find a free hour tomorrow evening when I can revise", needs: [["suggest_time"]] },
  { id: "r13", text: "Move tomorrow's study session in my calendar to Friday", needs: [["update_event"], ["list_events", "search_events", "get_event"]] },
  { id: "r14", text: "The exam is postponed, delete the exam event from my calendar", needs: [["delete_event"], ["list_events", "search_events", "get_event"]] },
  { id: "r15", text: "Find my old physiology notes in Drive", needs: [["search_files", "list_recent_files"]] },
  { id: "r16", text: "Open the notes file I saved yesterday and read it to me", needs: [["read_file_content", "download_file_content"], ["search_files", "list_recent_files"]] },
  { id: "r17", text: "Throw away the duplicate notes document in my Drive", needs: [["trash_file"], ["search_files", "list_recent_files"]] },
  { id: "r18", text: "Make a copy of my Cardiac cycle notes doc", needs: [["copy_file"], ["search_files", "list_recent_files"]] },
  { id: "r19", text: "I missed two days of study, replan from today", needs: [["make_plan"]] },
  { id: "r20", text: "Which topics haven't I started yet in Computer Science?", needs: [["read_progress", "my_weak_topics", "my_subjects"]] },
  { id: "r21", text: "Quiz me on Starling's law with a few flashcards", needs: [["make_cards"]] },
  { id: "r22", text: "Is there a page in my books about stroke volume?", needs: [["search_my_books"]] },
  { id: "r23", text: "Who can see my notes doc? I don't want it shared", needs: [["get_file_permissions"], ["search_files", "list_recent_files"]] },
  { id: "r24", text: "Rename my notes doc to Final revision", needs: [["update_file"], ["search_files", "list_recent_files"]] },
  { id: "r25", text: "Did the links I made in Connect the ideas for Heart anatomy match the book?", needs: [["show_map"]] },
];

/** The coach's three tools, with the descriptions and inputs of src/coach.ts. */
const COACH_TOOLS: ToolDef[] = [
  { name: "read_progress", description: "The subject's syllabus topics in syllabus order: id, title, unit, status (not_started, taught, checked, revised), when first learned, and why a topic is weak.", inputSchema: z.toJSONSchema(z.object({})) as Record<string, unknown> },
  {
    name: "make_plan",
    description: "Make the day-by-day plan. Give the exam date, minutes per day and days off from the student, and the order to learn the not-started topics (topic ids, most important first). Returns a short report of the plan.",
    inputSchema: z.toJSONSchema(z.object({ examDate: z.string().describe("YYYY-MM-DD"), minutesPerDay: z.number().int().min(10).max(600), daysOff: z.array(z.number().int().min(0).max(6)).describe("Weekdays with no study: 0 Sunday … 6 Saturday."), order: z.array(z.string()).describe("Topic ids in the order to learn them.") })) as Record<string, unknown>,
  },
  { name: "save_plan", description: "Save the plan made last, with what you tell the student about it. The student sees the plan and your words first, and approves or asks for a change.", inputSchema: z.toJSONSchema(z.object({ summary: z.string().describe("Your words to the student: plain short sentences, under 120 words.") })) as Record<string, unknown> },
];

async function studyTreeTools(): Promise<ToolDef[]> {
  const server = createStudyTreeMcp(async () => {
    throw new Error("not called");
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "loadout-eval", version: "0" });
  await client.connect(b);
  const { tools } = await client.listTools();
  await client.close();
  return tools.map((t) => ({ name: t.name, description: t.description ?? "", inputSchema: t.inputSchema as Record<string, unknown> }));
}

function googleTools(): ToolDef[] {
  const g = JSON.parse(readFileSync(new URL("./google-tools.json", import.meta.url), "utf8")) as Record<string, ToolDef[]>;
  return [...g.calendar!, ...g.drive!];
}

const asAnthropic = (t: ToolDef) => ({ name: t.name, description: t.description, input_schema: t.inputSchema as Anthropic.Tool.InputSchema });

async function main() {
  const paid = process.argv.includes("--paid");
  const tools = [...(await studyTreeTools()), ...COACH_TOOLS, ...googleTools()];
  if (tools.length !== 30 || new Set(tools.map((t) => t.name)).size !== 30) throw new Error(`expected 30 tools, got ${tools.length}`);
  const known = new Set(tools.map((t) => t.name));
  for (const r of REQUESTS) for (const alts of r.needs) for (const n of alts) if (!known.has(n)) throw new Error(`${r.id}: no tool ${n}`);

  const methods: { name: string; choose: (q: string, k: number) => Promise<string[]> | string[]; cost?: () => number }[] = [
    { name: "words (whole description)", choose: byWords(tools) },
    { name: "words (first 300 characters)", choose: byWords(tools, 300) },
  ];
  const meaningWith = async (label: string, e: Embedder, maxChars: number) => {
    const m = await byMeaning(tools, e, maxChars);
    methods.push({ name: label, choose: m.choose, cost: () => m.tokens });
  };
  await meaningWith("meaning, fake embedder (a test of the code, not a method)", new FakeEmbedder(), Infinity);
  if (paid) {
    const key = process.env.VOYAGE_API_KEY;
    if (!key) throw new Error("VOYAGE_API_KEY is not set");
    await meaningWith("meaning, Voyage (whole description)", new VoyageEmbedder("voyage-4", key), Infinity);
    await meaningWith("meaning, Voyage (first 300 characters)", new VoyageEmbedder("voyage-4", key), 300);
  }

  const results: { method: string; served: number; at: Record<number, number>; misses: { id: string; chosen: string[] }[]; chosen: Record<string, string[]> }[] = [];
  for (const m of methods) {
    const at: Record<number, number> = {};
    const misses: { id: string; chosen: string[] }[] = [];
    const chosenBy: Record<string, string[]> = {};
    for (const r of REQUESTS) {
      const ranked = await m.choose(r.text, 8);
      chosenBy[r.id] = ranked.slice(0, K);
      for (const k of [3, 4, 6, 8]) if (served(ranked.slice(0, k), r.needs)) at[k] = (at[k] ?? 0) + 1;
      if (!served(ranked.slice(0, K), r.needs)) misses.push({ id: r.id, chosen: ranked.slice(0, K) });
    }
    results.push({ method: m.name, served: at[K] ?? 0, at, misses, chosen: chosenBy });
  }

  // Tokens: the same request with all 30 tools, and with the 4 the best method chose. Token counting is free.
  const anthropic = new Anthropic();
  const count = async (text: string, ts: ToolDef[]) =>
    (await anthropic.messages.countTokens({ model: MODEL, messages: [{ role: "user", content: text }], ...(ts.length ? { tools: ts.map(asAnthropic) } : {}) })).input_tokens;
  const none = await count(REQUESTS[0]!.text, []);
  const all = await count(REQUESTS[0]!.text, tools);
  const best = [...results].filter((r) => !r.method.includes("fake")).sort((a, b) => b.served - a.served)[0]!;
  let withFour = 0;
  for (const r of REQUESTS) withFour += (await count(r.text, tools.filter((t) => best.chosen[r.id]!.includes(t.name)))) - (await count(r.text, []));
  const perTool = Object.fromEntries(await Promise.all(tools.map(async (t) => [t.name, (await count("x", [t])) - (await count("x", []))] as const)));

  let usd = 0;
  for (const m of methods) if (m.cost && m.name.includes("Voyage")) usd += (m.cost() * VOYAGE_PRICE_PER_M) / 1e6;
  if (paid) logSpend("R6 step 8 loadout eval (Voyage)", usd);

  console.log(`\n${REQUESTS.length} requests, ${tools.length} tools, needed tools among the ${K} chosen:`);
  for (const r of results) console.log(`  ${r.method.padEnd(58)} ${r.served}/${REQUESTS.length}   (top 3: ${r.at[3] ?? 0}, top 6: ${r.at[6] ?? 0}, top 8: ${r.at[8] ?? 0})`);
  console.log(`\nTool definitions, input tokens per model call: all 30 = ${all - none}; the ${K} chosen by "${best.method}" = ${Math.round(withFour / REQUESTS.length)} on average.`);
  console.log(`Largest: ${Object.entries(perTool).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([n, t]) => `${n} ${t}`).join(", ")}`);
  for (const r of results) if (!r.method.includes("fake")) console.log(`\nMisses, ${r.method}:\n${r.misses.map((m) => `  ${m.id} ${REQUESTS.find((x) => x.id === m.id)!.text}\n      needs ${JSON.stringify(REQUESTS.find((x) => x.id === m.id)!.needs)} chose ${m.chosen.join(", ")}`).join("\n") || "  none"}`);
  if (paid) console.log(`\nVoyage: $${usd.toFixed(5)} (list price; inside the free 200M tokens it is $0)`);

  writeFileSync(`${RETRIEVAL_DIR}/evals/loadout-${paid ? "paid" : "free"}.json`, JSON.stringify({ at: new Date().toISOString(), k: K, tools: tools.length, tokens: { all: all - none, chosenAverage: withFour / REQUESTS.length, perTool }, results, usd }, null, 1));
}

await main();
