import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  answerServerUnavailable,
  proxyConfiguration,
  SERVER_PROXY_PATHS,
} from "../../apps/web/server-proxy.ts";

type Recorded = {
  status?: number;
  headers?: Record<string, string>;
  body?: string;
  ended: number;
  destroyed: number;
};

function response(state: { headersSent?: boolean; writableEnded?: boolean }) {
  const recorded: Recorded = { ended: 0, destroyed: 0 };
  return {
    recorded,
    target: {
      ...state,
      writeHead(status: number, headers: Record<string, string>) {
        recorded.status = status;
        recorded.headers = headers;
      },
      end(body?: string) {
        recorded.ended += 1;
        recorded.body = body;
      },
      destroy() {
        recorded.destroyed += 1;
      },
    },
  };
}

type ErrorListener = (
  error: Error,
  request: unknown,
  response: unknown,
) => void;

function proxyErrorListeners(path: string): ErrorListener[] {
  const listeners: ErrorListener[] = [];
  const options = proxyConfiguration("http://127.0.0.1:9")[path];
  assert(options !== undefined, path);
  const configure = options.configure as unknown as (
    proxy: { on(event: string, listener: ErrorListener): void },
    options: unknown,
  ) => void;
  configure({
    on(event, listener) {
      if (event === "error") listeners.push(listener);
    },
  }, options);
  return listeners;
}

test("a request the server cannot answer while it restarts gets a 503 that says to retry later, with a body (#2018)", () => {
  for (const path of SERVER_PROXY_PATHS) {
    const listeners = proxyErrorListeners(path);
    assertEquals(listeners.length, 1, path);
    const { target, recorded } = response({});
    listeners[0](new Error("connect ECONNREFUSED"), {}, target);
    assertEquals(recorded.status, 503, path);
    assertEquals(recorded.headers?.["Retry-After"], "5");
    assertEquals(
      recorded.headers?.["Content-Type"],
      "application/problem+json",
    );
    assert(recorded.body !== undefined && recorded.body.length > 0);
    assertEquals(
      recorded.headers?.["Content-Length"],
      String(new TextEncoder().encode(recorded.body).byteLength),
    );
    const problem = JSON.parse(recorded.body);
    assertEquals(problem.status, 503);
    assertEquals(problem.code, "DEPENDENCY_UNAVAILABLE");
    assertEquals(problem.retryable, true);
    assertEquals(problem.retryAfterSeconds, 5);
    assert(String(problem.detail).includes("Try again in 5 seconds"));
    assertEquals(recorded.ended, 1);
  }
});

test("a proxied response that already started is ended, and a websocket is closed, without a second status line (#2018)", () => {
  const started = response({ headersSent: true });
  answerServerUnavailable(started.target);
  assertEquals(started.recorded.status, undefined);
  assertEquals(started.recorded.ended, 1);

  const finished = response({ headersSent: true, writableEnded: true });
  answerServerUnavailable(finished.target);
  assertEquals(finished.recorded.ended, 0);

  let destroyed = 0;
  answerServerUnavailable({ destroy: () => destroyed += 1 });
  assertEquals(destroyed, 1);
});
