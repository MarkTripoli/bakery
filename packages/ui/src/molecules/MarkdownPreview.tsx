import { createElement, type ReactNode, useRef } from "react";
import "../controls.css";
import "../artifacts.css";
import { type MarkdownBlock, markdownBlocks } from "../markdown-blocks.ts";
import {
  type FrontMatterField,
  splitFrontMatter,
} from "../markdown-front-matter.ts";
import {
  INLINE_IMAGE,
  INLINE_LINK,
  INLINE_LINKED_IMAGE,
  INLINE_TOKEN,
} from "../markdown-lines.ts";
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
  readonly cut?: boolean;
};

const LINK_TARGET = /^(https?:\/\/|mailto:|#)/i;

type Shown = {
  readonly labels: MarkdownLabels;
  readonly still: boolean;
};

function inline(text: string, { labels, still }: Shown): ReactNode[] {
  return text.split(INLINE_TOKEN)
    .map((part, index) => {
      if (index % 2 === 0) return part;
      if (part.startsWith("`")) {
        return <code key={index}>{part.replace(/^`+|`+$/g, "")}</code>;
      }
      if (part.startsWith("**")) {
        return <strong key={index}>{part.slice(2, -2)}</strong>;
      }
      if (part.startsWith("*")) {
        return <em key={index}>{part.slice(1, -1)}</em>;
      }
      const link = (href: string, text: ReactNode) => (
        <a
          href={href}
          key={index}
          rel="noopener noreferrer"
          tabIndex={still ? -1 : undefined}
        >
          {text}
        </a>
      );
      const picture = (alt: string, address: string) => (
        <span className="ui-markdown__image" key={index}>
          {labels.image(alt)} <bdi dir="ltr">{address}</bdi>
        </span>
      );
      const linked = INLINE_LINKED_IMAGE.exec(part);
      if (linked) {
        const [, alt = "", source = "", href = ""] = linked;
        return LINK_TARGET.test(href)
          ? link(href, labels.image(alt))
          : picture(alt, source);
      }
      const image = INLINE_IMAGE.exec(part);
      if (image) return picture(image[1] ?? "", image[2] ?? "");
      const named = INLINE_LINK.exec(part);
      if (named?.[1] && named[2] && LINK_TARGET.test(named[2])) {
        return link(named[2], named[1]);
      }
      return part;
    });
}

function CodeBox(
  { text, label, still = false }: {
    readonly text: string;
    readonly label: string;
    readonly still?: boolean;
  },
) {
  const ref = useRef<HTMLPreElement>(null);
  const fade = useEdgeFade(ref, text);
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
  shown: Shown,
  tight = false,
): ReactNode[] {
  const { labels, still } = shown;
  return list.map((block, index) => {
    switch (block.kind) {
      case "paragraph":
        return tight
          ? <span key={index}>{inline(block.text, shown)}</span>
          : <p key={index}>{inline(block.text, shown)}</p>;
      case "heading":
        return createElement(
          `h${Math.max(2, block.level)}`,
          { key: index },
          inline(block.text, shown),
        );
      case "rule":
        return <hr key={index} />;
      case "code":
      case "overflow":
        return (
          <CodeBox
            key={index}
            label={labels.code}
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
            aria-label={block.header.join(", ")}
            className="ui-markdown__table"
            key={index}
            role="group"
            tabIndex={still ? undefined : 0}
          >
            <table>
              <thead>
                <tr>
                  {block.header.map((cell, column) => (
                    <th key={column} scope="col">{inline(cell, shown)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, at) => (
                  <tr key={at}>
                    {block.header.map((_, column) => (
                      <td key={column}>{inline(row[column] ?? "", shown)}</td>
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
  return (
    <div
      className="ui-markdown"
      data-cut={cut ? "panel" : undefined}
      data-ui-component="markdownPreview"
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
