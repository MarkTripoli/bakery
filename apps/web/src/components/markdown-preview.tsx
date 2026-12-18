import {
  createElement,
  Fragment,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import { highlightCode } from "@lezer/highlight";
import { cn } from "@/lib/utils";
import { Separator } from "@/components/ui/separator";
import { useOverflowClip } from "@/components/ui/code/use-overflow-clip";
import {
  markInvisible,
  splitMarks,
  withoutTransportReturns,
} from "@/lib/code-diff";
import { codeLanguageNamed } from "@/lib/code-language";
import { loadCodeLanguage } from "@/components/code-editor/load-code-language";
import { syntaxHighlighter } from "@/components/code-editor/code-syntax";
import {
  type MarkdownBlock,
  markdownBlocks,
  type MarkdownInline,
} from "@/lib/markdown-blocks";
import {
  type FrontMatterField,
  splitFrontMatter,
} from "@/lib/markdown-front-matter";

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

const markClass =
  "whitespace-nowrap rounded-sm border border-border bg-amber-100 px-1 not-italic text-foreground dark:bg-amber-900/40";

function markedNodes(text: string, key?: number | string): ReactNode {
  const parts = splitMarks(text);
  if (!parts.some((part) => part.mark)) return text;
  return (
    <Fragment key={key}>
      {parts.map((part, index) =>
        part.mark
          ? (
            <span className={markClass} data-mark="" key={index}>
              {part.text}
            </span>
          )
          : part.text
      )}
    </Fragment>
  );
}

function useEdgeFade(ref: RefObject<HTMLElement | null>, content: unknown) {
  const [fade, setFade] = useState({ left: false, right: false });
  useEffect(() => {
    const box = ref.current;
    if (!box) return;
    const measure = () => {
      const rtl = getComputedStyle(box).direction === "rtl";
      const away = rtl ? -box.scrollLeft : box.scrollLeft;
      const hidden = box.scrollWidth - box.clientWidth;
      const before = away > 1;
      const after = hidden - away > 1;
      const next = { left: rtl ? after : before, right: rtl ? before : after };
      setFade((current) =>
        current.left === next.left && current.right === next.right
          ? current
          : next
      );
    };
    measure();
    box.addEventListener("scroll", measure, { passive: true });
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => {
      box.removeEventListener("scroll", measure);
      observer.disconnect();
    };
  }, [ref, content]);
  return fade;
}

type Highlighted = {
  readonly text: string;
  readonly language: string;
  readonly nodes: readonly ReactNode[];
};

function useHighlightedCode(text: string, language: string): ReactNode {
  const shown = withoutTransportReturns(text);
  const [done, setDone] = useState<Highlighted | null>(null);
  useEffect(() => {
    let current = true;
    void loadCodeLanguage(codeLanguageNamed(language)).then((loaded) => {
      if (!current || loaded === null) return;
      const nodes: ReactNode[] = [];
      highlightCode(
        shown,
        loaded.parser.parse(shown),
        syntaxHighlighter,
        (chunk, classes) => {
          nodes.push(
            classes === "" ? markedNodes(chunk, nodes.length) : createElement(
              "span",
              { className: classes, key: nodes.length },
              markedNodes(chunk),
            ),
          );
        },
        () => nodes.push("\n"),
      );
      setDone({ text, language, nodes });
    });
    return () => {
      current = false;
    };
  }, [shown, text, language]);
  return done?.text === text && done.language === language
    ? done.nodes
    : markedNodes(shown);
}

function inline(
  nodes: readonly MarkdownInline[],
  labels: MarkdownLabels,
  linked = false,
): ReactNode[] {
  const anchor = (key: number, href: string, text: ReactNode) => (
    <a
      className="text-primary underline-offset-4 hover:underline pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center"
      href={href}
      key={key}
      rel="noopener noreferrer"
    >
      {text}
    </a>
  );
  return nodes.map((node, index) => {
    switch (node.kind) {
      case "text":
        return markedNodes(node.text, index);
      case "code":
        return (
          <code
            className="rounded-sm bg-muted px-1 font-mono text-[0.9em]"
            key={index}
          >
            {markedNodes(node.text)}
          </code>
        );
      case "break":
        return <br key={index} />;
      case "strong":
        return (
          <strong className="font-semibold" key={index}>
            {inline(node.content, labels, linked)}
          </strong>
        );
      case "emphasis":
        return <em key={index}>{inline(node.content, labels, linked)}</em>;
      case "struck":
        return <s key={index}>{inline(node.content, labels, linked)}</s>;
      case "link":
        return anchor(index, node.href, inline(node.content, labels, true));
      case "image":
        if (node.href) {
          return anchor(index, node.href, markedNodes(labels.image(node.alt)));
        }
        if (linked) return markedNodes(labels.image(node.alt), index);
        return (
          <span
            className="ui-markdown__image text-sm text-muted-foreground"
            key={index}
          >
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
  { text, label, language = "" }: {
    readonly text: string;
    readonly label: string;
    readonly language?: string;
  },
) {
  const ref = useRef<HTMLPreElement>(null);
  const fade = useEdgeFade(ref, text);
  const shown = useHighlightedCode(text, language);
  const scrolls = fade.left || fade.right;
  return (
    <div className="ui-markdown__code-frame w-0 min-w-full rounded-md has-[>:focus-visible]:ring-2 has-[>:focus-visible]:ring-ring has-[>:focus-visible]:ring-offset-2">
      <pre
        aria-label={scrolls ? label : undefined}
        className={cn(
          "ui-markdown__code m-0 box-border w-0 min-w-full overflow-x-auto whitespace-pre rounded-md bg-muted p-4 font-mono text-sm leading-6 text-foreground outline-none [font-variant-ligatures:none] [overflow-wrap:normal]",
          fade.left && !fade.right &&
            "[mask-image:linear-gradient(to_right,transparent,black_1.5rem)]",
          fade.right && !fade.left &&
            "[mask-image:linear-gradient(to_left,transparent,black_1.5rem)]",
          fade.left && fade.right &&
            "[mask-image:linear-gradient(to_right,transparent,black_1.5rem,black_calc(100%-1.5rem),transparent)]",
        )}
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
    <dl className="ui-markdown__fields m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 rounded-md bg-muted/50 p-4 text-sm max-[360px]:grid-cols-1">
      {fields.map(({ key, value }) => (
        <div className="contents" data-field={key} key={key}>
          <dt className="text-muted-foreground">
            {names.get(key) ?? <bdi dir="ltr">{markedNodes(key)}</bdi>}
          </dt>
          <dd
            className={cn(
              "m-0 whitespace-pre-wrap [overflow-wrap:anywhere]",
              key === "name" && "font-mono [font-variant-ligatures:none]",
            )}
            dir="auto"
          >
            {markedNodes(value)}
          </dd>
        </div>
      ))}
    </dl>
  );
}

const headingClass = {
  2: "m-0 text-lg font-semibold leading-7",
  other: "m-0 text-base font-semibold leading-6",
} as const;

function blocks(
  list: readonly MarkdownBlock[],
  labels: MarkdownLabels,
  tight = false,
): ReactNode[] {
  return list.map((block, index) => {
    switch (block.kind) {
      case "paragraph":
        return tight
          ? (
            <span className="block" key={index}>
              {inline(block.content, labels)}
            </span>
          )
          : (
            <p
              className="m-0 has-[>em:only-child]:text-sm has-[>em:only-child]:text-muted-foreground [&>em:only-child]:not-italic"
              key={index}
            >
              {inline(block.content, labels)}
            </p>
          );
      case "heading": {
        const level = Math.max(2, block.level);
        return createElement(
          `h${level}`,
          {
            className: level === 2 ? headingClass[2] : headingClass.other,
            key: index,
          },
          inline(block.content, labels),
        );
      }
      case "rule":
        return <Separator className="w-full" decorative={false} key={index} />;
      case "code":
      case "overflow":
        return (
          <CodeBox
            key={index}
            label={labels.code}
            language={block.kind === "code" ? block.language : ""}
            text={block.text}
          />
        );
      case "html":
        return (
          <figure
            className="ui-markdown__html m-0 flex flex-col gap-1 rounded-md border border-dashed border-border p-2"
            key={index}
          >
            <CodeBox label={labels.code} text={block.text} />
            <figcaption className="text-sm text-muted-foreground">
              {labels.htmlAsText}
            </figcaption>
          </figure>
        );
      case "table":
        return (
          <div
            aria-label={markInvisible(
              block.header.map((head) => head.text).join(", "),
            )}
            className="ui-markdown__table w-0 min-w-full overflow-x-auto rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            key={index}
            role="group"
            tabIndex={0}
          >
            <table className="border-collapse [overflow-wrap:normal] [word-break:normal]">
              <thead>
                <tr>
                  {block.header.map((cell, column) => (
                    <th
                      className="border border-border px-2 py-1 text-start align-top font-semibold"
                      key={column}
                      scope="col"
                    >
                      {inline(cell.content, labels)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, at) => (
                  <tr key={at}>
                    {block.header.map((_, column) => (
                      <td
                        className="border border-border px-2 py-1 text-start align-top"
                        key={column}
                      >
                        {inline(row[column]?.content ?? [], labels)}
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
          <li className="[&>:not(span:first-child)]:mt-2" key={at}>
            {blocks(item, labels, true)}
          </li>
        ));
        return block.ordered
          ? (
            <ol
              className={listClass("list-decimal")}
              key={index}
              start={block.start}
            >
              {items}
            </ol>
          )
          : <ul className={listClass("list-disc")} key={index}>{items}</ul>;
      }
      case "quote":
        return (
          <blockquote
            className="m-0 flex flex-col gap-3 border-s-2 border-border ps-4 text-muted-foreground"
            key={index}
          >
            {blocks(block.blocks, labels)}
          </blockquote>
        );
      default: {
        const unreachable: never = block;
        return unreachable;
      }
    }
  });
}

function listClass(marker: "list-disc" | "list-decimal"): string {
  return cn("m-0 ps-5 leading-7", marker);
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
        "ui-markdown flex min-w-0 flex-col gap-4 text-sm leading-6 text-foreground [overflow-wrap:anywhere]",
        cut &&
          "max-h-80 overflow-clip [&_pre]:overflow-clip [&_[role=group]]:overflow-clip",
        cut && clipped && "mask-b-from-[calc(100%-3rem)]",
      )}
      data-clipped={clipped ? "true" : undefined}
      data-cut={cut ? "panel" : undefined}
      inert={cut || undefined}
      ref={box}
      data-state="default"
      data-ui-component="markdownPreview"
      data-variant="default"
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
