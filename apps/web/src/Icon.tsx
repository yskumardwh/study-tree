/**
 * Design review 3.4 (11 Dec): one set of line icons for controls, all the same stroke.
 * Emoji are only for things you name (a chat's emoji, a persona's emoji).
 */
const PATHS = {
  pencil: "M3.5 12.5 4.3 9.6 10.6 3.3a1.4 1.4 0 0 1 2 0l.1.1a1.4 1.4 0 0 1 0 2L6.4 11.7z",
  menu: "M2.5 4.5h11M2.5 8h11M2.5 11.5h11",
  close: "M4 4l8 8M12 4l-8 8",
  more: "M3.6 8h.01M8 8h.01M12.4 8h.01",
  chevron: "M6 3.5 10.5 8 6 12.5",
  back: "M10 3.5 5.5 8l4.5 4.5",
  down: "M3.5 6 8 10.5 12.5 6",
  plus: "M8 3v10M3 8h10",
  minus: "M3 8h10",
  person: "M8 7.6a2.6 2.6 0 1 0 0-5.2 2.6 2.6 0 0 0 0 5.2zM2.8 13.6c.7-2.6 2.6-3.9 5.2-3.9s4.5 1.3 5.2 3.9",
  bulb: "M6.2 12h3.6M6.6 14h2.8M8 2a4 4 0 0 0-2.4 7.2c.5.4.8 1 .8 1.6v.2h3.2v-.2c0-.6.3-1.2.8-1.6A4 4 0 0 0 8 2z",
} as const;

/** Small parts (12 Dec): Lucide icons (ISC), drawn on Lucide's 24-unit grid. */
const LUCIDE = {
  unfold: "M12 22v-6m0-8V2M4 12H2m8 0H8m8 0h-2m8 0h-2m-5 7l-3 3l-3-3m6-14l-3-3l-3 3",
  fold: "M12 22v-6m0-8V2M4 12H2m8 0H8m8 0h-2m8 0h-2m-5 7l-3-3l-3 3m6-14l-3 3l-3-3",
  totop: "M5 3h14m-1 10l-6-6l-6 6m6-6v14",
  coins: "M13.744 17.736a6 6 0 1 1-7.48-7.48M15 6h1v4m-8.866 8.768l.866-.5l2 3.464M22 8a6 6 0 1 1-12 0a6 6 0 0 1 12 0",
  globe: "M12 21a9 9 0 1 0 0-18a9 9 0 0 0 0 18M3.6 9h16.8M3.6 15h16.8M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18",
  pdf: "M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2zM14 2v5a1 1 0 0 0 1 1h5m-8 10v-6m-3 3l3 3l3-3",
} as const;

export type IconName = keyof typeof PATHS | keyof typeof LUCIDE;

export function Icon({ name, className }: { name: IconName; className?: string }) {
  const big = name in LUCIDE;
  return (
    <svg className={className ? `ic ${className}` : "ic"} viewBox={big ? "0 0 24 24" : "0 0 16 16"} aria-hidden="true" focusable="false">
      <path d={big ? LUCIDE[name as keyof typeof LUCIDE] : PATHS[name as keyof typeof PATHS]} />
    </svg>
  );
}
