import { useLayoutEffect, useRef, useState } from "react";

/**
 * Side-space 1 (11 Dec): a code block, table or diagram spreads into the empty left margin only when its content
 * does not fit the reading column. Once it has needed the room it keeps it, so it does not jump back and forth.
 */
export function useBleed<T extends HTMLElement>(needsRoom: (el: T) => boolean) {
  const ref = useRef<T | null>(null);
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || wide) return;
    const check = () => {
      if (needsRoom(el)) setWide(true);
    };
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    const mo = new MutationObserver(check);
    mo.observe(el, { childList: true, subtree: true, characterData: true });
    return () => {
      ro.disconnect();
      mo.disconnect();
    };
  }, [wide, needsRoom]);
  return [ref, wide] as const;
}

const overflows = (el: HTMLElement | null) => el !== null && el.scrollWidth > el.clientWidth + 1;
export const codeNeedsRoom = (el: HTMLElement) => overflows(el.querySelector("pre"));
export const tableNeedsRoom = (el: HTMLElement) => overflows(el);
/** A drawn diagram is scaled down to fit; it needs room when its own width is larger than the column. */
export const diagramNeedsRoom = (el: HTMLElement) => {
  const svg = el.querySelector<SVGSVGElement>(".diagram-svg svg");
  const w = svg?.viewBox?.baseVal?.width ?? 0;
  return w > el.clientWidth - 30;
};
