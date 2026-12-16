import { useEffect, useMemo, useState } from "react";
import { branchName, type Conversation, type RevisionItem, type Subject } from "@study-tree/contracts";
import { api } from "./api.ts";
import { isDue } from "./RevisionPage.tsx";
import { dollarsOf, dollarsText } from "./cost.ts";
import { SaveMenu } from "./SaveMenu.tsx";
import { topicDoc } from "./saveDoc.ts";

/**
 * Topics dashboard (13 Dec): everything you've studied, one tile per topic; a topic's own page shows its chats
 * with their side chats as small graphs, and what you learned. Built from data the app already has: no Claude calls.
 * A side chat counts under its own topic, else under its chat's.
 */

const DAY = 24 * 60 * 60 * 1000;
const NO_TOPIC = "\u0000none";

export interface Topic {
  key: string;
  name: string | null;
  emoji: string;
  chats: Conversation[];
  sides: RevisionItem[];
  questions: number;
  last: number;
  due: number;
}

export function topicsOf(conversations: Conversation[], items: RevisionItem[]): Topic[] {
  const byId = new Map(conversations.map((c) => [c.id, c]));
  const map = new Map<string, { chats: Map<string, Conversation>; own: Set<string>; sides: RevisionItem[] }>();
  const at = (key: string) => {
    if (!map.has(key)) map.set(key, { chats: new Map(), own: new Set(), sides: [] });
    return map.get(key)!;
  };
  for (const c of conversations) {
    const t = at(c.topic ?? NO_TOPIC);
    t.chats.set(c.id, c);
    t.own.add(c.id);
  }
  for (const i of items) {
    const chat = byId.get(i.conversationId);
    const key = i.thread.topic ?? chat?.topic ?? NO_TOPIC;
    const t = at(key);
    t.sides.push(i);
    if (chat) t.chats.set(chat.id, chat);
  }
  return [...map.entries()].map(([key, t]) => {
    const chats = [...t.chats.values()].sort((a, b) => b.questionCount - a.questionCount);
    // Questions: the main chats that belong to this topic, plus the side chats counted here.
    const questions = [...t.own].reduce((n, id) => n + (byId.get(id)?.questionCount ?? 0), 0) + t.sides.reduce((n, s) => n + s.answers, 0);
    const last = Math.max(0, ...chats.map((c) => Date.parse(c.updatedAt)), ...t.sides.map((s) => Date.parse(s.thread.lastRevisedAt ?? s.thread.createdAt)));
    return {
      key, name: key === NO_TOPIC ? null : key, emoji: chats[0]?.emoji ?? "🗂️", chats, sides: t.sides,
      questions, last, due: t.sides.filter((s) => isDue(s)).length,
    };
  });
}

/** Five steps: how far you went, from questions and side chats. */
export const depthOf = (t: Topic) => Math.max(1, Math.min(5, Math.round((t.questions + 2 * t.sides.length) / 6)));

export const agoText = (ms: number, now = Date.now()) => {
  const d = Math.floor((now - ms) / DAY);
  return d <= 0 ? "today" : d === 1 ? "yesterday" : `${d} days ago`;
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "Suggest topics": one naming-sized call per chat; a rough figure shown before you agree. */
const SUGGEST_TOKENS = { input: 900, output: 60 };

export function TopicsPage(props: {
  conversations: Conversation[];
  items: RevisionItem[] | null;
  model: string | null;
  onOpenChat: (id: string) => void;
  onOpenSide: (item: RevisionItem) => void;
  onRename: (from: string, to: string) => Promise<void>;
  onSuggest: () => Promise<{ named: number; failed: number }>;
  onRevise: (topic: string) => void;
  onCards: (topic: string, items: RevisionItem[]) => void;
  /** Phase 1a slice 2 (16 Dec): opens My books, where the syllabus topics are. */
  onOpenBooks?: () => void;
}) {
  const [sort, setSort] = useState<"recent" | "most" | "az">("recent");
  const [subjects, setSubjects] = useState<Subject[]>([]);
  useEffect(() => {
    let live = true;
    api.library().then((r) => live && setSubjects(r.subjects), () => undefined);
    return () => {
      live = false;
    };
  }, []);
  const withTopics = subjects.filter((x) => x.topics.length > 0);
  const [dueOnly, setDueOnly] = useState(false);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const items = props.items ?? [];
  const topics = useMemo(() => topicsOf(props.conversations, items), [props.conversations, items]);

  const open = openKey ? topics.find((t) => t.key === openKey) : undefined;
  if (open) {
    return (
      <TopicDetail
        topic={open}
        onBack={() => setOpenKey(null)}
        onOpenChat={props.onOpenChat}
        onOpenSide={props.onOpenSide}
        onRename={async (to) => {
          await props.onRename(open.name!, to);
          setOpenKey(to);
        }}
        merging={(to) => to !== open.name && topics.some((t) => t.name === to)}
        onRevise={() => props.onRevise(open.name!)}
        onCards={() => props.onCards(open.name!, open.sides)}
      />
    );
  }

  const named = topics.filter((t) => t.name !== null && (!dueOnly || t.due > 0));
  named.sort(
    sort === "recent" ? (a, b) => b.last - a.last
      : sort === "most" ? (a, b) => b.questions + b.sides.length - (a.questions + a.sides.length)
        : (a, b) => a.name!.localeCompare(b.name!),
  );
  const none = topics.find((t) => t.name === null);
  // Not chats where you chose "No topic".
  const untagged = props.conversations.filter((c) => c.topic === null && c.topicSource === null && c.questionCount > 0).length;
  const estimate = dollarsOf([{ model: props.model, inputTokens: SUGGEST_TOKENS.input * untagged, outputTokens: SUGGEST_TOKENS.output * untagged }]);

  const suggest = async () => {
    setSuggesting(true);
    setSaid(null);
    try {
      const r = await props.onSuggest();
      setSaid(`Claude suggested topics for ${plural(r.named, "chat")}${r.failed ? `; ${r.failed} could not be done` : ""}. Change any of them from the chat's tag in the sidebar.`);
    } catch (err) {
      setSaid((err as Error).message);
    } finally {
      setSuggesting(false);
      setAsking(false);
    }
  };

  const tile = (t: Topic) => (
    <button key={t.key} type="button" className={t.name ? "t-tile" : "t-tile none"} onClick={() => setOpenKey(t.key)}
      aria-label={`Topic: ${t.name ?? "No topic yet"}`}>
      {t.due > 0 && <span className="t-due">{t.due} due</span>}
      <span className="t-emo" aria-hidden="true">{t.name ? t.emoji : "🗂️"}</span>
      <span className="t-name">{t.name ?? "No topic yet"}</span>
      <span className="t-counts">
        {plural(t.chats.length, "chat")} · {plural(t.sides.length, "side chat")} · {plural(t.questions, "question")}
      </span>
      {t.name && (
        <span className="t-depth" title="How far you went" aria-hidden="true">
          {[1, 2, 3, 4, 5].map((i) => <i key={i} className={i <= depthOf(t) ? "on" : undefined} />)}
        </span>
      )}
      {t.last > 0 && <span className="t-when">Last studied {agoText(t.last)}</span>}
    </button>
  );

  return (
    <div className="topics-page">
      <header className="t-head">
        <h1>Topics</h1>
        <p>Everything you've studied, by topic. Opening this page makes no Claude calls.</p>
      </header>
      {withTopics.length > 0 && (
        <section className="t-syllabus" aria-label="From your syllabus">
          <h2>From your syllabus</h2>
          <ul>
            {withTopics.map((x) => {
              const notStarted = x.topics.filter((t) => t.status === "not_started").length;
              return (
                <li key={x.id}>
                  <strong>{x.name}</strong>: {x.topics.length} {x.topics.length === 1 ? "topic" : "topics"}, {notStarted} not started
                </li>
              );
            })}
          </ul>
          {props.onOpenBooks && (
            <button type="button" className="t-chip" onClick={props.onOpenBooks}>Open My books</button>
          )}
        </section>
      )}
      <div className="t-controls">
        <span className="t-seg" role="group" aria-label="Sort">
          <button type="button" aria-pressed={sort === "recent"} onClick={() => setSort("recent")}>Last studied</button>
          <button type="button" aria-pressed={sort === "most"} onClick={() => setSort("most")}>Most studied</button>
          <button type="button" aria-pressed={sort === "az"} onClick={() => setSort("az")}>A to Z</button>
        </span>
        <button type="button" className="t-chip" aria-pressed={dueOnly} onClick={() => setDueOnly(!dueOnly)}>Due for revision</button>
        {untagged > 0 && !asking && (
          <button type="button" className="t-suggest" onClick={() => setAsking(true)}>
            Suggest topics for {plural(untagged, "chat")}
          </button>
        )}
      </div>
      {asking && (
        <div className="t-ask" role="group" aria-label="Suggest topics">
          <p>
            Claude reads the first question and answer of each chat without a topic and suggests one: {plural(untagged, "small call")},
            {estimate !== null ? ` ${dollarsText(estimate)} in all (an estimate)` : " a few tokens each"}. Chat names stay as they are.
          </p>
          <button type="button" className="t-go" disabled={suggesting} onClick={() => void suggest()}>
            {suggesting ? "Suggesting…" : "Suggest topics"}
          </button>
          <button type="button" disabled={suggesting} onClick={() => setAsking(false)}>Cancel</button>
        </div>
      )}
      {said && <p className="t-said" role="status">{said}</p>}
      {topics.length === 0 ? (
        <p className="t-empty">No chats yet. Ask a question: each chat gets a topic and shows up here.</p>
      ) : (
        <div className="t-grid">
          {named.map(tile)}
          {none && !dueOnly && tile(none)}
        </div>
      )}
      {dueOnly && named.length === 0 && <p className="t-empty">Nothing due: you've gone over every side chat in the last 7 days.</p>}
    </div>
  );
}

function TopicDetail(props: {
  topic: Topic;
  onBack: () => void;
  onOpenChat: (id: string) => void;
  onOpenSide: (item: RevisionItem) => void;
  onRename: (to: string) => Promise<void>;
  merging: (to: string) => boolean;
  onRevise: () => void;
  onCards: () => void;
}) {
  const t = props.topic;
  const [name, setName] = useState(t.name ?? "");
  const [said, setSaid] = useState<string | null>(null);
  const save = async () => {
    const to = name.replace(/\s+/g, " ").trim();
    if (!t.name || !to || to === t.name) return setName(t.name ?? "");
    const merge = props.merging(to);
    await props.onRename(to);
    setSaid(merge ? `Merged into “${to}”.` : `Renamed to “${to}” everywhere.`);
  };
  const points = t.sides.flatMap((s) => (s.keyPoints?.points ?? []).map((p, i) => ({ key: `${s.thread.id}:${i}`, p, from: branchName(s.thread) })));
  return (
    <div className="topics-page topic-detail">
      <button type="button" className="t-back" onClick={props.onBack}>‹ All topics</button>
      <div className="t-title">
        <span aria-hidden="true">{t.name ? t.emoji : "🗂️"}</span>
        {t.name ? (
          <input
            aria-label="Topic name (rename, or type an existing topic to merge)"
            value={name}
            maxLength={40}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => void save()}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
              if (e.key === "Escape") setName(t.name ?? "");
            }}
          />
        ) : (
          <h1>No topic yet</h1>
        )}
      </div>
      <p className="t-said" role="status">{said ?? (t.name ? "Rename here; it changes everywhere. Type an existing topic's name to merge the two." : "")}</p>
      <p className="t-sub">
        {plural(t.chats.length, "chat")} · {plural(t.sides.length, "side chat")} · {plural(t.questions, "question")}
        {t.last > 0 && ` · last studied ${agoText(t.last)}`}
        {t.due > 0 && <b className="t-due-text"> · {t.due} due for revision</b>}
      </p>
      <div className="t-cols">
        <section className="t-box" aria-label="Its chats and side chats">
          <h2>Its chats and side chats</h2>
          {t.chats.map((c) => {
            const sides = t.sides.filter((s) => s.conversationId === c.id);
            return (
              <div key={c.id} className="t-chat">
                <button type="button" className="t-chat-name" onClick={() => props.onOpenChat(c.id)}>
                  {c.emoji ?? "🌱"} {c.title}
                </button>
                <MiniGraph questions={c.questionCount} sides={sides} onOpenSide={props.onOpenSide} />
              </div>
            );
          })}
        </section>
        <section className="t-box" aria-label="What you learned">
          <h2>What you learned</h2>
          {points.length > 0 ? (
            <ul className="t-points">
              {points.map((x) => <li key={x.key}>{x.p} <small>· {x.from}</small></li>)}
            </ul>
          ) : (
            <p className="t-empty">No key points yet. Make them with "What I learned" in a side chat.</p>
          )}
          {t.name && (
            <div className="t-acts">
              <button type="button" onClick={props.onRevise}>Revise this topic</button>
              {t.sides.length > 0 && <button type="button" onClick={props.onCards}>Study cards</button>}
              {points.length > 0 && (
                <SaveMenu label="Save notes" build={() => topicDoc(t.name!, t.sides.map((s) => ({ thread: s.thread, keyPoints: s.keyPoints, chatTitle: s.conversationTitle })))} />
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

const LANE = ["#8fe0cf", "#f5c84c", "#3cc2b1", "#97a9ec", "#d995c8", "#f0a64a"];

/** A chat in one row (its questions on the main lane) and its side chats in their lanes, as in the sidebar's graph. */
function MiniGraph(props: { questions: number; sides: RevisionItem[]; onOpenSide: (item: RevisionItem) => void }) {
  const rows = props.sides;
  const x = (l: number) => 9 + l * 14;
  const levelOf = (s: RevisionItem) => Math.min(5, (s.path?.length ?? 0) + 1);
  const w = x(Math.max(0, ...rows.map(levelOf))) + 9;
  return (
    <ul className="t-graph" aria-label="Side chats">
      <li className="t-g-row t-g-first">
        <svg className="t-g-lanes" width={w} viewBox={`0 0 ${w} 26`} aria-hidden="true">
          <line x1={x(0)} y1={13} x2={x(0)} y2={rows.length ? 26 : 13} stroke={LANE[0]} strokeWidth={2} />
          <circle cx={x(0)} cy={13} r={4.5} className="t-g-q" stroke={LANE[0]} strokeWidth={2} />
        </svg>
        <span>{plural(props.questions, "question")}</span>
      </li>
      {rows.map((s, i) => {
        const level = levelOf(s);
        const last = i === rows.length - 1;
        return (
          <li key={s.thread.id} className="t-g-row">
            <svg className="t-g-lanes" width={w} viewBox={`0 0 ${w} 26`} aria-hidden="true">
              {!last && <line x1={x(0)} y1={0} x2={x(0)} y2={26} stroke={LANE[0]} strokeWidth={2} />}
              <path d={`M${x(level - 1)} 0 C${x(level - 1)} 9 ${x(level)} 5 ${x(level)} 13`} fill="none" stroke={LANE[level]} strokeWidth={2} />
              <circle cx={x(level)} cy={13} r={4.5} fill={LANE[level]} />
            </svg>
            <button type="button" onClick={() => props.onOpenSide(s)} aria-label={`Side chat: ${branchName(s.thread)}`}>
              {branchName(s.thread)}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
