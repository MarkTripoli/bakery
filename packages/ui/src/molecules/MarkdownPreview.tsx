import { createElement, type ReactNode, useRef } from "react";
import "../controls.css";
import "../artifacts.css";
import {
  type MarkdownBlock,
  markdownBlocks,
  type MarkdownInline,
} from "../markdown-blocks.ts";
import {
  type FrontMatterField,
  splitFrontMatter,
} from "../markdown-front-matter.ts";
import { markInvisible } from "../code-diff.ts";
import { markedNodes } from "../invisible-marks.ts";
import { useEdgeFade } from "../use-edge-fade.ts";
import { useOverflowClip } from "../use-overflow-clip.ts";
import { useHighlightedCode } from "../use-highlighted-code.ts";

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
          <span className="ui-markdown__image" key={index}>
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
    <div className="ui-markdown__code-frame">
      <pre
        aria-label={scrolls ? label : undefined}
        className="ui-markdown__code"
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
    <dl className="ui-markdown__fields">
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
          <figure className="ui-markdown__html" key={index}>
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
            className="ui-markdown__table"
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
      className="ui-markdown"
      ref={box}
      data-cut={cut ? "panel" : undefined}
      data-clipped={clipped ? "true" : undefined}
      data-state="default"
      data-ui-component="markdownPreview"
      data-variant="default"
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
