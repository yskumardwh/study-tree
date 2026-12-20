import { randomUUID } from "node:crypto";
import type { MapIdeaOut, MapLinkOut, MapLinkType, MapPage, TopicMapOut } from "@study-tree/contracts";
import type { Db } from "./db.ts";
import { cardQuestion, linkSentence, type CheckedLink, type MapIdea, type TopicMap } from "./subject-map.ts";

/**
 * R5 (20 Dec 2026): the subject map's saved state. One topic at a time: its ideas, the book's checked links
 * (hidden until the student asks for one they missed) and the student's own links with their check.
 */

interface IdeaRow { id: string; name: string; meaning: string; material_id: string | null; pdf_page: number | null; page_label: string | null }
interface LinkRow {
  id: string; from_idea: string; to_idea: string; type: MapLinkType; made_by: "you" | "book"; revealed: boolean;
  verdict: MapLinkOut["verdict"]; reason: string; book_words: string; material_id: string | null; pdf_page: number | null; page_label: string | null;
}

const pageOf = (r: { material_id: string | null; pdf_page: number | null; page_label: string | null }): MapPage | null =>
  r.material_id && r.pdf_page !== null && r.page_label ? { materialId: r.material_id, pdfPage: r.pdf_page, label: r.page_label } : null;

export class MapStore {
  constructor(private readonly db: Db) {}

  async on(): Promise<boolean> {
    const res = await this.db.query<{ value: string }>("SELECT value FROM settings WHERE key = 'subject_map'");
    return res.rows[0]?.value === "on";
  }

  async setOn(on: boolean): Promise<void> {
    await this.db.query("INSERT INTO settings (key, value) VALUES ('subject_map', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [on ? "on" : "off"]);
  }

  async ideas(topicId: string): Promise<(MapIdea & { id: string; materialId: string | null; pdfPage: number | null })[]> {
    const res = await this.db.query<IdeaRow>("SELECT id, name, meaning, material_id, pdf_page, page_label FROM map_ideas WHERE topic_id = $1 ORDER BY position", [topicId]);
    return res.rows.map((r) => ({ id: r.id, name: r.name, meaning: r.meaning, page: r.page_label ?? "", aka: [], materialId: r.material_id, pdfPage: r.pdf_page }));
  }

  /** The map as the screen shows it, or null if the topic has none yet. */
  async get(topicId: string, title: string): Promise<TopicMapOut | null> {
    const ideas = await this.db.query<IdeaRow>("SELECT id, name, meaning, material_id, pdf_page, page_label FROM map_ideas WHERE topic_id = $1 ORDER BY position", [topicId]);
    if (!ideas.rows.length) return null;
    const links = await this.db.query<LinkRow>(
      "SELECT id, from_idea, to_idea, type, made_by, revealed, verdict, reason, book_words, material_id, pdf_page, page_label FROM map_links WHERE topic_id = $1 ORDER BY created_at, id",
      [topicId],
    );
    const usage = await this.db.query<{ model: string | null; input_tokens: number; output_tokens: number; at: Date }>("SELECT model, input_tokens, output_tokens, at FROM map_usage WHERE topic_id = $1", [topicId]);
    const name = new Map(ideas.rows.map((r) => [r.id, r.name]));
    const mine = new Set(links.rows.filter((l) => l.made_by === "you").map((l) => `${l.from_idea}|${l.to_idea}`));
    const shown = links.rows.filter((l) => l.made_by === "you" || l.revealed);
    const hidden = links.rows.filter((l) => l.made_by === "book" && !l.revealed && !mine.has(`${l.from_idea}|${l.to_idea}`)).length;
    const u = usage.rows[0];
    return {
      topicId,
      title,
      ideas: ideas.rows.map((r): MapIdeaOut => ({ id: r.id, name: r.name, meaning: r.meaning, page: pageOf(r) })),
      links: shown.map((l): MapLinkOut => {
        const named = { from: name.get(l.from_idea)!, type: l.type, to: name.get(l.to_idea)! };
        return {
          id: l.id, fromId: l.from_idea, toId: l.to_idea, type: l.type, by: l.made_by, verdict: l.verdict, reason: l.reason, bookWords: l.book_words, page: pageOf(l),
          card: l.verdict === "supported" ? { question: cardQuestion(named), answer: linkSentence(named) } : null,
        };
      }),
      hidden,
      usage: u ? { model: u.model, inputTokens: u.input_tokens, outputTokens: u.output_tokens, at: new Date(u.at).toISOString() } : null,
    };
  }

  /** Saves a freshly built map: its ideas and the book's kept links. Replaces any earlier map of the topic. */
  async save(topicId: string, map: TopicMap, pages: { label: string; materialId: string; pdfPage: number }[], model: string | null): Promise<void> {
    const byLabel = new Map(pages.map((p) => [p.label, p]));
    await this.db.transaction(async (tx) => {
      await tx.query("DELETE FROM map_ideas WHERE topic_id = $1", [topicId]);
      const ids = new Map<string, string>();
      for (const [k, i] of map.ideas.entries()) {
        const id = randomUUID();
        ids.set(i.name, id);
        const p = byLabel.get(i.page);
        await tx.query("INSERT INTO map_ideas (id, topic_id, position, name, meaning, material_id, pdf_page, page_label) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)", [
          id, topicId, k, i.name, i.meaning, p?.materialId ?? null, p?.pdfPage ?? null, p?.label ?? null,
        ]);
      }
      for (const l of map.links) {
        const from = ids.get(l.from);
        const to = ids.get(l.to);
        if (l.dropped || !from || !to) continue;
        const p = byLabel.get(l.page);
        await tx.query(
          `INSERT INTO map_links (id, topic_id, from_idea, to_idea, type, made_by, verdict, reason, book_words, material_id, pdf_page, page_label)
           VALUES ($1, $2, $3, $4, $5, 'book', $6, $7, $8, $9, $10, $11)`,
          [randomUUID(), topicId, from, to, l.type, l.verdict, l.reason, l.bookWords, p?.materialId ?? null, p?.pdfPage ?? null, p?.label ?? null],
        );
      }
      const u = map.usage;
      await tx.query(
        `INSERT INTO map_usage (topic_id, model, input_tokens, output_tokens) VALUES ($1, $2, $3, $4)
         ON CONFLICT (topic_id) DO UPDATE SET model = EXCLUDED.model, input_tokens = EXCLUDED.input_tokens, output_tokens = EXCLUDED.output_tokens, at = now()`,
        [topicId, model, u.inputTokens, u.outputTokens],
      );
    });
  }

  /** A student's checked link. */
  async addLink(topicId: string, link: CheckedLink & { fromId: string; toId: string }, page: MapPage | null): Promise<string> {
    const id = randomUUID();
    await this.db.query(
      `INSERT INTO map_links (id, topic_id, from_idea, to_idea, type, made_by, verdict, reason, book_words, material_id, pdf_page, page_label)
       VALUES ($1, $2, $3, $4, $5, 'you', $6, $7, $8, $9, $10, $11)`,
      [id, topicId, link.fromId, link.toId, link.type, link.verdict, link.reason, link.bookWords, page?.materialId ?? null, page?.pdfPage ?? null, page?.label ?? null],
    );
    return id;
  }

  async hasLink(topicId: string, fromId: string, type: string, toId: string): Promise<boolean> {
    const res = await this.db.query("SELECT 1 FROM map_links WHERE topic_id = $1 AND made_by = 'you' AND from_idea = $2 AND type = $3 AND to_idea = $4", [topicId, fromId, type, toId]);
    return res.rows.length > 0;
  }

  /** Removes one of the student's links (the book's can't be removed); the topic it was in, or null. */
  async deleteLink(id: string): Promise<string | null> {
    const res = await this.db.query<{ topic_id: string }>("DELETE FROM map_links WHERE id = $1 AND made_by = 'you' RETURNING topic_id", [id]);
    return res.rows[0]?.topic_id ?? null;
  }

  /** Shows the next book link the student hasn't made; false if none is left. */
  async reveal(topicId: string): Promise<boolean> {
    const res = await this.db.query(
      `UPDATE map_links SET revealed = true WHERE id = (
         SELECT b.id FROM map_links b
          WHERE b.topic_id = $1 AND b.made_by = 'book' AND NOT b.revealed
            AND NOT EXISTS (SELECT 1 FROM map_links y WHERE y.topic_id = b.topic_id AND y.made_by = 'you' AND y.from_idea = b.from_idea AND y.to_idea = b.to_idea)
          ORDER BY b.created_at, b.id LIMIT 1)
       RETURNING id`,
      [topicId],
    );
    return res.rows.length > 0;
  }
}
