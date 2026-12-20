import { Client, type Run } from "langsmith";

/**
 * R1b (19 Dec 2026): reads the latest "answer" traces from LangSmith and shows each step's time, free.
 *   tsx --env-file-if-exists=../../.env src/speed-check.ts [how many, default 10]
 * Targets (from the 19 Dec latency run): first words 3 s, a full lesson 12 s, the check 6 s after the answer,
 * smarter search 1 s.
 */
const n = Number(process.argv[2] ?? 10);
const project = process.env.LANGSMITH_PROJECT ?? "study-tree";
const client = new Client();
/** LangSmith gives times as text (or numbers): either way, milliseconds. */
const ms = (x: unknown): number => (typeof x === "number" ? x : typeof x === "string" ? Date.parse(/[zZ]|[+-]\d\d:\d\d$/.test(x) ? x : `${x}Z`) : NaN);
const secs = (r: Run) => (ms(r.end_time) - ms(r.start_time)) / 1000;
const s = (x: number) => (Number.isNaN(x) ? "-" : `${x.toFixed(1)} s`);

const roots: Run[] = [];
// listRuns works until Feb 2027 (LangSmith says to move to client.runs.query() before then).
process.removeAllListeners("warning");
for await (const r of client.listRuns({ projectName: project, isRoot: true, limit: 50 })) {
  if (r.name === "answer") roots.push(r);
  if (roots.length >= n) break;
}
if (!roots.length) {
  console.log(`No "answer" traces in "${project}" yet.`);
  process.exit(0);
}
const T = { search: 1, answer: 12, check: 6 };
for (const root of roots.reverse()) {
  const kids: Run[] = [];
  for await (const r of client.listRuns({ projectName: project, traceId: root.trace_id! })) if (r.id !== root.id) kids.push(r);
  kids.sort((a, b) => ms(a.start_time) - ms(b.start_time));
  const q = String((root.inputs as { question?: unknown }).question ?? "").slice(0, 70);
  console.log(`\n${new Date(ms(root.start_time)).toLocaleTimeString("en-IN")}  "${q}"  total ${s(secs(root))}`);
  for (const k of kids) {
    const t = secs(k);
    const out = (k.outputs ?? {}) as Record<string, unknown>;
    let note = "";
    if (k.name === "find pages") {
      const docs = (out.documents as { metadata: { label: string } }[] | undefined) ?? [];
      note = `${out.search}${out.weak ? ", WEAK match" : ""}${out.fallback ? `, fell back: ${out.fallback}` : ""}; ${docs.map((d) => d.metadata.label).join(" | ")}`;
    } else if (k.name === "smarter search") {
      note = `similarity ${Number(out.bestSimilarity).toFixed(2)}, words ${Number(out.bestWords).toFixed(1)}${out.reranked ? "" : ", NOT reranked"}${t > T.search ? "  ⚠ over 1 s" : ""}`;
    } else if (k.run_type === "llm") {
      const u = (out.usage_metadata ?? k.extra?.metadata?.usage_metadata ?? {}) as { input_tokens?: number; output_tokens?: number };
      const model = String((k.extra?.invocation_params as { model?: string } | undefined)?.model ?? out.model ?? (k.inputs as { model?: string }).model ?? "");
      note = `${model}${u.input_tokens ? `, ${u.input_tokens}+${u.output_tokens} tokens` : ""}${k.first_token_time ? `, first words ${s((ms(k.first_token_time) - ms(k.start_time)) / 1000)}` : ""}`;
    } else if (k.name === "answer check") {
      note = `${out.status}, ${(out.marks as unknown[] | undefined)?.length ?? 0} marks${t > T.check ? "  ⚠ over 6 s" : ""}`;
    }
    const depth = k.parent_run_id === root.id ? "  " : "      ";
    console.log(`${depth}${k.name.padEnd(16)} ${s(t).padStart(7)}  ${note}`);
  }
}
