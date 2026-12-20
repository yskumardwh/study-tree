import type { FastifyInstance } from "fastify";
import { MapLinkBody, MapSetting, TopicMapResponse } from "@study-tree/contracts";
import type { Library } from "./library.ts";
import { ShownError, type ChatProvider } from "./provider.ts";
import { buildTopicMap, checkLinks, linkPages, type LinkType } from "./subject-map.ts";

/**
 * R5 Connect the ideas (20 Dec 2026): the switch; a topic's map (its main ideas, pulled from its pages once, about
 * 5 cents with Sonnet); the student's links, each checked against the pages (Haiku, under half a cent); and the
 * book's links, shown one at a time when the student asks for one they missed.
 * Proposal: C:\dev\proposals\2026-12-19-study-tree-r5-subject-map.md.
 */

/** Pages read to pull a topic's ideas: more than a lesson's six, since the map should cover the whole topic. */
export const MAP_PAGES = 16;
const OFF = "Connect the ideas is off. Turn it on in My books.";

export function mapRoutes(app: FastifyInstance, deps: { library: Library; provider: ChatProvider }): void {
  const { library, provider } = deps;
  const maps = library.maps;

  app.get("/api/subject-map", async () => MapSetting.parse({ on: await maps.on() }));
  app.put("/api/subject-map", async (req, reply) => {
    const parsed = MapSetting.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Say whether Connect the ideas is on." });
    await maps.setOn(parsed.data.on);
    return MapSetting.parse({ on: await maps.on() });
  });

  const mapReply = async (topicId: string, title: string) => TopicMapResponse.parse({ map: await maps.get(topicId, title) });

  app.get<{ Params: { id: string } }>("/api/topics/:id/map", async (req, reply) => {
    const topic = await library.topicInfo(req.params.id);
    if (!topic) return reply.code(404).send({ error: "This topic is not there any more." });
    return mapReply(topic.id, topic.title);
  });

  /** Pulls the topic's ideas and the book's links (once; again only if asked). */
  app.post<{ Params: { id: string } }>("/api/topics/:id/map", async (req, reply) => {
    if (!(await maps.on())) return reply.code(409).send({ error: OFF });
    const topic = await library.topicInfo(req.params.id);
    if (!topic) return reply.code(404).send({ error: "This topic is not there any more." });
    const pages = await library.topicPages(topic.id, MAP_PAGES);
    if (!pages.length) return reply.code(400).send({ error: "This topic has no pages yet. Link its pages first." });
    try {
      const map = await buildTopicMap(
        { extract: (i) => provider.topicMap(i), checkClaims: (i) => provider.checkClaims(i) },
        { topic: topic.title, pages: pages.map((p) => ({ label: p.label, materialId: p.materialId, pdfPage: p.pdfPage, text: p.text })) },
      );
      if (map.ideas.length < 2) return reply.code(502).send({ error: "Couldn't find this topic's main ideas in its pages. Check its pages, then try again." });
      await maps.save(topic.id, map, pages, provider.model);
    } catch (err) {
      if (err instanceof ShownError) return reply.code(502).send({ error: err.message });
      throw err;
    }
    return mapReply(topic.id, topic.title);
  });

  /** The student's link, checked against the pages. */
  app.post<{ Params: { id: string } }>("/api/topics/:id/map/links", async (req, reply) => {
    const parsed = MapLinkBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Choose two ideas and how they are linked." });
    if (!(await maps.on())) return reply.code(409).send({ error: OFF });
    const topic = await library.topicInfo(req.params.id);
    if (!topic) return reply.code(404).send({ error: "This topic is not there any more." });
    const { fromId, type, toId } = parsed.data;
    if (fromId === toId) return reply.code(400).send({ error: "Choose two different ideas." });
    const ideas = await maps.ideas(topic.id);
    const from = ideas.find((i) => i.id === fromId);
    const to = ideas.find((i) => i.id === toId);
    if (!from || !to) return reply.code(400).send({ error: "These ideas aren't in this topic's map any more. Reopen the map." });
    if (await maps.hasLink(topic.id, fromId, type, toId)) return reply.code(400).send({ error: "You've made this link already." });
    const pages = (await library.topicPages(topic.id, MAP_PAGES)).map((p) => ({ label: p.label, materialId: p.materialId, pdfPage: p.pdfPage, text: p.text }));
    const link = { n: 1, from: from.name, type: type as LinkType, to: to.name };
    try {
      const checked = (await checkLinks((i) => provider.checkClaims(i), [link], (l) => linkPages(l, ideas, pages))).links[0]!;
      const page = pages.find((p) => p.label === checked.page) ?? null;
      await maps.addLink(topic.id, { ...checked, fromId, toId }, page && { label: page.label, materialId: page.materialId, pdfPage: page.pdfPage });
    } catch (err) {
      if (err instanceof ShownError) return reply.code(502).send({ error: err.message });
      throw err;
    }
    return mapReply(topic.id, topic.title);
  });

  app.delete<{ Params: { id: string } }>("/api/map-links/:id", async (req, reply) => {
    const topicId = await maps.deleteLink(req.params.id);
    if (!topicId) return reply.code(404).send({ error: "This link is not there any more." });
    const topic = await library.topicInfo(topicId);
    return mapReply(topicId, topic?.title ?? "");
  });

  /** One book link the student hasn't made yet. */
  app.post<{ Params: { id: string } }>("/api/topics/:id/map/reveal", async (req, reply) => {
    const topic = await library.topicInfo(req.params.id);
    if (!topic) return reply.code(404).send({ error: "This topic is not there any more." });
    if (!(await maps.reveal(topic.id))) return reply.code(400).send({ error: "You've made or seen every link the book states for this topic." });
    return mapReply(topic.id, topic.title);
  });
}
