import { createElement, type ReactNode, useRef } from "react";
import { markInvisible } from "@/lib/code-diff";
import { cn } from "@/lib/utils";
import {
  type MarkdownBlock,
  markdownBlocks,
  type MarkdownInline,
} from "./markdown-blocks.ts";
import {
  type FrontMatterField,
  splitFrontMatter,
} from "./markdown-front-matter.ts";
import { markedNodes } from "./invisible-marks.ts";
import { useEdgeFade } from "./use-edge-fade.ts";
import { useOverflowClip } from "./use-overflow-clip.ts";
import { useHighlightedCode } from "./use-highlighted-code.ts";

export type MarkdownLabels = {
  readonly htmlAsText: string;
  readonly image: (alt: string) => string;
  readonly code: string;
  readonly name: string;
  readonly description: string;
};

export type MarkdownPreviewProps = {
  readonly text: string;
  readonly labels: MarkdownLabels;
  readonly cut?: boolean;
};

type Shown = {
  readonly labels: MarkdownLabels;
  readonly still: boolean;
};

function inline(
  nodes: readonly MarkdownInline[],
  shown: Shown,
  linked = false,
): ReactNode[] {
  const { labels, still } = shown;
  const anchor = (key: number, href: string, text: ReactNode) => (
    <a
      href={href}
      key={key}
      rel="noopener noreferrer"
      tabIndex={still ? -1 : undefined}
    >
      {text}
    </a>
  );
  return nodes.map((node, index) => {
    switch (node.kind) {
      case "text":
        return markedNodes(node.text, index);
      case "code":
        return <code key={index}>{markedNodes(node.text)}</code>;
      case "break":
        return <br key={index} />;
      case "strong":
        return (
          <strong key={index}>{inline(node.content, shown, linked)}</strong>
        );
      case "emphasis":
        return <em key={index}>{inline(node.content, shown, linked)}</em>;
      case "struck":
        return <s key={index}>{inline(node.content, shown, linked)}</s>;
      case "link":
        return anchor(index, node.href, inline(node.content, shown, true));
      case "image":
        if (node.href) {
          return anchor(index, node.href, markedNodes(labels.image(node.alt)));
        }
        if (linked) return markedNodes(labels.image(node.alt), index);
        return (
          <span className="text-xs text-muted-foreground" key={index}>
            {markedNodes(labels.image(node.alt))}{" "}
            <bdi dir="ltr">{markedNodes(node.address)}</bdi>
          </span>
        );
      default: {
        const unreachable: never = node;
        return unreachable;
      }
    }
  });
}

function CodeBox(
  { text, label, language = "", still = false }: {
    readonly text: string;
    readonly label: string;
    readonly language?: string;
    readonly still?: boolean;
  },
) {
  const ref = useRef<HTMLPreElement>(null);
  const fade = useEdgeFade(ref, text);
  const shown = useHighlightedCode(text, language);
  const scrolls = !still && (fade.left || fade.right);
  return (
    <div className="w-0 min-w-full rounded-sm has-[>:focus-visible]:outline-2 has-[>:focus-visible]:outline-offset-2 has-[>:focus-visible]:outline-ring">
      <pre
        aria-label={scrolls ? label : undefined}
        className="m-0 box-border w-0 min-w-full overflow-x-auto rounded-sm bg-muted p-4 font-mono text-xs leading-6 whitespace-pre text-foreground [font-variant-ligatures:none] [overflow-wrap:normal] outline-none"
        data-fade-left={fade.left ? "true" : undefined}
        data-fade-right={fade.right ? "true" : undefined}
        dir="ltr"
        ref={ref}
        role={scrolls ? "group" : undefined}
        tabIndex={scrolls ? 0 : undefined}
      >
        <code>{shown}</code>
      </pre>
    </div>
  );
}

function Summary(
  { fields, labels }: {
    readonly fields: readonly FrontMatterField[];
    readonly labels: MarkdownLabels;
  },
) {
  const names = new Map([
    ["name", labels.name],
    ["description", labels.description],
  ]);
  return (
    <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 rounded-sm bg-muted p-4 text-xs [&>div]:contents [&_dd]:m-0 [&_dd]:whitespace-pre-wrap [&_dd]:[overflow-wrap:anywhere] [&_dt]:text-muted-foreground [&_[data-field=name]_dd]:font-mono">
      {fields.map(({ key, value }) => (
        <div data-field={key} key={key}>
          <dt>{names.get(key) ?? <bdi dir="ltr">{markedNodes(key)}</bdi>}</dt>
          <dd dir="auto">{markedNodes(value)}</dd>
        </div>
      ))}
    </dl>
  );
}

function blocks(
  list: readonly MarkdownBlock[],
  shown: Shown,
  tight = false,
): ReactNode[] {
  const { labels, still } = shown;
  return list.map((block, index) => {
    switch (block.kind) {
      case "paragraph":
        return tight
          ? <span key={index}>{inline(block.content, shown)}</span>
          : <p key={index}>{inline(block.content, shown)}</p>;
      case "heading":
        return createElement(
          `h${Math.max(2, block.level)}`,
          { key: index },
          inline(block.content, shown),
        );
      case "rule":
        return <hr key={index} />;
      case "code":
      case "overflow":
        return (
          <CodeBox
            key={index}
            label={labels.code}
            language={block.kind === "code" ? block.language : ""}
            still={still}
            text={block.text}
          />
        );
      case "html":
        return (
          <figure
            className="m-0 flex flex-col gap-1 rounded-sm border border-dashed border-border p-2 [&>figcaption]:text-xs [&>figcaption]:text-muted-foreground"
            key={index}
          >
            <CodeBox label={labels.code} still={still} text={block.text} />
            <figcaption>{labels.htmlAsText}</figcaption>
          </figure>
        );
      case "table":
        return (
          <div
            aria-label={markInvisible(
              block.header.map((head) => head.text).join(", "),
            )}
            className="w-0 min-w-full overflow-x-auto"
            key={index}
            role="group"
            tabIndex={still ? undefined : 0}
          >
            <table>
              <thead>
                <tr>
                  {block.header.map((cell, column) => (
                    <th key={column} scope="col">
                      {inline(cell.content, shown)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, at) => (
                  <tr key={at}>
                    {block.header.map((_, column) => (
                      <td key={column}>
                        {inline(row[column]?.content ?? [], shown)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      case "list": {
        const items = block.items.map((item, at) => (
          <li key={at}>{blocks(item, shown, true)}</li>
        ));
        return block.ordered
          ? <ol key={index} start={block.start}>{items}</ol>
          : <ul key={index}>{items}</ul>;
      }
      case "quote":
        return (
          <blockquote key={index}>{blocks(block.blocks, shown)}</blockquote>
        );
      default: {
        const unreachable: never = block;
        return unreachable;
      }
    }
  });
}

export function MarkdownPreview(
  { text, labels, cut = false }: MarkdownPreviewProps,
) {
  const split = splitFrontMatter(text);
  const box = useRef<HTMLDivElement>(null);
  const clipped = useOverflowClip(box, cut, text);
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-4 text-sm text-foreground [overflow-wrap:anywhere]",
        "[&_code]:font-mono [&_a]:text-primary [&_a]:underline [&_ul]:m-0 [&_ul]:list-disc [&_ul]:ps-5 [&_ol]:m-0 [&_ol]:list-decimal [&_ol]:ps-5 [&_li>span]:block [&_li>:not(span:first-child)]:mt-2",
        "[&_hr]:m-0 [&_hr]:w-full [&_hr]:border-0 [&_hr]:border-t [&_hr]:border-border",
        "[&_blockquote]:m-0 [&_blockquote]:flex [&_blockquote]:flex-col [&_blockquote]:gap-3 [&_blockquote]:border-s-4 [&_blockquote]:border-border [&_blockquote]:ps-4 [&_blockquote]:text-muted-foreground",
        "[&_:is(h2,h3,h4,h5,h6)]:m-0 [&_:is(h2,h3,h4,h5,h6)]:text-sm [&_:is(h2,h3,h4,h5,h6)]:leading-6 [&_:is(h2,h3,h4,h5,h6)]:font-semibold [&_h2]:text-base",
        "[&_table]:border-collapse [&_:is(th,td)]:border [&_:is(th,td)]:border-border [&_:is(th,td)]:px-2 [&_:is(th,td)]:py-1 [&_:is(th,td)]:text-start [&_:is(th,td)]:align-top",
        "[&_p:has(>em:only-child)]:text-xs [&_p:has(>em:only-child)]:text-muted-foreground [&_p>em:only-child]:not-italic",
        cut &&
          "max-h-80 overflow-clip [&_pre]:overflow-clip [&_[role=group]]:overflow-clip",
        cut && clipped && "mask-b-from-[calc(100%-3rem)]",
      )}
      data-clipped={clipped ? "true" : undefined}
      data-cut={cut ? "panel" : undefined}
      data-slot="markdown-preview"
      ref={box}
    >
      {split.kind === "unread"
        ? <CodeBox label={labels.code} still={cut} text={split.source} />
        : null}
      {split.kind === "fields" && split.fields.length > 0
        ? <Summary fields={split.fields} labels={labels} />
        : null}
      {blocks(markdownBlocks(split.body), { labels, still: cut })}
    </div>
  );
}
