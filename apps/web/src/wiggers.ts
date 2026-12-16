/**
 * Wiggers diagram (16 Dec): Claude writes a short ```wiggers block; the app draws the standard diagram of one heartbeat
 * from built-in typical values, so the curves are right every time and cost no tokens. Drawn by the chart engine.
 * One beat of 800 ms (about 75 beats a minute), left side of the heart, a resting adult. Values are typical textbook
 * shapes, not measurements: pressures in mmHg, volume in mL.
 * Block text (optional):  highlight: ejection
 */

export const WIGGERS_PHASES = [
  { key: "atrial systole", short: "Atrial systole", start: 0, end: 110 },
  { key: "late diastole", short: "Late diastole", start: 110, end: 200 },
  { key: "isovolumic contraction", short: "IVC", start: 200, end: 250 },
  { key: "ejection", short: "Ejection", start: 250, end: 520 },
  { key: "isovolumic relaxation", short: "IVR", start: 520, end: 600 },
  { key: "filling", short: "Rapid filling", start: 600, end: 800 },
] as const;

type Pt = [number, number];
const LV: Pt[] = [[0, 4], [60, 6], [100, 9], [150, 6], [190, 7], [205, 12], [230, 50], [250, 80], [300, 112], [350, 121], [420, 117], [480, 104], [520, 95], [545, 60], [570, 25], [595, 8], [610, 3], [660, 2], [740, 3], [800, 4]];
const AORTA: Pt[] = [[0, 88], [120, 84], [200, 81], [250, 80], [300, 110], [350, 120], [420, 117], [480, 106], [520, 97], [532, 92], [548, 99], [600, 96], [700, 91], [800, 88]];
const ATRIUM: Pt[] = [[0, 4], [40, 7], [75, 9], [120, 5], [170, 4], [215, 7], [260, 2], [350, 4], [450, 7], [560, 9], [600, 10], [625, 6], [660, 3], [740, 3], [800, 4]];
const VOLUME: Pt[] = [[0, 112], [60, 118], [130, 130], [200, 130], [250, 130], [320, 92], [420, 66], [520, 58], [600, 58], [640, 82], [690, 100], [740, 108], [800, 112]];

/** ECG and heart sounds come from formulas, sampled every few ms. */
function ecg(): Pt[] {
  const g = (t: number, at: number, w: number, h: number) => h * Math.exp(-((t - at) ** 2) / (2 * w * w));
  const out: Pt[] = [];
  for (let t = 0; t <= 800; t += 4) {
    const v = g(t, 40, 14, 0.15) + g(t, 172, 4, -0.12) + g(t, 182, 5, 1.05) + g(t, 194, 5, -0.28) + g(t, 470, 30, 0.3);
    out.push([t, Math.round(v * 1000) / 1000]);
  }
  return out;
}
function sounds(): Pt[] {
  const burst = (t: number, from: number, to: number, amp: number, hz: number) =>
    t < from || t > to ? 0 : amp * Math.sin(((t - from) / 1000) * 2 * Math.PI * hz) * Math.sin(((t - from) / (to - from)) * Math.PI);
  const out: Pt[] = [];
  for (let t = 0; t <= 800; t += 2) out.push([t, Math.round((burst(t, 200, 250, 1, 90) + burst(t, 520, 552, 0.85, 110)) * 1000) / 1000]);
  return out;
}

const rows = (pts: Pt[]) => pts.map(([t, v]) => ({ t, v }));

/** The block's text: which phase to highlight (if any). Unknown words are ignored. */
export function readWiggers(source: string): { highlight: string | null } {
  const m = /highlight\s*:\s*(.+)/i.exec(source);
  const want = (m?.[1] ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  const aliases: Record<string, string> = { ivc: "isovolumic contraction", ivr: "isovolumic relaxation", "rapid filling": "filling", "ventricular ejection": "ejection" };
  const name = aliases[want] ?? want;
  const phase = name ? WIGGERS_PHASES.find((p) => p.key === name || p.key.startsWith(name) || name.startsWith(p.key)) : undefined;
  return { highlight: phase?.key ?? null };
}

/** What the diagram shows, in words: for "Show as text" and screen readers. */
export function wiggersText(source: string): string {
  const { highlight } = readWiggers(source);
  return [
    "Wiggers diagram: one heartbeat of the left heart at rest, about 800 ms. Typical values.",
    highlight ? `Highlighted phase: ${highlight}.` : "",
    "Phases: atrial systole 0–110 ms; late diastole 110–200; isovolumic contraction 200–250; ejection 250–520; isovolumic relaxation 520–600; rapid filling 600–800.",
    "Mitral valve closes at about 205 ms (first heart sound). Aortic valve opens at 250 ms, when ventricular pressure passes aortic pressure (about 80 mmHg).",
    "Ventricular and aortic pressures peak at about 120 mmHg. The aortic valve closes at about 520 ms (second heart sound); the dicrotic notch follows.",
    "The mitral valve opens at about 600 ms, when ventricular pressure falls below atrial pressure (about 10 mmHg).",
    "Ventricular volume: about 130 mL at the end of diastole, about 58 mL at the end of systole, so a stroke volume of about 72 mL.",
    "ECG: P wave before atrial systole, QRS just before the mitral valve closes, T wave during late ejection.",
  ].filter(Boolean).join("\n");
}

type Colours = { teal: string; warn: string; muted: string; ink: string; line: string };

/** The Vega-Lite spec: phases, pressures, volume, ECG and heart sounds on one time line. */
export function wiggersSpec(source: string, width: number, c: Colours): Record<string, unknown> {
  const { highlight } = readWiggers(source);
  const time = { field: "t", type: "quantitative", scale: { domain: [0, 800], nice: false, zero: true }, axis: null };
  const phases = WIGGERS_PHASES.map((p) => ({ ...p, t: p.start, t2: p.end, mid: (p.start + p.end) / 2, on: p.key === highlight }));
  const shade = {
    data: { values: phases },
    mark: { type: "rect" },
    encoding: {
      x: time, x2: { field: "t2" },
      color: { value: c.teal },
      fillOpacity: { condition: { test: "datum.on", value: 0.18 }, value: 0 },
    },
  };
  const text = (values: object[], color: string, extra: object = {}) => ({
    data: { values }, mark: { type: "text", fontSize: 11, color, ...extra },
    encoding: { x: time, y: { field: "v", type: "quantitative" }, text: { field: "text" } },
  });
  const curve = (pts: Pt[], color: string, w = 2.2) => ({
    data: { values: rows(pts) }, mark: { type: "line", interpolate: "monotone", color, strokeWidth: w, clip: true },
    encoding: { x: time, y: { field: "v", type: "quantitative" } },
  });
  const valves = [[205, "Mitral closes"], [250, "Aortic opens"], [522, "Aortic closes"], [602, "Mitral opens"]] as const;
  const y = (title: string, domain: [number, number], values: number[]) => ({ field: "v", type: "quantitative", scale: { domain }, axis: { title, values, titlePadding: 8 } });

  return {
    title: { text: "The cardiac cycle (Wiggers diagram)", subtitle: "Left heart, one beat at rest (about 75 a minute). Typical values.", anchor: "start", offset: 10 },
    spacing: 4,
    config: { view: { stroke: null } },
    vconcat: [
      { width, height: 26, layer: [
        { data: { values: phases }, mark: { type: "rect", stroke: c.line, strokeWidth: 1 }, encoding: {
          x: time, x2: { field: "t2" },
          color: { condition: { test: "datum.on", value: c.teal }, value: "transparent" }, fillOpacity: { value: 0.25 } } },
        { data: { values: phases }, mark: { type: "text", fontSize: 10.5, color: c.ink }, encoding: {
          x: { ...time, field: "mid" }, text: { field: "short" } } },
      ] },
      { width, height: 240, layer: [
        shade,
        { data: { values: valves.map(([t]) => ({ t })) }, mark: { type: "rule", strokeDash: [3, 3], color: c.muted }, encoding: { x: time } },
        text(valves.map(([t, label]) => ({ t, v: 149, text: label })), c.muted, { angle: 270, align: "right", baseline: "bottom", dy: -3, fontSize: 10 }),
        { ...curve(AORTA, c.ink), encoding: { x: time, y: y("Pressure (mmHg)", [0, 150], [0, 20, 40, 60, 80, 100, 120]) } },
        curve(LV, c.teal, 2.8),
        curve(ATRIUM, c.warn),
        text([{ t: 700, v: 99, text: "Aorta" }], c.ink),
        text([{ t: 372, v: 72, text: "Left ventricle" }], c.teal, { fontWeight: 600 }),
        text([{ t: 700, v: 13, text: "Left atrium" }], c.warn),
        text([{ t: 556, v: 84, text: "Dicrotic notch" }], c.ink, { align: "left", fontSize: 10 }),
      ] },
      { width, height: 78, layer: [
        shade,
        { ...curve(VOLUME, "#5b6fb5"), encoding: { x: time, y: y("Volume (mL)", [40, 145], [60, 100, 140]) } },
        text([{ t: 225, v: 140, text: "EDV ≈ 130" }], "#5b6fb5", { fontSize: 10 }),
        text([{ t: 560, v: 48, text: "ESV ≈ 58" }], "#5b6fb5", { fontSize: 10 }),
      ] },
      { width, height: 54, layer: [
        shade,
        { ...curve(ecg(), c.ink, 1.6), mark: { type: "line", color: c.ink, strokeWidth: 1.6 }, encoding: { x: time, y: y("ECG", [-0.4, 1.25], []) } },
        text([{ t: 40, v: 0.42, text: "P" }, { t: 196, v: 1.05, text: "QRS" }, { t: 470, v: 0.6, text: "T" }], c.ink, { fontSize: 10, align: "left" }),
      ] },
      { width, height: 46, layer: [
        shade,
        { data: { values: rows(sounds()) }, mark: { type: "line", color: c.muted, strokeWidth: 1.1 }, encoding: {
          x: { ...time, axis: { title: "Time (ms)", values: [0, 100, 200, 300, 400, 500, 600, 700, 800] } },
          y: y("Sounds", [-1.2, 1.9], []) } },
        text([{ t: 225, v: 1.6, text: "S1 (lub)" }, { t: 536, v: 1.6, text: "S2 (dub)" }], c.ink, { fontSize: 10 }),
      ] },
    ],
  };
}
