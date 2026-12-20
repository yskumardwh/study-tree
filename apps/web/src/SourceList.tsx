import { bookPageUrl } from "./api.ts";
import type { PageLink } from "./citations.ts";

/**
 * Numbered sources (20 Dec 2026): the pages an answer cites, numbered as in its text, each opening the book at that
 * page. A label Claude wrote that is not among the pages it was given still gets its number, without a link.
 */
export function SourceList(props: { order: Map<string, number>; pages: Map<string, PageLink>; id: string }) {
  if (props.order.size === 0) return null;
  return (
    <div className="cite-list" data-no-anchor="">
      <p className="cite-title" id={`cites-${props.id}`}>Sources</p>
      <ol aria-labelledby={`cites-${props.id}`}>
        {[...props.order.keys()].map((label) => {
          const page = props.pages.get(label);
          return (
            <li key={label}>
              {page
                ? <a className="syl-page" href={bookPageUrl(page.materialId, page.pdfPage)} target="_blank" rel="noopener">{label}</a>
                : <span className="cite-unknown">{label} <span className="t-sub">(not among the pages given)</span></span>}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
