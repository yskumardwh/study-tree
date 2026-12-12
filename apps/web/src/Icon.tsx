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

export type IconName = keyof typeof PATHS;

export function Icon({ name, className }: { name: IconName; className?: string }) {
  return (
    <svg className={className ? `ic ${className}` : "ic"} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} />
    </svg>
  );
}
