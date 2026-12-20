import { lazy, memo, Suspense, useMemo, useState, type ReactNode } from "react";
import { codeNeedsRoom, tableNeedsRoom, useBleed } from "./bleed.ts";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";
import { isBlockKind, TeachingBlock } from "./TeachingBlocks.tsx";
import { CHECK_HREF, placeMarks, type CheckMark } from "./checkMarks.ts";
import { citeOrder, pageMap, rehypeCites, trimPartialLabel, type PageLink } from "./citations.ts";
import { Cites } from "./TeachingBlocks.tsx";
import { SourceList } from "./SourceList.tsx";

/**
 * How an answer's markdown is shown (UX review 10 Dec):
 * tables (item 1, remark-gfm), code blocks with their language and a Copy button (item 6),
 * and ```mermaid blocks drawn as diagrams once the answer is complete (item 13).
 * The app's own controls carry data-no-anchor, so they never count in highlight positions.
 */
const Diagram = lazy(() => import("./Diagram.tsx").then((m) => ({ default: m.Diagram })));
const Chart = lazy(() => import("./Chart.tsx").then((m) => ({ default: m.Chart })));

/** 12 Dec: maths only between $$ and $$, so prices like $0.10 stay plain text. */
const remarkPlugins = [remarkGfm, [remarkMath, { singleDollarTextMath: false }]] as const;
const rehypePlugins = [rehypeKatex] as const;
let listIds = 0;
const isChart = (lang: string | null) => lang === "vega-lite" || lang === "vegalite";

interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: { className?: unknown };
  children?: HastNode[];
}

function textOf(node: HastNode | undefined): string {
  if (!node) return "";
  if (node.type === "text") return node.value ?? "";
  return (node.children ?? []).map(textOf).join("");
}

function CodeBlock(props: { lang: string | null; code: string; children: ReactNode }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(props.code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard blocked (e.g. not focused): nothing to do; the code can still be selected.
    }
  }
  const [ref, wide] = useBleed<HTMLDivElement>(codeNeedsRoom);
  return (
    <div className={wide ? "code-block bleed" : "code-block"} ref={ref}>
      <div className="code-bar" data-no-anchor="">
        <span>{props.lang ?? "code"}</span>
        <button type="button" onClick={() => void copy()}>{copied ? "Copied" : "Copy"}</button>
      </div>
      <pre>{props.children}</pre>
    </div>
  );
}

function TableWrap(props: { children: ReactNode }) {
  const [ref, wide] = useBleed<HTMLDivElement>(tableNeedsRoom);
  return (
    <div className={wide ? "table-wrap bleed" : "table-wrap"} ref={ref}>
      <table>{props.children}</table>
    </div>
  );
}

/**
 * Answer check (19 Dec): "Check this in your book" after a sentence its page doesn't support. Tapping it shows why.
 * It's the app's own control, so it never counts in highlight positions.
 */
function CheckMarkButton(props: { why: string }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="check-mark" data-no-anchor="">
      <button type="button" aria-expanded={open} title={props.why} onClick={() => setOpen((o) => !o)}>
        Check this in your book
      </button>
      {open && <span className="check-why" role="note">{props.why}</span>}
    </span>
  );
}

/**
 * The components are made once per drawDiagrams value: a new pre() on every render made React treat it as a new
 * component, so each re-render of the app drew every diagram again (and reset Copied).
 */
/**
 * Numbered sources (20 Dec): `pages` are the book pages the answer was given (for the numbers' links); `streaming` holds
 * back a label not yet finished; `listSources` puts the numbered list under the text (in chats, the From your books
 * box under the answer has it instead).
 */
export const AnswerText = memo(function AnswerText(props: {
  text: string;
  drawDiagrams: boolean;
  marks?: CheckMark[] | undefined;
  pages?: PageLink[] | undefined;
  streaming?: boolean;
  listSources?: boolean;
}) {
  const { drawDiagrams, marks } = props;
  const shown = props.streaming ? trimPartialLabel(props.text) : props.text;
  const placed = useMemo(() => (marks?.length ? placeMarks(shown, marks) : { text: shown, unplaced: [] }), [shown, marks]);
  const cites = useMemo(() => ({ order: citeOrder(shown), pages: pageMap(props.pages) }), [shown, props.pages]);
  const plugins = useMemo(() => [...rehypePlugins, [rehypeCites, cites]], [cites]);
  const [listId] = useState(() => String(++listIds));
  const components = useMemo<Components>(() => ({
    a({ node: _node, href, children, ...rest }) {
      if (href?.startsWith(CHECK_HREF) && marks) {
        const mark = marks[Number(href.slice(CHECK_HREF.length))];
        if (mark) return <CheckMarkButton why={mark.why} />;
      }
      return <a href={href} {...rest}>{children}</a>;
    },
    pre({ node, children }) {
      const code = (node as HastNode | undefined)?.children?.find((c) => c.tagName === "code");
      const classes = code?.properties?.className;
      const lang = Array.isArray(classes)
        ? (classes.map(String).find((c) => c.startsWith("language-"))?.slice("language-".length) ?? null)
        : null;
      const source = textOf(code).replace(/\n$/, "");
      // Teaching blocks (12 Dec): the AI marked this part as a key idea, steps, example, watch out or check.
      if (isBlockKind(lang)) return <TeachingBlock kind={lang} source={source} />;
      // Charts (12 Dec): numbers compared in a Vega-Lite chart, drawn once the answer is complete.
      if (isChart(lang)) {
        if (!drawDiagrams) {
          return (
            <CodeBlock lang="chart (drawn when the answer is complete)" code={source}>
              {children}
            </CodeBlock>
          );
        }
        return (
          <Suspense fallback={<p className="diagram-wait" data-no-anchor="">Drawing the chart…</p>}>
            <Chart source={source} />
          </Suspense>
        );
      }
      // Wiggers diagram (16 Dec): the app draws the standard heartbeat diagram; the block only names a phase to highlight.
      if (lang === "wiggers") {
        if (!drawDiagrams) {
          return (
            <CodeBlock lang="Wiggers diagram (drawn when the answer is complete)" code={source}>
              {children}
            </CodeBlock>
          );
        }
        return (
          <Suspense fallback={<p className="diagram-wait" data-no-anchor="">Drawing the diagram…</p>}>
            <Chart source={source} kind="wiggers" />
          </Suspense>
        );
      }
      if (lang === "mermaid") {
        if (!drawDiagrams) {
          return (
            <CodeBlock lang="diagram (drawn when the answer is complete)" code={source}>
              {children}
            </CodeBlock>
          );
        }
        return (
          <Suspense fallback={<p className="diagram-wait" data-no-anchor="">Drawing the diagram…</p>}>
            <Diagram code={source} />
          </Suspense>
        );
      }
      return <CodeBlock lang={lang} code={source}>{children}</CodeBlock>;
    },
    table({ children }) {
      return <TableWrap>{children}</TableWrap>;
    },
    // A formula is drawn twice by KaTeX (for eyes and for screen readers); it is skipped by highlights.
    span({ node: _node, className, ...rest }) {
      const outer = typeof className === "string" && /(^| )katex(-display)?( |$)/.test(className);
      return outer ? <span className={className} data-no-anchor="" {...rest} /> : <span className={className} {...rest} />;
    },
  }), [drawDiagrams, marks]);
  const rest = placed.unplaced.map((n) => marks![n]!);
  return (
    <Cites.Provider value={cites}>
      <Markdown remarkPlugins={remarkPlugins as never} rehypePlugins={plugins as never} components={components}>
        {placed.text}
      </Markdown>
      {props.listSources && <SourceList order={cites.order} pages={cites.pages} id={listId} />}
      {rest.length > 0 && (
        <div className="check-list" data-no-anchor="">
          <p>Check these in your book:</p>
          <ul>{rest.map((m, i) => <li key={i}><q>{m.sentence.replace(/\s*\[[^\]]+ p\. \d+\]/g, "")}</q> {m.why}</li>)}</ul>
        </div>
      )}
    </Cites.Provider>
  );
});
