import { bookPageUrl } from "./api.ts";

/**
 * Numbered sources (20 Dec 2026): Claude cites book pages as "[Heart p. 806]" after a sentence. Those labels get in
 * the way of reading, so each is shown as a small raised number (the same page keeps the same number, in order of
 * first use), and the pages are listed, numbered, after the answer. Claude still writes the labels: the answer check
 * finds a sentence's page by them. Proposal: C:\dev\proposals\2026-12-20-study-tree-numbered-sources.md.
 *
 * The label stays in the page, hidden (aria-hidden, sr-only), so a highlight's positions count the same text as
 * before: highlights saved before this change stay on the same words. The number carries data-no-anchor, like the
 * app's other controls, so it never counts.
 */

/** A page label in brackets: a book name, then "p. 12" or "PDF p. 12". One label per pair of brackets. */
const LABEL = /\[([^[\]\n]{1,90}? (?:PDF )?p\. \d+)\]/g;

export interface PageLink {
  label: string;
  materialId: string;
  pdfPage: number;
}

/** The labels an answer cites, in order of first use: label → its number (1, 2, …). */
export function citeOrder(text: string): Map<string, number> {
  const order = new Map<string, number>();
  for (const m of text.matchAll(LABEL)) if (!order.has(m[1]!)) order.set(m[1]!, order.size + 1);
  return order;
}

/** While an answer is arriving: a label not yet closed ("… renin [anatomy-and-phys") is held back until it is. */
export function trimPartialLabel(text: string): string {
  return text.replace(/\s?\[[^[\]\n]{0,90}$/, "");
}

interface HText { type: "text"; value: string }
interface HElement { type: "element"; tagName: string; properties: Record<string, unknown>; children: HNode[] }
type HNode = HText | HElement | { type: string; children?: HNode[] };

const SKIP = new Set(["pre", "code", "a", "sup"]);
const PUNCT = /^[.,;:!?]/;

const text = (value: string): HText => ({ type: "text", value });

/** The raised number(s) for one place: links to the pages when they are known. */
function marker(labels: string[], order: Map<string, number>, pages: Map<string, PageLink>): HElement {
  const seen = new Set<number>();
  const parts: HNode[] = [];
  for (const label of labels) {
    const n = order.get(label)!;
    if (seen.has(n)) continue;
    seen.add(n);
    if (parts.length) parts.push(text(","));
    const page = pages.get(label);
    parts.push(page
      ? { type: "element", tagName: "a", properties: { href: bookPageUrl(page.materialId, page.pdfPage), target: "_blank", rel: "noopener", title: label, ariaLabel: `Source ${n}: ${label}` }, children: [text(String(n))] }
      : { type: "element", tagName: "span", properties: { title: `${label} (not among the pages given)`, ariaLabel: `Source ${n}: ${label}` }, children: [text(String(n))] });
  }
  return { type: "element", tagName: "sup", properties: { className: ["cite"], dataNoAnchor: "" }, children: parts };
}

/** One text node's labels turned into hidden labels plus numbers; null if it has none. */
function split(value: string, order: Map<string, number>, pages: Map<string, PageLink>): HNode[] | null {
  const found = [...value.matchAll(LABEL)].filter((m) => order.has(m[1]!));
  if (found.length === 0) return null;
  const out: HNode[] = [];
  let at = 0;
  let k = 0;
  while (k < found.length) {
    // A run: labels with only spaces between them ("[A p. 1] [A p. 2]") share one place.
    const first = found[k]!;
    const lead = value.slice(at, first.index).match(/\s*$/)![0];
    if (first.index! - lead.length > at) out.push(text(value.slice(at, first.index! - lead.length)));
    let start = first.index! - lead.length;
    const labels: string[] = [];
    while (k < found.length) {
      const m = found[k]!;
      if (labels.length && !/^\s*$/.test(value.slice(start, m.index))) break;
      // The hidden text keeps the space before the label, so highlights count exactly what they counted before.
      out.push({ type: "element", tagName: "span", properties: { className: ["cite-label"], ariaHidden: "true" }, children: [text(value.slice(start, m.index! + m[0].length))] });
      labels.push(m[1]!);
      start = m.index! + m[0].length;
      k++;
    }
    at = start;
    // The number goes after a full stop or comma that follows the label.
    const punct = value.slice(at).match(PUNCT);
    if (punct) {
      out.push(text(punct[0]));
      at += 1;
    }
    out.push(marker(labels, order, pages));
  }
  if (at < value.length) out.push(text(value.slice(at)));
  return out;
}

function walk(node: HNode, order: Map<string, number>, pages: Map<string, PageLink>) {
  if (!("children" in node) || !node.children) return;
  if (node.type === "element") {
    const el = node as HElement;
    if (SKIP.has(el.tagName)) return;
    const cls = el.properties?.className;
    if (Array.isArray(cls) && cls.some((c) => String(c).startsWith("katex"))) return;
  }
  const next: HNode[] = [];
  for (const child of node.children) {
    if (child.type === "text") {
      const parts = split((child as HText).value, order, pages);
      if (parts) {
        next.push(...parts);
        continue;
      }
    } else walk(child, order, pages);
    next.push(child);
  }
  node.children = next;
}

/** The rehype step: labels in the answer's text become numbers. Code, links and maths are left as they are. */
export function rehypeCites(options: { order: Map<string, number>; pages: Map<string, PageLink> }) {
  return (tree: HNode) => {
    if (options.order.size) walk(tree, options.order, options.pages);
  };
}

/** label → page, for the pages the answer was given. */
export function pageMap(pages: PageLink[] | undefined): Map<string, PageLink> {
  return new Map((pages ?? []).map((p) => [p.label, p]));
}
