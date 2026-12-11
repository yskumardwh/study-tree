/**
 * The text a highlight's positions count in: an answer's visible words, without the app's own controls inside it
 * (the code block's language and Copy button, drawn diagrams). Those carry `data-no-anchor`.
 * Keeping them out means adding a control never shifts where an existing branch points (UX review items 6 and 13).
 */
export function textNodes(root: HTMLElement): Text[] {
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) =>
      n.parentElement?.closest("[data-no-anchor]") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text);
  return nodes;
}

export function readableText(root: HTMLElement): string {
  return textNodes(root).map((n) => n.data).join("");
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
export function rangeAt(root: HTMLElement, from: number, to: number): Range | null {
  const range = document.createRange();
  let seen = 0;
  let startSet = false;
  for (const n of textNodes(root)) {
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
