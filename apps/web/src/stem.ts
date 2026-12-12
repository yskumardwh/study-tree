/**
 * Nested side chats (12 Dec), the growing stem: when a side chat opens from the main chat on a laptop,
 * a thin curved line grows from the highlighted words to the side chat's quote, then fades.
 * Deeper down the words you clicked are under the new page, so the new quote lights up instead (flashQuote).
 */
const SVG = "http://www.w3.org/2000/svg";

const calm = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export function growStem(from: DOMRect, to: Element, colour: string) {
  if (calm()) return flashQuote(to);
  const t = to.getBoundingClientRect();
  if (!from.width || !t.width) return;
  // From the right end of the words (or the left, when the side chat is on the left) to the quote's near edge.
  const right = t.left > from.right;
  const x0 = right ? from.right + 2 : from.left - 2;
  const y0 = from.top + from.height / 2;
  const x1 = right ? t.left + 6 : t.right - 6;
  const y1 = t.top + Math.min(t.height / 2, 22);
  const bend = Math.max(40, Math.abs(x1 - x0) / 2) * (right ? 1 : -1);
  document.querySelectorAll("svg.stem").forEach((s) => s.remove());
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", "stem");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG, "path");
  path.setAttribute("d", `M${x0} ${y0} C ${x0 + bend} ${y0}, ${x1 - bend} ${y1}, ${x1} ${y1}`);
  path.style.stroke = colour;
  svg.appendChild(path);
  document.body.appendChild(svg);
  const length = path.getTotalLength();
  path.style.strokeDasharray = `${length}`;
  path.style.strokeDashoffset = `${length}`;
  void path.getBoundingClientRect();
  path.classList.add("grow");
  window.setTimeout(() => svg.classList.add("fade"), 900);
  window.setTimeout(() => svg.remove(), 1500);
  flashQuote(to);
}

/** The new side chat's quote lights up for a moment. */
export function flashQuote(el: Element) {
  el.classList.remove("quote-flash");
  void (el as HTMLElement).offsetWidth;
  el.classList.add("quote-flash");
}
