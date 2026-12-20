import { McpServer } from "@modelcontextprotocol/server";
import {
  BookSearchResponse,
  CardMaterialResponse,
  LibraryResponse,
  SavedPlanResponse,
  TopicMapResponse,
  TopicProgressResponse,
  type Subject,
} from "@study-tree/contracts";
import { z } from "zod";

/**
 * R6 step 6 (20 Dec 2026): study tree as an MCP server, for the Claude desktop app on the student's laptop. It reads
 * through the running study tree API (the database is open in the API; PGlite allows one process), never writes, and
 * calls no model: every tool here is free. The Claude app asks the student before each tool call.
 * Proposal: C:\dev\proposals\2026-12-20-study-tree-r6-exam-coach.md, section 3.
 */

export const MCP_VERSION = "0.1.0";

/** GET or POST JSON on the study tree API; throws the API's own error words. */
export type ApiCall = <T>(path: string, schema: { parse(v: unknown): T }, body?: unknown) => Promise<T>;

export function httpApi(base: string, fetchFn: typeof fetch = fetch): ApiCall {
  return async (path, schema, body) => {
    let res: Response;
    try {
      res = await fetchFn(`${base}${path}`, body === undefined ? undefined : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    } catch {
      throw new Error(`Study tree is not running at ${base}. Start it (pnpm dev), then try again.`);
    }
    const json = (await res.json().catch(() => null)) as { error?: string } | null;
    if (!res.ok) throw new Error(json?.error ?? `Study tree answered ${res.status}.`);
    return schema.parse(json);
  };
}

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const failed = (e: unknown) => ({ content: [{ type: "text" as const, text: e instanceof Error ? e.message : String(e) }], isError: true });
const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/** The one item whose name matches: exactly, else the only one that starts with or contains the words. */
export function pick<T>(items: T[], name: (x: T) => string, asked: string, what: string): T {
  const q = norm(asked);
  const exact = items.filter((x) => norm(name(x)) === q);
  if (exact.length === 1) return exact[0]!;
  for (const test of [(n: string) => n.startsWith(q), (n: string) => n.includes(q)]) {
    const found = items.filter((x) => test(norm(name(x))));
    if (found.length === 1) return found[0]!;
    if (found.length > 1) throw new Error(`More than one ${what} matches "${asked}": ${found.map(name).join("; ")}.`);
  }
  throw new Error(`No ${what} called "${asked}". There are: ${items.map(name).join("; ") || "none"}.`);
}

const STATUS: Record<string, string> = { not_started: "not started", taught: "taught", checked: "checked", revised: "revised" };

export function createStudyTreeMcp(api: ApiCall): McpServer {
  const server = new McpServer({ name: "study-tree", version: MCP_VERSION });
  const subjects = async () => (await api("/api/library", LibraryResponse)).subjects;
  const subjectNamed = async (name: string): Promise<Subject> => pick(await subjects(), (s) => s.name, name, "subject");
  const readOnly = { readOnlyHint: true, openWorldHint: false };
  const subjectArg = z.string().min(1).describe("The subject's name, as my_subjects lists it.");

  server.registerTool(
    "my_subjects",
    { title: "My subjects", description: "The student's subjects in study tree, each with its books and syllabus topics (and their progress). Call this first to learn the names the other tools take.", inputSchema: z.object({}), annotations: readOnly },
    async () => {
      try {
        const all = await subjects();
        if (!all.length) return text("No subjects yet.");
        return text(all.map((s) => [
          `${s.name}: ${s.materials.length} book${s.materials.length === 1 ? "" : "s"} (${s.materials.map((m) => m.name).join(", ") || "none"})`,
          ...s.topics.map((t) => `  - ${t.title} (${STATUS[t.status] ?? t.status})`),
        ].join("\n")).join("\n\n"));
      } catch (e) {
        return failed(e);
      }
    },
  );

  server.registerTool(
    "search_my_books",
    { title: "Search my books", description: "Word search in one subject's own textbooks. Returns up to 8 pages with the book, page number and the matching words. Quote these pages; don't add facts that aren't on them.", inputSchema: z.object({ subject: subjectArg, query: z.string().min(1).max(500).describe("Words to look for.") }), annotations: readOnly },
    async ({ subject, query }) => {
      try {
        const s = await subjectNamed(subject);
        const r = await api(`/api/subjects/${s.id}/search`, BookSearchResponse, { query });
        if (!r.hits.length) return text(`Nothing in ${s.name}'s books matches "${query}" (${r.searched} pages searched).`);
        return text(r.hits.map((h, i) => `${i + 1}. ${h.bookName}, ${h.printedPage ? `p. ${h.printedPage}` : `PDF p. ${h.pdfPage}`}: ${h.snippet.map((p) => (p.hit ? `**${p.text}**` : p.text)).join("")}`).join("\n"));
      } catch (e) {
        return failed(e);
      }
    },
  );

  server.registerTool(
    "my_weak_topics",
    { title: "My weak topics", description: "One subject's syllabus topics that need more work and why: points in Check my answer or links in Connect the ideas that contradicted the book, or taught but not yet checked. Also how many are not started.", inputSchema: z.object({ subject: subjectArg }), annotations: readOnly },
    async ({ subject }) => {
      try {
        const s = await subjectNamed(subject);
        const { topics } = await api(`/api/subjects/${s.id}/progress`, TopicProgressResponse);
        const weak = topics.filter((t) => t.weakBecause.length);
        const notStarted = topics.filter((t) => t.status === "not_started");
        const lines = weak.length ? weak.map((t) => `- ${t.title} (${STATUS[t.status]}): ${t.weakBecause.join("; ")}`) : ["No weak topics found."];
        lines.push(`Not started: ${notStarted.length} of ${topics.length} topics${notStarted.length ? ` (${notStarted.map((t) => t.title).join(", ")})` : ""}.`);
        return text(`${s.name}\n${lines.join("\n")}`);
      } catch (e) {
        return failed(e);
      }
    },
  );

  server.registerTool(
    "my_plan",
    { title: "My study plan", description: "One subject's saved study plan (made and approved in study tree's Plan my study): the exam date, today's study, planned topics the student missed, and every day with its date, to read or to put in a calendar.", inputSchema: z.object({ subject: subjectArg }), annotations: readOnly },
    async ({ subject }) => {
      try {
        const s = await subjectNamed(subject);
        const { plan, today } = await api(`/api/subjects/${s.id}/plan`, SavedPlanResponse);
        if (!plan) return text(`${s.name} has no saved plan. The student can make one in study tree (My books, Plan my study).`);
        const item = (x: (typeof plan.plan.days)[number]["items"][number]) => (x.kind === "new" ? `learn ${x.title}` : x.kind === "revise" ? `revise ${x.title}` : "past papers and weakest topics") + ` (${x.minutes} min)`;
        const lines = [
          `${s.name}: exam on ${plan.examDate}, ${plan.minutesPerDay} minutes a day. Today is ${today}.`,
          ...(plan.missed.length ? [`Missed: ${plan.missed.map((m) => `${m.title} (planned ${m.date})`).join(", ")}.`] : []),
          ...(plan.plan.dropped.length ? [`Did not fit: ${plan.plan.dropped.map((d) => d.title).join(", ")}.`] : []),
          "Days:",
          ...plan.plan.days.map((d) => `${d.date}${d.date === today ? " (today)" : ""}: ${d.items.map(item).join("; ") || "nothing due"}`),
        ];
        return text(lines.join("\n"));
      } catch (e) {
        return failed(e);
      }
    },
  );

  server.registerTool(
    "show_map",
    { title: "Show a topic's map", description: "A topic's main ideas and the links between them from Connect the ideas, each link with its check against the book (supported, contradicts, not in book), the book's words and page.", inputSchema: z.object({ subject: subjectArg, topic: z.string().min(1).describe("The topic's title, as my_subjects lists it.") }), annotations: readOnly },
    async ({ subject, topic }) => {
      try {
        const s = await subjectNamed(subject);
        const t = pick(s.topics, (x) => x.title, topic, "topic");
        const { map } = await api(`/api/topics/${t.id}/map`, TopicMapResponse);
        if (!map) return text(`${t.title} has no map yet. The student can make one in study tree (Connect the ideas).`);
        const name = (id: string) => map.ideas.find((i) => i.id === id)?.name ?? "?";
        return text([
          `${t.title}: ${map.ideas.length} ideas.`,
          ...map.ideas.map((i) => `- ${i.name}: ${i.meaning}${i.page ? ` (${i.page.label})` : ""}`),
          map.links.length ? "Links:" : "No links yet.",
          ...map.links.map((l) => `- ${name(l.fromId)} ${l.type} ${name(l.toId)} [${l.by === "you" ? "student's" : "book's"} link: ${l.verdict}]${l.bookWords ? ` Book: "${l.bookWords}"` : ""}${l.page ? ` (${l.page.label})` : ""}`),
          ...(map.hidden ? [`${map.hidden} more links in the book that the student hasn't found yet.`] : []),
        ].join("\n"));
      } catch (e) {
        return failed(e);
      }
    },
  );

  server.registerTool(
    "make_cards",
    { title: "Material for revision cards", description: "To make revision cards on a topic: its existing cards (from Connect the ideas) and its first book pages with their page labels. Write new cards only from these pages, and give each card's page.", inputSchema: z.object({ subject: subjectArg, topic: z.string().min(1).describe("The topic's title, as my_subjects lists it.") }), annotations: readOnly },
    async ({ subject, topic }) => {
      try {
        const s = await subjectNamed(subject);
        const t = pick(s.topics, (x) => x.title, topic, "topic");
        const m = await api(`/api/topics/${t.id}/card-material`, CardMaterialResponse);
        if (!m.pages.length && !m.cards.length) return text(`${m.topic} has no pages linked yet, so there is nothing to make cards from.`);
        return text([
          `${m.subject}, ${m.topic}.`,
          m.cards.length ? "Cards the student already has:" : "No cards yet.",
          ...m.cards.map((c) => `- Q: ${c.question} A: ${c.answer}${c.page ? ` (${c.page})` : ""}`),
          ...m.pages.map((p) => `\n--- ${p.label} ---\n${p.text}`),
        ].join("\n"));
      } catch (e) {
        return failed(e);
      }
    },
  );

  return server;
}
