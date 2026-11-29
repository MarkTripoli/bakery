import { createElement, type ReactNode, useRef } from "react";
import "../controls.css";
import "../artifacts.css";
import { type MarkdownBlock, markdownBlocks } from "../markdown-blocks.ts";
import {
  type FrontMatterField,
  splitFrontMatter,
} from "../markdown-front-matter.ts";
import { INLINE_IMAGE, INLINE_LINK, INLINE_TOKEN } from "../markdown-lines.ts";
import { useEdgeFade } from "../use-edge-fade.ts";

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
  /** Shows the first lines under a fade, for a side panel. */
  readonly cut?: boolean;
};

const LINK_TARGET = /^(https?:\/\/|mailto:|#)/i;

function inline(text: string, labels: MarkdownLabels): ReactNode[] {
  return text.split(INLINE_TOKEN)
    .map((part, index) => {
      if (part.startsWith("`") && part.endsWith("`")) {
        return <code key={index}>{part.slice(1, -1)}</code>;
      }
      if (part.startsWith("**") && part.endsWith("**")) {
        return <strong key={index}>{part.slice(2, -2)}</strong>;
      }
      if (part.startsWith("*") && part.endsWith("*")) {
        return <em key={index}>{part.slice(1, -1)}</em>;
      }
      const image = INLINE_IMAGE.exec(part);
      if (image) {
        return (
          <span className="ui-markdown__image" key={index}>
            {labels.image(image[1] ?? "")} <bdi dir="ltr">{image[2]}</bdi>
          </span>
        );
      }
      const link = INLINE_LINK.exec(part);
      if (link?.[1] && link[2] && LINK_TARGET.test(link[2])) {
        return (
          <a key={index} href={link[2]} rel="noopener noreferrer">{link[1]}</a>
        );
      }
      return part;
    });
}

function CodeBox(
  { text, label }: { readonly text: string; readonly label: string },
) {
  const ref = useRef<HTMLPreElement>(null);
  const fade = useEdgeFade(ref, text);
  const scrolls = fade.left || fade.right;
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
        <code>{text}</code>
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
          <dt>{names.get(key) ?? <bdi dir="ltr">{key}</bdi>}</dt>
          <dd dir="auto">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function blocks(
  list: readonly MarkdownBlock[],
  labels: MarkdownLabels,
  tight = false,
): ReactNode[] {
  return list.map((block, index) => {
    switch (block.kind) {
      case "paragraph":
        return tight
          ? <span key={index}>{inline(block.text, labels)}</span>
          : <p key={index}>{inline(block.text, labels)}</p>;
      case "heading":
        return createElement(
          `h${Math.max(2, block.level)}`,
          { key: index },
          inline(block.text, labels),
        );
      case "rule":
        return <hr key={index} />;
      case "code":
        return <CodeBox key={index} label={labels.code} text={block.text} />;
      case "overflow":
        return <CodeBox key={index} label={labels.code} text={block.text} />;
      case "html":
        return (
          <figure className="ui-markdown__html" key={index}>
            <CodeBox label={labels.code} text={block.text} />
            <figcaption>{labels.htmlAsText}</figcaption>
          </figure>
        );
      case "table":
        return (
          <div
            aria-label={block.header.join(", ")}
            className="ui-markdown__table"
            key={index}
            role="group"
            tabIndex={0}
          >
            <table>
              <thead>
                <tr>
                  {block.header.map((cell, column) => (
                    <th key={column} scope="col">{inline(cell, labels)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, at) => (
                  <tr key={at}>
                    {block.header.map((_, column) => (
                      <td key={column}>{inline(row[column] ?? "", labels)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      case "list": {
        const items = block.items.map((item, at) => (
          <li key={at}>{blocks(item, labels, true)}</li>
        ));
        return block.ordered
          ? <ol key={index} start={block.start}>{items}</ol>
          : <ul key={index}>{items}</ul>;
      }
      case "quote":
        return (
          <blockquote key={index}>{blocks(block.blocks, labels)}</blockquote>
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
  return (
    <div
      className="ui-markdown"
      data-cut={cut ? "panel" : undefined}
      data-ui-component="markdownPreview"
    >
      {split.kind === "unread"
        ? <CodeBox label={labels.code} text={split.source} />
        : null}
      {split.kind === "fields" && split.fields.length > 0
        ? <Summary fields={split.fields} labels={labels} />
        : null}
      {blocks(markdownBlocks(split.body), labels)}
    </div>
  );
}
