import { Buffer } from "node:buffer";
import type { LookupFunction } from "node:net";
import { request as httpsRequest } from "node:https";
import { contractSchemas } from "@bakery/contracts/contracts";
import {
  HTTP_DEFAULT_TIMEOUT_MS,
  HTTP_FORBIDDEN_HEADERS,
  HTTP_MAX_REDIRECTS,
  HTTP_MAX_RESPONSE_BYTES,
  HTTP_REQUEST_ACTION,
} from "@bakery/contracts/workflow-steps";
import type { PgDatabase } from "../../platform/database.ts";
import {
  createPinnedFetch,
  isAddressRefusal,
} from "../../platform/telemetry-destinations/pinned-fetch.ts";
import type {
  EngineStepRequest,
  EngineStepResult,
  EngineStepRunner,
} from "../workflow-adapter/engine-steps.ts";
import {
  offlineRefusal,
  postgresRunEnvironment,
  type RunEnvironmentOf,
} from "./step-run-environment.ts";

export type HttpRequestStepDeps = Readonly<{
  database: PgDatabase;
  environmentOf?: RunEnvironmentOf;
  lookup?: LookupFunction;
  request?: typeof httpsRequest;
}>;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function failed(code: string, message: string): EngineStepResult {
  return { kind: "failed", code, message };
}

type Hop = Readonly<{ method: string; body: string | undefined }>;

function nextHop(status: number, hop: Hop): Hop {
  return status === 303 || ((status === 301 || status === 302) &&
      hop.method === "POST")
    ? { method: hop.method === "HEAD" ? "HEAD" : "GET", body: undefined }
    : hop;
}

const HEADERS_KEPT_ACROSS_ORIGINS: ReadonlySet<string> = new Set([
  "accept",
  "accept-language",
  "user-agent",
]);

function headersForHop(
  headers: Headers,
  from: URL,
  to: URL,
  hop: Hop,
): Headers {
  const sameOrigin = from.origin === to.origin;
  const kept = new Headers();
  for (const [name, value] of headers) {
    const bodyKept = hop.body !== undefined || !name.startsWith("content-");
    if ((sameOrigin || HEADERS_KEPT_ACROSS_ORIGINS.has(name)) && bodyKept) {
      kept.append(name, value);
    }
  }
  return kept;
}

function isJson(contentType: string | undefined): boolean {
  return contentType !== undefined &&
    /^application\/([a-z0-9.+-]*\+)?json\b/i.test(contentType);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function createHttpRequestStepRunner(
  deps: HttpRequestStepDeps,
): EngineStepRunner {
  const environmentOf = deps.environmentOf ??
    postgresRunEnvironment(deps.database);
  const send = createPinnedFetch({
    ...(deps.lookup ? { lookup: deps.lookup } : {}),
    ...(deps.request ? { request: deps.request } : {}),
    maxBodyBytes: HTTP_MAX_RESPONSE_BYTES + 1,
  });

  async function run(request: EngineStepRequest): Promise<EngineStepResult> {
    const parsed = contractSchemas.HttpRequestInput.safeParse(request.input);
    if (!parsed.success) {
      return failed(
        "HTTP_REQUEST_INPUT_INVALID",
        "The HTTP request step settings do not match what the step needs.",
      );
    }
    if (await environmentOf(request.organizationId, request.runId) !== "live") {
      return offlineRefusal("call an outside address");
    }
    const input = parsed.data;
    const named = Object.keys(input.headers ?? {});
    if (named.some((name) => HTTP_FORBIDDEN_HEADERS.has(name.toLowerCase()))) {
      return failed(
        "HTTP_REQUEST_INPUT_INVALID",
        "Bakery sets the Host, Content-Length and connection headers itself.",
      );
    }
    let headers = new Headers(
      Object.entries(input.headers ?? {}).map(([name, value]) => [
        name,
        String(value),
      ]),
    );
    const signal = AbortSignal.timeout(
      input.timeoutMs ?? HTTP_DEFAULT_TIMEOUT_MS,
    );
    let url = new URL(input.url);
    let hop: Hop = { method: input.method ?? "GET", body: input.body };
    let redirects = 0;
    try {
      for (;;) {
        const response = await send(url, {
          method: hop.method,
          headers,
          ...(hop.body === undefined ? {} : { body: hop.body }),
          signal,
        });
        const location = response.headers.get("location");
        if (REDIRECT_STATUSES.has(response.status) && location !== null) {
          if (redirects >= HTTP_MAX_REDIRECTS) {
            return failed(
              "HTTP_REQUEST_TOO_MANY_REDIRECTS",
              `The address redirected more than ${HTTP_MAX_REDIRECTS} times, so the step stopped.`,
            );
          }
          redirects += 1;
          const next = new URL(location, url);
          hop = nextHop(response.status, hop);
          headers = headersForHop(headers, url, next, hop);
          url = next;
          continue;
        }
        const bytes = Buffer.from(await response.arrayBuffer());
        const truncated = bytes.length > HTTP_MAX_RESPONSE_BYTES;
        const body = bytes.subarray(0, HTTP_MAX_RESPONSE_BYTES).toString(
          "utf8",
        ).slice(0, HTTP_MAX_RESPONSE_BYTES);
        const contentType = response.headers.get("content-type") ?? undefined;
        const json = !truncated && isJson(contentType)
          ? parseJson(body)
          : undefined;
        return {
          kind: "completed",
          output: {
            status: response.status,
            ok: response.ok,
            url: url.href,
            redirects,
            ...(contentType === undefined
              ? {}
              : { contentType: contentType.slice(0, 200) }),
            body,
            truncated,
            ...(json === undefined ? {} : { json }),
          },
        };
      }
    } catch (error) {
      if (isAddressRefusal(error)) {
        return failed(
          "HTTP_REQUEST_ADDRESS_REFUSED",
          "The address is not a public HTTPS address, so the step did not call it.",
        );
      }
      if (signal.aborted) {
        return failed(
          "HTTP_REQUEST_TIMED_OUT",
          "The address did not answer in time, so the step stopped waiting.",
        );
      }
      return failed(
        "HTTP_REQUEST_UNREACHABLE",
        "The address could not be reached.",
      );
    }
  }

  return {
    handles: (action) => action === HTTP_REQUEST_ACTION,
    run: (request) =>
      request.action === HTTP_REQUEST_ACTION ? run(request) : Promise.resolve(
        failed(
          "HTTP_REQUEST_ACTION_UNKNOWN",
          "This runner does not own that action.",
        ),
      ),
  };
}
