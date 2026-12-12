import { lazy, memo, Suspense, useMemo, useState, type ReactNode } from "react";
import { codeNeedsRoom, tableNeedsRoom, useBleed } from "./bleed.ts";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { isBlockKind, TeachingBlock } from "./TeachingBlocks.tsx";

/**
 * How an answer's markdown is shown (UX review 10 Dec):
 * tables (item 1, remark-gfm), code blocks with their language and a Copy button (item 6),
 * and ```mermaid blocks drawn as diagrams once the answer is complete (item 13).
 * The app's own controls carry data-no-anchor, so they never count in highlight positions.
 */
const Diagram = lazy(() => import("./Diagram.tsx").then((m) => ({ default: m.Diagram })));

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
 * The components are made once per drawDiagrams value: a new pre() on every render made React treat it as a new
 * component, so each re-render of the app drew every diagram again (and reset Copied).
 */
export const AnswerText = memo(function AnswerText(props: { text: string; drawDiagrams: boolean }) {
  const { drawDiagrams } = props;
  const components = useMemo<Components>(() => ({
    pre({ node, children }) {
      const code = (node as HastNode | undefined)?.children?.find((c) => c.tagName === "code");
      const classes = code?.properties?.className;
      const lang = Array.isArray(classes)
        ? (classes.map(String).find((c) => c.startsWith("language-"))?.slice("language-".length) ?? null)
        : null;
      const source = textOf(code).replace(/\n$/, "");
      // Teaching blocks (12 Dec): the AI marked this part as a key idea, steps, example, watch out or check.
      if (isBlockKind(lang)) return <TeachingBlock kind={lang} source={source} />;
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
  }), [drawDiagrams]);
  return (
    <Markdown remarkPlugins={[remarkGfm]} components={components}>
      {props.text}
    </Markdown>
  );
});
