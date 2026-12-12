/**
 * The text a highlight's positions count in: an answer's visible words, without the app's own controls inside it
 * (the code block's language and Copy button, drawn diagrams). Those carry `data-no-anchor`.
 * Keeping them out means adding a control never shifts where an existing branch points (UX review items 6 and 13).
 */
export function textNodes(root: HTMLElement, withMaths = true): Text[] {
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => {
      const skip = n.parentElement?.closest("[data-no-anchor]");
      if (!skip) return NodeFilter.FILTER_ACCEPT;
      // Fix 12 Dec: a formula counts as its written form (KaTeX keeps it in a hidden <annotation>), so a quote keeps its maths.
      if (withMaths && skip.matches(".katex, .katex-display") && n.parentElement?.closest('annotation[encoding="application/x-tex"]')) {
        return NodeFilter.FILTER_ACCEPT;
      }
      return NodeFilter.FILTER_REJECT;
    },
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text);
  return nodes;
}

/** `withMaths: false` is the count from before 12 Dec (formulas left out), for marks saved then. */
export function readableText(root: HTMLElement, withMaths = true): string {
  return textNodes(root, withMaths).map((n) => n.data).join("");
}

/** Character position of a DOM point (node + offset) within the readable text of `root`. */
export function offsetAt(root: HTMLElement, node: Node, offset: number): number {
  const point = document.createRange();
  point.setStart(node, offset);
  let acc = 0;
  for (const n of textNodes(root)) {
    if (n === node) return acc + offset;
    if (point.comparePoint(n, n.length) <= 0) acc += n.length; // the whole text node is before the point
    else break;
  }
  return acc;
}

/** The DOM range for readable-text positions [from, to) in `root`. */
export function rangeAt(root: HTMLElement, from: number, to: number, withMaths = true): Range | null {
  const range = document.createRange();
  let seen = 0;
  let startSet = false;
  for (const n of textNodes(root, withMaths)) {
    const len = n.length;
    if (!startSet && from < seen + len) {
      range.setStart(n, from - seen);
      startSet = true;
    }
    if (startSet && to <= seen + len) {
      range.setEnd(n, to - seen);
      return range;
    }
    seen += len;
  }
  return null;
}
