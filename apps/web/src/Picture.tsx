import type React from "react";
import icons from "./icons.json";

/**
 * Picture block (12 Dec): Claude gives a shape, a title and 2 to 8 parts (icon | name | one line);
 * the app draws them as a colourful card. Claude never writes colours or layout, so every card looks designed.
 *
 *   layout: steps | cycle | layers | hub | compare
 *   title: The testing pyramid
 *   test | Unit tests | Many, fast and cheap
 *   side: Manual testing        (compare only: starts a side)
 *
 * The names and lines are normal answer text, so highlights and branches work on them; the icons carry no text.
 * Anything that can't be read shows as plain text.
 */
export const LAYOUTS = ["steps", "cycle", "layers", "hub", "compare"] as const;
export type Layout = (typeof LAYOUTS)[number];

const ICONS = icons.icons as Record<string, { body: string }>;
export const ICON_NAMES = Object.keys(ICONS);

export interface Part {
  icon: string | null;
  name: string;
  line: string;
}
export interface Picture {
  layout: Layout;
  title: string;
  parts: Part[];
  /** compare only: the two sides, each with its own parts. */
  sides: { name: string; parts: Part[] }[];
}

const isLayout = (v: string): v is Layout => (LAYOUTS as readonly string[]).includes(v);

function readPart(line: string): Part | null {
  const bits = line.split("|").map((b) => b.trim());
  if (bits.length < 2 || bits.length > 3) return null;
  const known = (name: string) => ICON_NAMES.includes(name.toLowerCase());
  if (bits.length === 3) return { icon: known(bits[0]!) ? bits[0]!.toLowerCase() : null, name: bits[1]!, line: bits[2]! };
  if (known(bits[0]!)) return { icon: bits[0]!.toLowerCase(), name: bits[1]!, line: "" };
  return { icon: null, name: bits[0]!, line: bits[1]! };
}

/** The picture, or null when it can't be drawn (then it shows as text). */
export function parsePicture(source: string): Picture | null {
  let layout: Layout = "steps";
  let title = "";
  const parts: Part[] = [];
  const sides: Picture["sides"] = [];
  for (const raw of source.split("\n")) {
    const line = raw.trim().replace(/^[-*]\s+/, "");
    if (!line) continue;
    const key = /^(layout|title|side)\s*:\s*(.+)$/i.exec(line);
    if (key) {
      const [, k, v] = key;
      if (k!.toLowerCase() === "layout") {
        const want = v!.trim().toLowerCase();
        if (!isLayout(want)) return null;
        layout = want;
      } else if (k!.toLowerCase() === "title") title = v!.trim();
      else sides.push({ name: v!.trim(), parts: [] });
      continue;
    }
    const part = readPart(line);
    if (!part || !part.name) return null;
    if (sides.length) sides[sides.length - 1]!.parts.push(part);
    else parts.push(part);
  }
  if (layout === "compare") {
    if (sides.length !== 2 || sides.some((s) => s.parts.length < 1 || s.parts.length > 5)) return null;
    return { layout, title, parts: [], sides };
  }
  const min = layout === "hub" ? 3 : 2;
  if (parts.length < min || parts.length > 8 || sides.length) return null;
  return { layout, title, parts, sides: [] };
}

function Icon({ name }: { name: string | null }) {
  const icon = name ? ICONS[name] : undefined;
  if (!icon) return null;
  return (
    <span className="pic-icon" aria-hidden="true" data-no-anchor="">
      <svg viewBox="0 0 24 24" width="22" height="22" dangerouslySetInnerHTML={{ __html: icon.body }} />
    </span>
  );
}

function Card({ part, hue, as: Tag = "li", className = "", style }: { part: Part; hue: number; as?: "li" | "div"; className?: string; style?: React.CSSProperties }) {
  return (
    <Tag className={`pic-part h${hue % 5} ${className}`.trim()} style={style}>
      <Icon name={part.icon} />
      <span className="pic-text">
        <strong className="pic-name">{part.name}</strong>
        {part.line && <span className="pic-line">{part.line}</span>}
      </span>
    </Tag>
  );
}

export function PictureBlock({ source }: { source: string }) {
  const pic = parsePicture(source);
  if (!pic) return null;
  const { layout, title, parts } = pic;
  return (
    <figure className={`pic pic--${layout}`} aria-label={title || "Picture"}>
      {title && <p className="pic-title">{title}</p>}
      {layout === "steps" && (
        <ol className="pic-row">
          {parts.map((p, i) => <Card key={i} part={p} hue={i} />)}
        </ol>
      )}
      {layout === "cycle" && (
        <ol className="pic-ring" style={{ ["--n" as string]: parts.length }}>
          {parts.map((p, i) => (
            <li key={i} className="pic-slot" style={{ ["--i" as string]: i }}>
              <Card part={p} hue={i} as="div" />
            </li>
          ))}
          <li className="pic-hub-mark" aria-hidden="true" data-no-anchor="">
            <svg viewBox="0 0 24 24" width="34" height="34" dangerouslySetInnerHTML={{ __html: ICONS.refresh?.body ?? "" }} />
          </li>
        </ol>
      )}
      {layout === "layers" && (
        <ol className="pic-layers">
          {parts.map((p, i) => (
            <Card key={i} part={p} hue={i} className="pic-layer" style={{ ["--w" as string]: `${parts.length > 1 ? 64 + (36 * i) / (parts.length - 1) : 100}%` }} />
          ))}
        </ol>
      )}
      {layout === "hub" && (
        <div className="pic-hub">
          <Card part={parts[0]!} hue={0} as="div" className="pic-centre" />
          <ul className="pic-spokes" style={{ ["--cols" as string]: parts.length - 1 <= 4 ? parts.length - 1 : Math.ceil((parts.length - 1) / 2) }}>
            {parts.slice(1).map((p, i) => <Card key={i} part={p} hue={i + 1} />)}
          </ul>
        </div>
      )}
      {layout === "compare" && (
        <div className="pic-compare">
          {pic.sides.map((side, s) => (
            <section key={s} className={`pic-side h${s === 0 ? 0 : 1}`}>
              <p className="pic-side-name">{side.name}</p>
              <ul>
                {side.parts.map((p, i) => <Card key={i} part={p} hue={s === 0 ? 0 : 1} />)}
              </ul>
            </section>
          ))}
          <span className="pic-vs" aria-hidden="true" data-no-anchor="">vs</span>
        </div>
      )}
    </figure>
  );
}
