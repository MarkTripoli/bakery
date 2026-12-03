import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type {
  DeliveryOutcome,
  DeliveryTransport,
} from "./event-export-dispatch.ts";

export const RESPONSE_DRAIN_LIMIT = 8 * 1024;

export function pinnedLookup(addresses: readonly string[]) {
  const pinned = [...addresses];
  return (
    _hostname: string,
    options: { readonly all?: boolean } | number,
    callback: (...args: unknown[]) => void,
  ): void => {
    const wantsAll = typeof options === "object" && options?.all === true;
    const first = pinned[0];
    if (first === undefined) {
      const error = Object.assign(new Error("no checked address"), {
        code: "ENOTFOUND",
      });
      callback(error);
      return;
    }
    if (wantsAll) {
      callback(
        null,
        pinned.map((address) => ({
          address,
          family: address.includes(":") ? 6 : 4,
        })),
      );
      return;
    }
    callback(null, first, first.includes(":") ? 6 : 4);
  };
}

export function outcomeFor(status: number): DeliveryOutcome {
  if (status >= 200 && status < 300) return { kind: "acknowledged", status };
  if (status === 408) return { kind: "uncertain", reason: "request_timeout" };
  if (status === 429) return { kind: "uncertain", reason: "rate_limited" };
  if (status >= 300 && status < 500) return { kind: "refused", status };
  return { kind: "uncertain", reason: "server_error" };
}

export type DrainableResponse = {
  readonly statusCode?: number;
  on(
    event: "data",
    listener: (chunk: { readonly length: number }) => void,
  ): void;
  on(event: "end", listener: () => void): void;
  on(event: "error", listener: () => void): void;
  destroy(): void;
  resume(): void;
};

export function createResponseHandler(
  status: number,
  finish: (outcome: DeliveryOutcome) => void,
): (response: DrainableResponse) => void {
  return (response) => {
    let drained = 0;
    let done = false;
    const settle = (outcome: DeliveryOutcome) => {
      if (done) return;
      done = true;
      finish(outcome);
    };
    response.on("data", (chunk) => {
      drained += chunk.length;
      if (drained > RESPONSE_DRAIN_LIMIT) {
        response.destroy();
        settle({ kind: "uncertain", reason: "response_too_large" });
      }
    });
    response.on("end", () => settle(outcomeFor(status)));
    response.on(
      "error",
      () => settle({ kind: "uncertain", reason: "response_failed" }),
    );
    response.resume();
  };
}

export function armDeadline(
  timeoutMs: number,
  onExpire: () => void,
): () => void {
  const timer = setTimeout(onExpire, timeoutMs);
  if (typeof timer === "object" && "unref" in timer) timer.unref();
  return () => clearTimeout(timer);
}

export const EXPORT_TIMEOUT_MS = 10_000;

export function connectHostname(url: URL): string {
  return url.hostname.replace(/^\[(.*)\]$/, "$1");
}

export function createPinnedHttpsTransport(
  options: { readonly timeoutMs?: number } = {},
): DeliveryTransport {
  const timeoutMs = options.timeoutMs ?? EXPORT_TIMEOUT_MS;
  return {
    send(input) {
      if (input.addresses.length === 0) {
        return Promise.resolve({ kind: "refused" as const, status: 0 });
      }
      return new Promise<DeliveryOutcome>((resolve) => {
        const url = new URL(`${input.origin}${input.path}`);
        let settled = false;
        const finish = (outcome: DeliveryOutcome) => {
          if (settled) return;
          settled = true;
          resolve(outcome);
        };

        const plain = url.protocol === "http:";
        const request = plain ? httpRequest : httpsRequest;
        const outgoing = request(
          {
            protocol: plain ? "http:" : "https:",
            hostname: connectHostname(url),
            port: url.port === "" ? (plain ? 80 : 443) : Number(url.port),
            path: `${url.pathname}${url.search}`,
            method: "POST",
            headers: {
              ...input.headers,
              "content-type": "application/json",
              "content-length": String(input.raw.byteLength),
            },
            lookup: pinnedLookup(input.addresses) as never,
            timeout: timeoutMs,
          },
          (response) =>
            createResponseHandler(response.statusCode ?? 0, finish)(response),
        );

        const deadline = setTimeout(() => {
          outgoing.destroy();
          finish({ kind: "uncertain", reason: "deadline_exceeded" });
        }, timeoutMs);
        outgoing.on("close", () => clearTimeout(deadline));
        outgoing.on("timeout", () => {
          outgoing.destroy();
          clearTimeout(deadline);
          finish({ kind: "uncertain", reason: "no_response" });
        });
        outgoing.on(
          "error",
          () => finish({ kind: "uncertain", reason: "no_response" }),
        );
        outgoing.end(input.raw);
      });
    },
  };
}
