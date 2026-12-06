type SentryFrame = {
  filename?: string;
  function?: string;
  lineno?: number;
  colno?: number;
  in_app?: boolean;
  debug_id?: string;
};

type SentryFrameInput = SentryFrame & {
  abs_path?: string;
  module?: string;
  context_line?: string;
  pre_context?: string[];
  post_context?: string[];
  vars?: { [key: string]: unknown };
};

type SentryErrorInput = {
  type?: undefined;
  request?: {
    url?: string;
    headers?: { [key: string]: string };
    data?: unknown;
  };
  user?: { [key: string]: unknown };
  extra?: { [key: string]: unknown };
  breadcrumbs?: { message?: string }[];
  event_id?: string;
  timestamp?: number;
  platform?: string;
  level?: unknown;
  release?: string;
  environment?: string;
  sdk?: unknown;
  tags?: { [key: string]: unknown };
  fingerprint?: string[];
  debug_meta?: {
    images?: { type: string; debug_id?: string; code_file?: string }[];
  };
  contexts?: {
    trace?: {
      trace_id?: string;
      span_id?: string;
      parent_span_id?: string;
      data?: unknown;
    };
    [context: string]: unknown;
  };
  exception?: {
    values?: {
      type?: string;
      value?: string;
      mechanism?: { type?: string; handled?: boolean };
      stacktrace?: { frames?: SentryFrameInput[] };
    }[];
  };
};

type TraceOf<Event extends SentryErrorInput> = NonNullable<
  NonNullable<Event["contexts"]>["trace"]
>;

type ExceptionOf<Event extends SentryErrorInput> = NonNullable<
  NonNullable<Event["exception"]>["values"]
>[number];

type SanitizedError<Event extends SentryErrorInput> = {
  type: undefined;
  event_id: Event["event_id"];
  timestamp: Event["timestamp"];
  platform: Event["platform"];
  level: Event["level"];
  release: Event["release"];
  environment: Event["environment"];
  sdk: Event["sdk"];
  debug_meta:
    | {
      images:
        | { type: "sourcemap"; debug_id: string; code_file: string }[]
        | undefined;
    }
    | undefined;
  tags: Record<string, string>;
  fingerprint: string[] | undefined;
  contexts:
    | {
      trace: {
        trace_id: TraceOf<Event>["trace_id"];
        span_id: TraceOf<Event>["span_id"];
        parent_span_id: TraceOf<Event>["parent_span_id"];
      };
    }
    | undefined;
  exception: {
    values:
      | {
        type: ExceptionOf<Event>["type"];
        value: string;
        mechanism:
          | {
            type: NonNullable<ExceptionOf<Event>["mechanism"]>["type"];
            handled: NonNullable<ExceptionOf<Event>["mechanism"]>["handled"];
          }
          | undefined;
        stacktrace: { frames: SentryFrame[] | undefined } | undefined;
      }[]
      | undefined;
  };
};

type SentrySpanInput = {
  trace_id: string;
  parent_span_id?: string;
  span_id: string;
  name: string;
  start_timestamp?: number;
  end_timestamp?: number;
  status?: unknown;
  is_segment?: boolean;
  attributes?: { [key: string]: unknown };
};

type SanitizedSpan<Span extends SentrySpanInput> = {
  trace_id: Span["trace_id"];
  parent_span_id: Span["parent_span_id"];
  span_id: Span["span_id"];
  name: string;
  start_timestamp: Span["start_timestamp"];
  end_timestamp: Span["end_timestamp"];
  status: Span["status"];
  is_segment: Span["is_segment"];
  attributes: Record<string, string | number>;
};
import type { SentryConfig, SentryService } from "./sentry.ts";

type SpanAttribution = {
  readonly environment: string;
  readonly release: string;
  readonly service: SentryService;
};

const spanNames: Readonly<Record<string, string>> = {
  "http.server": "HTTP server request",
  "http.client": "HTTP client request",
  pageload: "Page load",
  navigation: "Page navigation",
  "queue.process": "Execute worker assignment",
  "resource.script": "Load script",
  "resource.css": "Load stylesheet",
};

function safeCodePath(value: string | undefined): string | undefined {
  if (!value) return undefined;
  if (!/^[A-Za-z][A-Za-z0-9+.-]*:/.test(value)) {
    return value.split(/[?#]/, 1)[0];
  }
  try {
    const url = new URL(value);
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return url.href;
  } catch (error) {
    if (error instanceof TypeError) return undefined;
    throw error;
  }
}

function safeFrame(frame: SentryFrameInput): SentryFrame {
  return {
    filename: safeCodePath(frame.filename),
    function: frame.function,
    lineno: frame.lineno,
    colno: frame.colno,
    in_app: frame.in_app,
    debug_id: frame.debug_id,
  };
}

/**
 * Operation names a client may attach to a reported handled failure. Hyphenated
 * resource names are valid; anything outside this shape is dropped entirely.
 */
export const sentryOperationName = /^[a-z][A-Za-z0-9.-]*$/;

/**
 * Attribution tags the browser adds for handled data-layer failures. Their
 * values stay inside a strict shape, so a tag can never carry request content.
 */
const attributionTags: Record<string, RegExp> = {
  "bakery.source": /^(?:query|mutation)$/,
  "bakery.operation": sentryOperationName,
};

function safeAttributionTags(tags: SentryErrorInput["tags"]) {
  const kept: Record<string, string> = {};
  for (const [name, pattern] of Object.entries(attributionTags)) {
    const value = tags?.[name];
    if (typeof value === "string" && pattern.test(value)) kept[name] = value;
  }
  return kept;
}

/**
 * Grouping identity for a reported handled failure, which has to survive this
 * filter to have any effect: a returned event replaces the original outright,
 * so a fingerprint dropped here leaves Sentry grouping on the stack trace, and
 * every handled failure shares one call site and one redacted message. That
 * collapses every operation in the application into a single issue.
 *
 * Only the shape the client is allowed to send survives, carrying the same
 * values already admitted as attribution tags, so a fingerprint can no more
 * carry request content than a tag can.
 */
function safeFingerprint(
  fingerprint: SentryErrorInput["fingerprint"],
): string[] | undefined {
  if (fingerprint?.length !== 3) return undefined;
  const [owner, source, operation] = fingerprint;
  if (owner !== "bakery") return undefined;
  if (!attributionTags["bakery.source"].test(source)) return undefined;
  if (!sentryOperationName.test(operation)) return undefined;
  return [owner, source, operation];
}

export function sanitizeSentryError<Event extends SentryErrorInput>(
  event: Event,
  service: SentryService,
): SanitizedError<Event> {
  const trace = event.contexts?.trace;
  return {
    type: undefined,
    event_id: event.event_id,
    timestamp: event.timestamp,
    platform: event.platform,
    level: event.level,
    release: event.release,
    environment: event.environment,
    sdk: event.sdk,
    debug_meta: event.debug_meta
      ? {
        images: event.debug_meta.images?.flatMap((image) => {
          const debugId = image.debug_id;
          if (image.type !== "sourcemap" || debugId === undefined) return [];
          const codeFile = safeCodePath(image.code_file);
          return codeFile
            ? [{
              type: "sourcemap" as const,
              debug_id: debugId,
              code_file: codeFile,
            }]
            : [];
        }),
      }
      : undefined,
    tags: { service, ...safeAttributionTags(event.tags) },
    fingerprint: safeFingerprint(event.fingerprint),
    contexts: trace
      ? {
        trace: {
          trace_id: trace.trace_id,
          span_id: trace.span_id,
          parent_span_id: trace.parent_span_id,
        },
      }
      : undefined,
    exception: {
      values: event.exception?.values?.map((exception) => ({
        type: exception.type,
        value: "Unexpected application error",
        mechanism: exception.mechanism
          ? {
            type: exception.mechanism.type,
            handled: exception.mechanism.handled,
          }
          : undefined,
        stacktrace: exception.stacktrace
          ? { frames: exception.stacktrace.frames?.map(safeFrame) }
          : undefined,
      })),
    },
  };
}

export function sanitizeSentrySpan<Span extends SentrySpanInput>(
  span: Span,
  safeNames?: ReadonlySet<string>,
  attribution?: SpanAttribution,
): SanitizedSpan<Span> {
  const op = span.attributes?.["sentry.op"];
  const operation = typeof op === "string" && Object.hasOwn(spanNames, op)
    ? op
    : "function";
  const sampleRate = span.attributes?.["sentry.sample_rate"];
  const kind = span.attributes?.["sentry.kind"];
  const segmentId = span.is_segment
    ? span.span_id
    : span.attributes?.["sentry.segment.id"];
  const segmentName = span.attributes?.["sentry.segment.name"];
  return {
    trace_id: span.trace_id,
    parent_span_id: span.parent_span_id,
    span_id: span.span_id,
    name: safeNames?.has(span.name)
      ? span.name
      : spanNames[operation] ?? "Application operation",
    start_timestamp: span.start_timestamp,
    end_timestamp: span.end_timestamp,
    status: span.status,
    is_segment: span.is_segment,
    attributes: {
      "sentry.op": operation,
      "sentry.origin": "manual",
      "sentry.trace.lifecycle": "stream",
      ...(attribution
        ? {
          "sentry.environment": attribution.environment,
          "sentry.release": attribution.release,
          "service.name": attribution.service,
        }
        : {}),
      ...(typeof segmentId === "string" && /^[a-f0-9]{16}$/.test(segmentId)
        ? { "sentry.segment.id": segmentId }
        : {}),
      "sentry.segment.name":
        typeof segmentName === "string" && safeNames?.has(segmentName)
          ? segmentName
          : "Application operation",
      ...(typeof sampleRate === "number" && Number.isFinite(sampleRate) &&
          sampleRate >= 0 && sampleRate <= 1
        ? { "sentry.sample_rate": sampleRate }
        : {}),
      ...(kind === "client" || kind === "server" || kind === "internal" ||
          kind === "consumer" || kind === "producer"
        ? { "sentry.kind": kind }
        : {}),
    },
  };
}

export function sentryPrivacyOptions(
  service: SentryService,
  config: Extract<SentryConfig, { enabled: true }>,
  safeNames?: ReadonlySet<string>,
) {
  return {
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      graphQL: { document: false, variables: false },
      genAI: { inputs: false, outputs: false },
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
      frameContextLines: 0,
    },
    beforeSend: <Event extends SentryErrorInput>(event: Event) =>
      sanitizeSentryError(event, service),
    beforeSendSpan: <Span extends SentrySpanInput>(span: Span) =>
      sanitizeSentrySpan(span, safeNames, {
        environment: config.environment,
        release: config.release,
        service,
      }),
    beforeBreadcrumb: () => null,
    beforeSendLog: () => null,
    beforeSendMetric: () => null,
  };
}
