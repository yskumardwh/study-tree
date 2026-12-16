import { useEffect, useRef, useState } from "react";
import { wiggersSpec, wiggersText } from "./wiggers.ts";

/**
 * Charts (12 Dec): Claude writes a ```vega-lite block with its numbers inside; this draws it.
 * Vega is large, so it loads only the first time an answer has a chart.
 * Safe by design: the data must be inside the block (anything with a "url" is shown as text and never fetched),
 * the loader refuses every request, expressions run in Vega's interpreter (no eval), and the actions menu is off.
 */

/** True when the chart asks to load something from outside the block. */
export function asksForUrl(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(asksForUrl);
  if (value && typeof value === "object") {
    return Object.entries(value).some(([key, v]) => key === "url" || key === "href" || asksForUrl(v));
  }
  return false;
}

/** The chart's spec, or null when it can't or shouldn't be drawn. */
export function readSpec(source: string): Record<string, unknown> | null {
  try {
    const spec: unknown = JSON.parse(source);
    if (!spec || typeof spec !== "object" || Array.isArray(spec) || asksForUrl(spec)) return null;
    return keepOrder(spec as Record<string, unknown>);
  } catch {
    return null;
  }
}

/** Names along an axis keep the order Claude wrote them in, unless the chart says how to sort. */
function keepOrder(spec: Record<string, unknown>): Record<string, unknown> {
  const enc = spec.encoding as Record<string, Record<string, unknown> | undefined> | undefined;
  if (!enc || typeof enc !== "object") return spec;
  const next = { ...enc };
  for (const ch of ["x", "y"] as const) {
    const e = next[ch];
    if (e && typeof e === "object" && (e.type === "nominal" || e.type === "ordinal") && !("sort" in e)) next[ch] = { ...e, sort: null };
  }
  return { ...spec, encoding: next };
}

const refuse = () => Promise.reject(new Error("Charts can't load anything from outside the answer."));
const noLoading = { load: refuse, sanitize: refuse, http: refuse, file: refuse };

type State = { kind: "drawing" } | { kind: "drawn" } | { kind: "failed" };

/** kind "wiggers" (16 Dec): the app builds the Wiggers diagram from built-in values; the block only says what to highlight. */
export function Chart({ source, kind }: { source: string; kind?: "wiggers" }) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const [state, setState] = useState<State>({ kind: "drawing" });
  const [showText, setShowText] = useState(false);

  useEffect(() => {
    let live = true;
    let finalize: (() => void) | undefined;
    const spec = kind === "wiggers" ? {} : readSpec(source);
    if (!spec) {
      setState({ kind: "failed" });
      return;
    }
    setState({ kind: "drawing" });
    void Promise.all([import("vega-embed"), import("vega-interpreter")])
      .then(async ([{ default: embed }, { expressionInterpreter }]) => {
        const box = boxRef.current;
        if (!box || !live) return;
        const css = getComputedStyle(document.documentElement);
        const token = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
        const font = token("--font-ui", "system-ui, sans-serif");
        const ink = token("--ink", "#22272e");
        const muted = token("--muted", "#6b7079");
        const line = token("--line", "#e3e0d6");
        const full = kind === "wiggers"
          ? wiggersSpec(source, Math.max(300, Math.min(760, box.clientWidth || 640) - 90), { teal: token("--teal", "#1f6f5f"), warn: token("--warn-edge", "#d97706"), muted, ink, line })
          : { width: "container", ...spec };
        const result = await embed(box, full as never, {
          renderer: "svg",
          actions: false,
          defaultStyle: false,
          ast: true,
          expr: expressionInterpreter,
          loader: noLoading as never,
          tooltip: false,
          config: {
            background: "transparent",
            font,
            view: { stroke: null, continuousHeight: 220, discreteHeight: { step: 28 } },
            axisX: { labelAngle: 0, labelLimit: 120 },
            axisBand: { labelAngle: 0 },
            axis: { labelColor: muted, titleColor: ink, domainColor: line, gridColor: line, tickColor: line, labelFontSize: 12, titleFontSize: 13 },
            legend: { labelColor: ink, titleColor: ink, labelFontSize: 12, titleFontSize: 13 },
            title: { color: ink, fontSize: 15, font },
            range: { category: [token("--teal", "#1f6f5f"), token("--warn-edge", "#d97706"), "#5b6fb5", "#a35d8f", token("--hint", "#6f747c"), "#7a9a3a"] },
            mark: { color: token("--teal", "#1f6f5f") },
          },
        });
        finalize = result.finalize;
        if (live) setState({ kind: "drawn" });
        else result.finalize();
      })
      .catch(() => {
        if (live) setState({ kind: "failed" });
      });
    return () => {
      live = false;
      finalize?.();
    };
  }, [source, kind]);

  const text = kind === "wiggers" ? wiggersText(source) : source;
  return (
    <figure className="chart" data-no-anchor="">
      {state.kind === "drawing" && <p className="diagram-wait">Drawing the chart…</p>}
      {state.kind === "failed" && <p className="diagram-error">Couldn't draw this chart. Here is its text.</p>}
      <div className="chart-box" role="img" aria-label={kind === "wiggers" ? "Wiggers diagram of the cardiac cycle" : "Chart"} hidden={state.kind !== "drawn"}>
        <div ref={boxRef} />
      </div>
      {(state.kind === "failed" || showText) && <pre className="diagram-text">{text}</pre>}
      {state.kind === "drawn" && (
        <>
          <div className="diagram-tools">
            <button type="button" aria-pressed={showText} onClick={() => setShowText((v) => !v)}>
              {showText ? "Hide text" : "Show as text"}
            </button>
          </div>
          {!showText && <pre className="sr-only">{text}</pre>}
        </>
      )}
    </figure>
  );
}
