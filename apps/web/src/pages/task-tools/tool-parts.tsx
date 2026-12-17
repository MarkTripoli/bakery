import {
  type FormHTMLAttributes,
  type HTMLAttributes,
  type IframeHTMLAttributes,
  type MouseEvent,
  type ReactEventHandler,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { splitMarks, withoutTransportReturns } from "@/lib/patch";

export type StatusDotTone =
  | "warning"
  | "information"
  | "neutral"
  | "success"
  | "destructive";

const DOT_TONES: Record<StatusDotTone, string> = {
  warning: "bg-amber-500",
  information: "bg-primary",
  neutral: "bg-muted-foreground",
  success: "bg-emerald-600",
  destructive: "bg-destructive",
};

const DOT_SIZES = {
  default: "text-sm",
  small: "text-xs",
  strong: "text-sm font-medium",
} as const;

export function StatusDot(
  { children, size = "default", tone, className, ...props }:
    & Omit<HTMLAttributes<HTMLSpanElement>, "children">
    & {
      children: ReactNode;
      size?: keyof typeof DOT_SIZES;
      tone: StatusDotTone;
    },
) {
  return (
    <span
      className={cn(
        "inline-flex w-max items-center gap-1.5 text-foreground/70",
        DOT_SIZES[size],
        className,
      )}
      {...props}
      data-state="default"
      data-ui-component="statusDot"
      data-variant={tone}
    >
      <span
        aria-hidden="true"
        className={cn("size-1.5 shrink-0 rounded-full", DOT_TONES[tone])}
      />
      <span>{children}</span>
    </span>
  );
}

const DATA_TEXT_VARIANTS = {
  identifier: "text-foreground",
  timestamp: "text-foreground/70",
  metric: "text-foreground",
  code: "text-foreground",
} as const;

export function DataText(
  { fit = false, variant = "identifier", className, ...props }:
    & HTMLAttributes<HTMLSpanElement>
    & {
      fit?: boolean;
      variant?: keyof typeof DATA_TEXT_VARIANTS;
    },
) {
  return (
    <span
      className={cn(
        "inline-block min-w-0 max-w-full font-mono text-xs tabular-nums wrap-anywhere",
        fit ? "w-auto flex-none" : "w-full",
        DATA_TEXT_VARIANTS[variant],
        className,
      )}
      {...props}
      data-state="default"
      data-ui-component="dataText"
      data-variant={variant}
    />
  );
}

function marked(text: string): ReactNode {
  const parts = splitMarks(text);
  if (!parts.some((part) => part.mark)) return text;
  return parts.map((part, index) =>
    part.mark
      ? (
        <span
          className="whitespace-nowrap rounded-sm border border-border bg-amber-100 px-1 not-italic text-foreground dark:bg-amber-900/40"
          data-mark=""
          key={index}
        >
          {part.text}
        </span>
      )
      : part.text
  );
}

export function CodeBlock(
  { code, variant = "plain", className, ...props }:
    & Omit<HTMLAttributes<HTMLElement>, "children">
    & {
      code: string;
      variant?: "plain" | "command";
    },
) {
  return (
    <pre
      className={cn(
        "relative m-0 max-w-full overflow-auto rounded-sm bg-muted p-3 font-mono text-xs text-foreground",
        variant === "command" &&
          "rounded-lg border border-border p-4 break-words whitespace-pre-wrap",
        className,
      )}
      {...props}
      data-state="default"
      data-variant={variant}
      data-ui-component="codeBlock"
    ><code>{marked(withoutTransportReturns(code))}</code></pre>
  );
}

export function HandoffForm(
  { action, fields, autoSubmit = false, className, ...props }:
    & Omit<
      FormHTMLAttributes<HTMLFormElement>,
      "action" | "children" | "hidden" | "method"
    >
    & {
      action: string;
      fields: Readonly<Record<string, string>>;
      autoSubmit?: boolean;
    },
) {
  const form = useRef<HTMLFormElement>(null);
  const submitted = useRef(false);
  useEffect(() => {
    if (!autoSubmit || submitted.current) return;
    submitted.current = true;
    form.current?.submit();
  }, [autoSubmit]);
  return (
    <form
      className={cn("sr-only", className)}
      {...props}
      action={action}
      data-state="default"
      data-ui-component="handoffForm"
      data-variant="default"
      method="post"
      ref={form}
    >
      {Object.entries(fields).map(([name, value]) => (
        <Input key={name} name={name} readOnly type="hidden" value={value} />
      ))}
    </form>
  );
}

export function PreviewFrame(
  { name, title, deviceWidth = null, className, ...props }:
    & Omit<
      IframeHTMLAttributes<HTMLIFrameElement>,
      | "allow"
      | "allowFullScreen"
      | "children"
      | "name"
      | "referrerPolicy"
      | "sandbox"
      | "srcDoc"
      | "title"
    >
    & {
      name: string;
      title: string;
      deviceWidth?: number | null;
    },
) {
  const stage = useRef<HTMLDivElement>(null);
  const page = useRef<HTMLIFrameElement>(null);
  const [size, setSize] = useState<{ inline: number; block: number } | null>(
    null,
  );
  useEffect(() => {
    const node = stage.current;
    if (!node || deviceWidth === null) return;
    const read = () =>
      setSize({ inline: node.clientWidth, block: node.clientHeight });
    read();
    const observer = new ResizeObserver(read);
    observer.observe(node);
    return () => observer.disconnect();
  }, [deviceWidth]);
  const scale = deviceWidth === null || size === null || size.inline === 0
    ? 1
    : Math.min(1, size.inline / deviceWidth);
  useEffect(() => {
    const frame = page.current;
    if (!frame) return;
    if (deviceWidth === null || size === null) {
      for (
        const property of [
          "block-size",
          "inline-size",
          "inset-inline-start",
          "margin-inline-start",
          "transform",
        ]
      ) frame.style.removeProperty(property);
      return;
    }
    frame.style.setProperty("block-size", size.block / scale + "px");
    frame.style.setProperty("inline-size", deviceWidth + "px");
    frame.style.setProperty("inset-inline-start", "50%");
    frame.style.setProperty("margin-inline-start", -deviceWidth / 2 + "px");
    frame.style.setProperty("transform", "scale(" + scale + ")");
  }, [deviceWidth, scale, size]);
  return (
    <div
      className={cn(
        "relative block size-full min-h-80 flex-1 basis-0 overflow-hidden rounded-md border border-border bg-card",
        deviceWidth !== null && "bg-muted",
      )}
      data-state="default"
      data-ui-component="previewFrame"
      data-variant="default"
      data-device={deviceWidth === null ? undefined : ""}
    >
      <div
        className={cn(
          "absolute inset-x-0 overflow-hidden",
          deviceWidth === null ? "inset-y-0" : "inset-y-3",
        )}
        ref={stage}
      >
        <iframe
          {...props}
          className={cn(
            "absolute start-0 top-0 block size-full origin-top border-0 bg-card",
            deviceWidth !== null && "rounded-lg border border-border",
            className,
          )}
          name={name}
          ref={page}
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"
          title={title}
        />
      </div>
    </div>
  );
}

export type DeviceScreenPoint = { readonly x: number; readonly y: number };

type Extent = { readonly width: number; readonly height: number };

function devicePointOf(
  glass: Extent & { readonly left: number; readonly top: number },
  image: Extent,
  client: DeviceScreenPoint,
): DeviceScreenPoint | null {
  if (glass.width <= 0 || glass.height <= 0) return null;
  const known = image.width > 0 && image.height > 0;
  const scale = known
    ? Math.min(glass.width / image.width, glass.height / image.height)
    : 1;
  const shownWidth = known ? image.width * scale : glass.width;
  const shownHeight = known ? image.height * scale : glass.height;
  const x = client.x - glass.left - (glass.width - shownWidth) / 2;
  const y = client.y - glass.top - (glass.height - shownHeight) / 2;
  if (x < 0 || y < 0 || x > shownWidth || y > shownHeight) return null;
  return { x: x / shownWidth, y: y / shownHeight };
}

const TAP_RING_MILLISECONDS = 300;

type Ring = {
  readonly id: number;
  readonly left: string;
  readonly top: string;
};

function TapRing({ ring }: Readonly<{ ring: Ring }>) {
  const node = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    node.current?.style.setProperty("left", ring.left);
    node.current?.style.setProperty("top", ring.top);
  }, [ring]);
  return (
    <span
      className="pointer-events-none absolute size-8 -translate-x-1/2 -translate-y-1/2 animate-ping rounded-full border-2 border-primary"
      data-ui-component="deviceScreenTap"
      ref={node}
    />
  );
}

export function DeviceScreen(
  {
    alt,
    fit = "natural",
    loading = false,
    onError,
    onLoad,
    onTap,
    src,
    state = "default",
    className,
    ...props
  }:
    & Omit<
      HTMLAttributes<HTMLDivElement>,
      "children" | "onError" | "onLoad"
    >
    & {
      alt: string;
      fit?: "natural" | "container";
      loading?: boolean;
      onError?: ReactEventHandler<HTMLImageElement>;
      onLoad?: ReactEventHandler<HTMLImageElement>;
      onTap?: (point: DeviceScreenPoint) => void;
      src: string | null;
      state?: "default" | "dimmed";
    },
) {
  const root = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const [ring, setRing] = useState<Ring | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  useEffect(() => {
    if (ring === null) return;
    const timer = setTimeout(() => setRing(null), TAP_RING_MILLISECONDS);
    return () => clearTimeout(timer);
  }, [ring]);
  const placeholder = src === null || loading || shown === null;
  const tap = (event: MouseEvent<HTMLDivElement>) => {
    root.current?.focus();
    if (onTap === undefined || placeholder) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const point = devicePointOf(
      bounds,
      {
        width: image.current?.naturalWidth ?? 0,
        height: image.current?.naturalHeight ?? 0,
      },
      { x: event.clientX, y: event.clientY },
    );
    if (point === null) return;
    setRing({
      id: (ring?.id ?? 0) + 1,
      left: String((event.clientX - bounds.left) / bounds.width * 100) + "%",
      top: String((event.clientY - bounds.top) / bounds.height * 100) + "%",
    });
    onTap(point);
  };
  return (
    <div
      className={cn(
        "group/screen flex w-full justify-center py-2 outline-none",
        fit === "container"
          ? "min-h-0 flex-1 items-center [container-type:size]"
          : "items-start",
        className,
      )}
      ref={root}
      {...props}
      data-fit={fit}
      data-interactive={onTap === undefined ? undefined : "true"}
      data-state={placeholder ? "loading" : state}
      data-ui-component="deviceScreen"
      data-variant="default"
    >
      <div
        className={cn(
          "box-border aspect-[9/19.5] rounded-3xl border border-border bg-zinc-900 p-2 group-focus/screen:outline-2 group-focus/screen:outline-offset-2 group-focus/screen:outline-ring",
          fit === "container"
            ? "w-[min(20rem,100cqi,calc(100cqb*9/19.5))]"
            : "w-[min(20rem,100%)]",
        )}
        data-ui-component="deviceScreenBezel"
      >
        <div
          className={cn(
            "relative size-full overflow-hidden rounded-2xl bg-card",
            onTap !== undefined && state !== "dimmed" && "cursor-pointer",
          )}
          data-ui-component="deviceScreenGlass"
          onClick={tap}
        >
          {shown === null ? null : (
            <img
              alt={alt}
              className={cn(
                "block size-full object-contain transition-opacity",
                placeholder && "opacity-0",
                state === "dimmed" && "opacity-40",
              )}
              ref={image}
              src={shown}
            />
          )}
          {src === null ? null : (
            <img
              alt=""
              className="pointer-events-none absolute inset-0 size-full opacity-0"
              key={src}
              onError={onError}
              onLoad={(event) => {
                setShown(src);
                onLoad?.(event);
              }}
              src={src}
            />
          )}
          {placeholder
            ? (
              <div className="absolute inset-0">
                <Skeleton className="size-full rounded-none" />
              </div>
            )
            : null}
          {ring === null ? null : <TapRing key={ring.id} ring={ring} />}
        </div>
      </div>
    </div>
  );
}

export function SimulatorFrame(
  { children }: Readonly<{ children: ReactNode }>,
) {
  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      data-ui-region="tool-simulator"
    >
      {children}
    </div>
  );
}
