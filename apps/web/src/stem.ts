/**
 * Side chat polish (12 Dec): when a side chat opens, its quote lights up for a moment in the level's colour.
 * (The "growing stem" line from the nested side chats build was removed: it aimed at a quote scrolled out of view.)
 */
export function flashQuote(el: Element) {
  el.classList.remove("quote-flash");
  void (el as HTMLElement).offsetWidth;
  el.classList.add("quote-flash");
}
