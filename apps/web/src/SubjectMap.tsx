import { useEffect, useState } from "react";
import { LINK_TYPES, type MapIdeaOut, type MapLinkOut, type MapLinkType, type TopicMapOut } from "@study-tree/contracts";
import { api, bookPageUrl } from "./api.ts";
import { VERDICT } from "./MyAnswer.tsx";
import { Dialog } from "./persona.tsx";

/**
 * R5 Connect the ideas (20 Dec 2026): after a topic's lesson, its main ideas as boxes; the student links them
 * ("Osteoclasts" → "decreases" → "Bone mass"), and each link is checked against the book: green with the book's
 * words and page, red if the book says otherwise, grey if it doesn't say. Green links become revision cards.
 * The map is drawn by the app; links are made with the three-pick form (no dragging yet).
 * Proposal: C:\dev\proposals\2026-12-19-study-tree-r5-subject-map.md.
 */

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const sentence = (l: MapLinkOut, ideas: MapIdeaOut[]) => {
  const name = (id: string) => ideas.find((i) => i.id === id)?.name ?? "?";
  return `${name(l.fromId)} ${l.type} ${name(l.toId)}`;
};

/** The setting, on the My books page beside Check my answer. */
export function MapPanel(props: { onChange?: (on: boolean) => void }) {
  const [on, setOn] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.subjectMap().then((s) => setOn(s.on), (e: unknown) => setError(errorText(e)));
  }, []);
  if (on === null && !error) return null;
  return (
    <section className="lib-smart" aria-label="Connect the ideas">
      <div className="lib-smart-head">
        <h2>Connect the ideas</h2>
        <label className="lib-check">
          <input
            type="checkbox"
            checked={on ?? false}
            onChange={async (e) => {
              setError(null);
              try {
                const s = await api.setSubjectMap(e.target.checked);
                setOn(s.on);
                props.onChange?.(s.on);
              } catch (err) {
                setError(errorText(err));
              }
            }}
          />
          On
        </label>
      </div>
      <p className="t-sub">
        On a topic with pages, see its main ideas and link them yourself: each link is checked against your book, and the
        right ones become revision cards. Finding a topic&apos;s ideas is about 5 cents (Claude Sonnet, once); each link
        checked is under half a cent (Claude Haiku). The topic&apos;s pages go to Claude.
      </p>
      {error && <p className="lib-error" role="alert">{error}</p>}
    </section>
  );
}

/** Ideas around an oval, the links as arrows coloured by their check. */
function MapDrawing(props: { map: TopicMapOut; picked: string[]; onPick: (id: string) => void }) {
  const { ideas, links } = props.map;
  const W = 720;
  const H = 440;
  const at = new Map(
    ideas.map((idea, k) => {
      const a = (2 * Math.PI * k) / ideas.length - Math.PI / 2;
      return [idea.id, { x: W / 2 + (W / 2 - 110) * Math.cos(a), y: H / 2 + (H / 2 - 40) * Math.sin(a) }];
    }),
  );
  const boxW = (name: string) => Math.min(170, 20 + name.length * 7.2);
  /** Where the line from a box's centre towards (tx, ty) leaves the box. */
  const edge = (id: string, tx: number, ty: number) => {
    const c = at.get(id)!;
    const w = boxW(ideas.find((i) => i.id === id)!.name) / 2 + 4;
    const h = 18;
    const dx = tx - c.x;
    const dy = ty - c.y;
    const s = Math.min(Math.abs(dx) > 0 ? w / Math.abs(dx) : Infinity, Math.abs(dy) > 0 ? h / Math.abs(dy) : Infinity);
    return { x: c.x + dx * s, y: c.y + dy * s };
  };
  return (
    <svg className="map-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Map of ${ideas.length} ideas and ${links.length} links; the list below has every link`}>
      <defs>
        {(["ok", "bad", "none", "book"] as const).map((k) => (
          <marker key={k} id={`map-arrow-${k}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" className={`map-head ${k}`} />
          </marker>
        ))}
      </defs>
      {links.map((l) => {
        const a = at.get(l.fromId);
        const b = at.get(l.toId);
        if (!a || !b) return null;
        const p = edge(l.fromId, b.x, b.y);
        const q = edge(l.toId, a.x, a.y);
        const k = l.by === "book" ? "book" : VERDICT[l.verdict].cls;
        return (
          <g key={l.id} className={`map-link ${k}`}>
            <line x1={p.x} y1={p.y} x2={q.x} y2={q.y} markerEnd={`url(#map-arrow-${k})`} />
            <text x={(p.x + q.x) / 2} y={(p.y + q.y) / 2 - 4} textAnchor="middle">{l.type}</text>
          </g>
        );
      })}
      {ideas.map((idea) => {
        const c = at.get(idea.id)!;
        const w = boxW(idea.name);
        const picked = props.picked.indexOf(idea.id);
        return (
          <g key={idea.id} className={picked >= 0 ? "map-idea picked" : "map-idea"} onClick={() => props.onPick(idea.id)}>
            <title>{idea.meaning}</title>
            <rect x={c.x - w / 2} y={c.y - 16} width={w} height={32} rx={8} />
            <text x={c.x} y={c.y + 5} textAnchor="middle">{idea.name.length > 22 ? `${idea.name.slice(0, 21)}…` : idea.name}</text>
          </g>
        );
      })}
    </svg>
  );
}

/** The topic's map, in a dialog opened from its row in the syllabus. */
export function MapDialog(props: { topicId: string; title: string; onClose: () => void }) {
  const [map, setMap] = useState<TopicMapOut | null | undefined>(undefined);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [from, setFrom] = useState("");
  const [type, setType] = useState<MapLinkType>("causes");
  const [to, setTo] = useState("");
  const [cardsShown, setCardsShown] = useState<Set<string>>(new Set());

  useEffect(() => {
    api.topicMap(props.topicId).then((r) => setMap(r.map), (e: unknown) => setError(errorText(e)));
  }, [props.topicId]);

  const run = async (what: string, call: () => Promise<{ map: TopicMapOut | null }>) => {
    setBusy(what);
    setError(null);
    try {
      setMap((await call()).map);
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const pick = (id: string) => {
    if (!from || (from && to)) {
      setFrom(id);
      setTo("");
    } else if (id !== from) setTo(id);
  };

  const cards = map?.links.filter((l) => l.card) ?? [];
  return (
    <Dialog label={`Connect the ideas: ${props.title}`} onClose={props.onClose} wide>
      <div className="map-dialog">
        <div className="map-head-row">
          <h2>Connect the ideas: {props.title}</h2>
          <button type="button" className="map-close" onClick={props.onClose}>Close</button>
        </div>
        {map === undefined && !error && <p className="t-sub">Opening the map…</p>}
        {map === null && (
          <div className="map-start">
            <p>
              Claude reads this topic&apos;s pages once and picks its main ideas. You then link them yourself, and each link is
              checked against your book.
            </p>
            <button type="button" className="map-primary" disabled={busy !== null} onClick={() => run("make", () => api.makeTopicMap(props.topicId))}>
              {busy === "make" ? "Reading the pages…" : "Find the main ideas"}
            </button>
            <p className="t-sub">Claude Sonnet, about 5 cents, once for this topic.</p>
          </div>
        )}
        {map && (
          <>
            <MapDrawing map={map} picked={[from, to].filter(Boolean)} onPick={pick} />
            <form
              className="map-form"
              aria-label="Link two ideas"
              onSubmit={async (e) => {
                e.preventDefault();
                if (!from || !to) return setError("Choose two ideas.");
                if (await run("link", () => api.addMapLink(props.topicId, { fromId: from, type, toId: to }))) {
                  setFrom("");
                  setTo("");
                }
              }}
            >
              <select aria-label="First idea" value={from} onChange={(e) => setFrom(e.target.value)}>
                <option value="">First idea…</option>
                {map.ideas.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
              </select>
              <select aria-label="How they are linked" value={type} onChange={(e) => setType(e.target.value as MapLinkType)}>
                {LINK_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
              <select aria-label="Second idea" value={to} onChange={(e) => setTo(e.target.value)}>
                <option value="">Second idea…</option>
                {map.ideas.filter((i) => i.id !== from).map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
              </select>
              <button type="submit" className="map-primary" disabled={busy !== null || !from || !to}>
                {busy === "link" ? "Checking…" : "Link and check"}
              </button>
            </form>
            <p className="t-sub map-hint">Tip: click an idea on the map, then another, to fill in the two ideas. Hover an idea for its meaning.</p>
            {error && <p className="lib-error" role="alert">{error}</p>}

            <h3 className="map-h">Links ({map.links.length})</h3>
            {map.links.length === 0 && <p className="t-sub">No links yet. Link two ideas the way your book connects them.</p>}
            <ol className="ma-claims">
              {map.links.map((l) => {
                const v = VERDICT[l.verdict];
                return (
                  <li key={l.id} className={`ma-claim ${l.by === "book" ? "book" : v.cls}`}>
                    <details>
                      <summary>
                        <span className="ma-dot" aria-hidden="true" />
                        <span className="ma-words">{sentence(l, map.ideas)}</span>
                        <span className="ma-verdict" title={v.tip}>{l.by === "book" ? "From the book" : v.name}</span>
                      </summary>
                      <div className="ma-why">
                        {l.by === "you" && <p>{l.reason}</p>}
                        {l.bookWords && <blockquote>{l.bookWords}</blockquote>}
                        {l.page && <a className="syl-page" href={bookPageUrl(l.page.materialId, l.page.pdfPage)} target="_blank" rel="noopener">{l.page.label}</a>}
                        {l.by === "you" && (
                          <button type="button" className="map-remove" disabled={busy !== null} onClick={() => run("remove", () => api.deleteMapLink(l.id))}>
                            Remove this link
                          </button>
                        )}
                      </div>
                    </details>
                  </li>
                );
              })}
            </ol>
            <div className="map-actions">
              <button type="button" disabled={busy !== null || map.hidden === 0} onClick={() => run("reveal", () => api.revealMapLink(props.topicId))}>
                {map.hidden === 0 ? "No links left that you missed" : `Show a link I missed (${map.hidden} left)`}
              </button>
            </div>

            <h3 className="map-h">Revision cards ({cards.length})</h3>
            {cards.length === 0 ? (
              <p className="t-sub">Each green link becomes a card here.</p>
            ) : (
              <ul className="map-cards">
                {cards.map((l) => (
                  <li key={l.id}>
                    <button
                      type="button"
                      className="map-card"
                      aria-expanded={cardsShown.has(l.id)}
                      onClick={() => setCardsShown((s) => new Set(s.has(l.id) ? [...s].filter((x) => x !== l.id) : [...s, l.id]))}
                    >
                      <span className="map-card-q">{l.card!.question}</span>
                      {cardsShown.has(l.id) ? (
                        <span className="map-card-a">
                          {l.card!.answer}
                          {l.bookWords && <q>{l.bookWords}</q>}
                        </span>
                      ) : (
                        <span className="t-sub">Click to see the answer</span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {error && map === null && <p className="lib-error" role="alert">{error}</p>}
        {error && map === undefined && <p className="lib-error" role="alert">{error}</p>}
      </div>
    </Dialog>
  );
}
