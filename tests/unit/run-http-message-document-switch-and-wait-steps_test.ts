import { test } from "node:test";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import type { request as httpsRequest } from "node:https";
import type { LookupFunction } from "node:net";
import { assert, assertEquals } from "../helpers/assert.ts";
import { contractSchemas } from "../../packages/contracts/src/contracts.ts";
import {
  HTTP_MAX_REDIRECTS,
  HTTP_MAX_RESPONSE_BYTES,
  switchDecisionReason,
  workflowStepIssues,
  workflowStepSummary,
} from "../../packages/contracts/src/workflow-steps.ts";
import { createHttpRequestStepRunner } from "../../apps/server/src/modules/work/http-request-step.ts";
import { createMessageSendStepRunner } from "../../apps/server/src/modules/work/message-send-step.ts";
import { untilWaitDispatch } from "../../apps/server/src/modules/workflow-adapter/bakery-postgres-store.ts";
import type {
  EngineStepRequest,
  EngineStepRunner,
} from "../../apps/server/src/modules/workflow-adapter/engine-steps.ts";
import type { PgDatabase } from "../../apps/server/src/platform/database.ts";

const NO_DATABASE = {} as PgDatabase;
const live = () => Promise.resolve("live" as const);
const offline = () => Promise.resolve("offline" as const);

type Answer = Readonly<{
  status: number;
  headers?: Record<string, string>;
  body?: string;
}>;

const PUBLIC_DNS: Record<string, string> = {
  "api.example.com": "93.184.216.34",
  "other.example.com": "93.184.216.35",
  "inside.example.com": "10.0.0.7",
};

const lookup: LookupFunction = (hostname, _options, callback) => {
  const address = PUBLIC_DNS[hostname];
  if (address === undefined || address.startsWith("10.")) {
    callback(
      Object.assign(new Error("refused"), { code: "ADDRESS_REFUSED" }),
      "",
      0,
    );
    return;
  }
  callback(null, address, 4);
};

function fakeHttps(
  answers: (path: string, host: string) => Answer,
  dialled: string[],
  sent: Record<string, unknown>[] = [],
): typeof httpsRequest {
  return ((
    options: Record<string, unknown>,
    onResponse: (r: unknown) => void,
  ) => {
    const request = new EventEmitter() as EventEmitter & {
      end(body?: unknown): void;
    };
    request.end = () => {
      const guard = options["lookup"] as LookupFunction;
      const host = options["hostname"] as string;
      guard(host, {}, (error) => {
        if (error) {
          request.emit("error", error);
          return;
        }
        dialled.push(`${host}${options["path"]}`);
        sent.push({ ...(options["headers"] as Record<string, unknown>) });
        const answer = answers(options["path"] as string, host);
        const response = Readable.from(
          answer.body === undefined ? [] : [Buffer.from(answer.body)],
        ) as Readable & Record<string, unknown>;
        response["statusCode"] = answer.status;
        response["statusMessage"] = "";
        response["headers"] = answer.headers ?? {};
        response["complete"] = true;
        onResponse(response);
      });
    };
    return request;
  }) as unknown as typeof httpsRequest;
}

function step(action: string, input: unknown): EngineStepRequest {
  return {
    organizationId: "00000000-0000-4000-8000-0000000000aa",
    runId: "00000000-0000-4000-8000-0000000000bb",
    taskId: "00000000-0000-4000-8000-0000000000cc",
    repositoryId: null,
    requestedBy: "00000000-0000-4000-8000-0000000000dd",
    traceId: "trace",
    stepKey: "call_api",
    iteration: 0,
    action,
    input,
  };
}

function httpRunner(answers: (path: string, host: string) => Answer) {
  const dialled: string[] = [];
  const sent: Record<string, unknown>[] = [];
  const runner = createHttpRequestStepRunner({
    database: NO_DATABASE,
    environmentOf: live,
    lookup,
    request: fakeHttps(answers, dialled, sent),
  });
  return { runner, dialled, sent };
}

function silentHttps(): typeof httpsRequest {
  return ((options: Record<string, unknown>) => {
    const request = new EventEmitter() as EventEmitter & {
      end(body?: unknown): void;
    };
    request.end = () => {
      const signal = options["signal"] as AbortSignal;
      signal.addEventListener("abort", () =>
        request.emit(
          "error",
          Object.assign(new Error("aborted"), { name: "AbortError" }),
        ));
    };
    return request;
  }) as unknown as typeof httpsRequest;
}

test("an HTTP request step keeps credentials on its own origin and drops them on a redirect elsewhere", async () => {
  const secret = {
    authorization: "Bearer step-secret",
    "x-api-key": "key-secret",
    accept: "application/json",
  };
  const moved = httpRunner((path, host) =>
    host === "api.example.com" && path === "/start"
      ? { status: 302, headers: { location: "/next" } }
      : host === "api.example.com"
      ? { status: 302, headers: { location: "https://other.example.com/x" } }
      : { status: 200 }
  );
  const result = await moved.runner.run(
    step("http.request", {
      url: "https://api.example.com/start",
      headers: secret,
    }),
  );
  assert(result.kind === "completed");
  assertEquals(moved.dialled, [
    "api.example.com/start",
    "api.example.com/next",
    "other.example.com/x",
  ]);
  assertEquals(moved.sent[0], secret);
  assertEquals(moved.sent[1], secret);
  assertEquals(moved.sent[2], { accept: "application/json" });
});

test("an HTTP request step drops the body headers when a redirect turns a POST into a GET", async () => {
  const moved = httpRunner((path) =>
    path === "/form"
      ? { status: 303, headers: { location: "/done" } }
      : { status: 200 }
  );
  const result = await moved.runner.run(
    step("http.request", {
      method: "POST",
      url: "https://api.example.com/form",
      headers: { "content-type": "application/json" },
      body: "{}",
    }),
  );
  assert(result.kind === "completed");
  assertEquals(moved.sent[0]?.["content-type"], "application/json");
  assertEquals(moved.sent[1], {});
});

test("an HTTP request step refuses a redirect to a plain http address", async () => {
  const downgraded = httpRunner((path) =>
    path === "/start"
      ? { status: 301, headers: { location: "http://api.example.com/x" } }
      : { status: 200 }
  );
  const result = await downgraded.runner.run(
    step("http.request", { url: "https://api.example.com/start" }),
  );
  assertEquals(
    result.kind === "failed" && result.code,
    "HTTP_REQUEST_ADDRESS_REFUSED",
  );
  assertEquals(downgraded.dialled, ["api.example.com/start"]);
});

test("an HTTP request step stops waiting when the address does not answer in time", async () => {
  const runner = createHttpRequestStepRunner({
    database: NO_DATABASE,
    environmentOf: live,
    lookup,
    request: silentHttps(),
  });
  const started = Date.now();
  const awake = setInterval(() => undefined, 100);
  const result = await runner.run(
    step("http.request", { url: "https://api.example.com/", timeoutMs: 1000 }),
  ).finally(() => clearInterval(awake));
  assertEquals(
    result.kind === "failed" && result.code,
    "HTTP_REQUEST_TIMED_OUT",
  );
  assert(Date.now() - started < 5000);
});

test("an HTTP request step returns the answer, parsed when it is JSON", async () => {
  const { runner } = httpRunner(() => ({
    status: 200,
    headers: { "content-type": "application/json" },
    body: '{"deployed":true}',
  }));
  const result = await runner.run(
    step("http.request", { url: "https://api.example.com/status" }),
  );
  assert(result.kind === "completed");
  assertEquals(result.output, {
    status: 200,
    ok: true,
    url: "https://api.example.com/status",
    redirects: 0,
    contentType: "application/json",
    body: '{"deployed":true}',
    truncated: false,
    json: { deployed: true },
  });
  assert(contractSchemas.HttpRequestOutput.safeParse(result.output).success);
});

test("an HTTP request step refuses an address that resolves inside the network", async () => {
  const { runner, dialled } = httpRunner(() => ({ status: 200 }));
  const result = await runner.run(
    step("http.request", { url: "https://inside.example.com/" }),
  );
  assertEquals(
    result.kind === "failed" && result.code,
    "HTTP_REQUEST_ADDRESS_REFUSED",
  );
  assertEquals(dialled, []);
  const literal = await runner.run(
    step("http.request", { url: "https://127.0.0.1/" }),
  );
  assertEquals(
    literal.kind === "failed" && literal.code,
    "HTTP_REQUEST_ADDRESS_REFUSED",
  );
});

test("an HTTP request step checks every redirect hop and caps how many it follows", async () => {
  const inward = httpRunner((path) =>
    path === "/start"
      ? { status: 302, headers: { location: "https://inside.example.com/x" } }
      : { status: 200 }
  );
  const refused = await inward.runner.run(
    step("http.request", { url: "https://api.example.com/start" }),
  );
  assertEquals(
    refused.kind === "failed" && refused.code,
    "HTTP_REQUEST_ADDRESS_REFUSED",
  );
  assertEquals(inward.dialled, ["api.example.com/start"]);

  const looping = httpRunner((path) => ({
    status: 307,
    headers: { location: `${path}x` },
  }));
  const capped = await looping.runner.run(
    step("http.request", { url: "https://api.example.com/" }),
  );
  assertEquals(
    capped.kind === "failed" && capped.code,
    "HTTP_REQUEST_TOO_MANY_REDIRECTS",
  );
  assertEquals(looping.dialled.length, HTTP_MAX_REDIRECTS + 1);

  const moved = httpRunner((path, host) =>
    host === "api.example.com"
      ? { status: 301, headers: { location: "https://other.example.com/new" } }
      : { status: 200, body: path }
  );
  const followed = await moved.runner.run(
    step("http.request", { url: "https://api.example.com/old" }),
  );
  assert(followed.kind === "completed");
  assertEquals((followed.output as { redirects: number }).redirects, 1);
  assertEquals(
    (followed.output as { url: string }).url,
    "https://other.example.com/new",
  );
});

test("an HTTP request step keeps at most the response cap and says it cut the rest", async () => {
  const { runner } = httpRunner(() => ({
    status: 200,
    headers: { "content-type": "application/json" },
    body: "a".repeat(HTTP_MAX_RESPONSE_BYTES + 10),
  }));
  const result = await runner.run(
    step("http.request", { url: "https://api.example.com/big" }),
  );
  assert(result.kind === "completed");
  const output = result.output as { body: string; truncated: boolean };
  assertEquals(output.body.length, HTTP_MAX_RESPONSE_BYTES);
  assertEquals(output.truncated, true);
  assertEquals("json" in output, false);
});

test("HTTP and message steps refuse to run in an offline run", async () => {
  const http = createHttpRequestStepRunner({
    database: NO_DATABASE,
    environmentOf: offline,
    lookup,
  });
  const result = await http.run(
    step("http.request", { url: "https://api.example.com/" }),
  );
  assertEquals(result.kind === "failed" && result.code, "STEP_RUN_OFFLINE");
  let called = false;
  const message = createMessageSendStepRunner({
    database: NO_DATABASE,
    environmentOf: offline,
    toolCall: {
      handles: () => true,
      run: () => {
        called = true;
        return Promise.resolve({ kind: "completed", output: {} });
      },
    },
  });
  const sent = await message.run(step("message.send", MESSAGE));
  assertEquals(sent.kind === "failed" && sent.code, "STEP_RUN_OFFLINE");
  assertEquals(called, false);
});

const MESSAGE = {
  connectionId: "00000000-0000-4000-8000-000000000001",
  resourceId: "00000000-0000-4000-8000-000000000002",
  channel: "C024BE91L",
  text: "Deployed",
};

test("a send message step posts through the integration connection as a tool call", async () => {
  const seen: EngineStepRequest[] = [];
  const toolCall: EngineStepRunner = {
    handles: (action) => action === "tool.call",
    run: (request) => {
      seen.push(request);
      return Promise.resolve({
        kind: "completed",
        output: {
          accepted: true,
          operation: "slack.message.post",
          externalEffectId: "00000000-0000-4000-8000-0000000000ee",
          result: null,
        },
      });
    },
  };
  const runner = createMessageSendStepRunner({
    database: NO_DATABASE,
    environmentOf: live,
    toolCall,
  });
  const result = await runner.run(step("message.send", MESSAGE));
  assertEquals(
    seen.map(({ action, input, stepKey }) => ({ action, input, stepKey })),
    [{
      action: "tool.call",
      stepKey: "call_api",
      input: {
        connectionId: MESSAGE.connectionId,
        tool: "slack.message.post",
        toolVersion: 1,
        resourceId: MESSAGE.resourceId,
        arguments: { channel: "C024BE91L", text: "Deployed" },
      },
    }],
  );
  assert(result.kind === "completed");
  assertEquals(result.output, {
    channel: "C024BE91L",
    operation: "slack.message.post",
    externalEffectId: "00000000-0000-4000-8000-0000000000ee",
  });
});

test("the HTTP output contract bounds redirects by the runner's cap", () => {
  const output = {
    status: 200,
    ok: true,
    url: "https://api.example.com/",
    body: "",
    truncated: false,
  };
  const schema = contractSchemas.HttpRequestOutput;
  assert(
    schema.safeParse({ ...output, redirects: HTTP_MAX_REDIRECTS }).success,
  );
  assert(
    !schema.safeParse({ ...output, redirects: HTTP_MAX_REDIRECTS + 1 }).success,
  );
});

test("each new step reads as a plain sentence and names missing settings", () => {
  assertEquals(
    workflowStepSummary("http.request", {
      method: "POST",
      url: "https://api.example.com/hook",
    }),
    workflowStepSummary("http.request", {
      method: "POST",
      url: "https://api.example.com/hook",
    }),
  );
  for (const action of ["http.request", "message.send", "document.write"]) {
    const sentence = workflowStepSummary(action, {});
    assert(/^[A-Z].*\.$/.test(sentence), sentence);
  }
  const issues = workflowStepIssues({
    steps: [
      { id: "call_api", uses: "http.request", with: {} },
      {
        id: "pick",
        switch: {
          cases: [{
            id: "prod",
            when: "true",
            steps: [{
              id: "notes",
              uses: "document.write",
              with: { title: "Notes" },
            }],
          }],
        },
      },
    ],
  });
  assertEquals(issues.map(({ path, message }) => ({ path, message })), [
    {
      path: ["steps", 0, "with", "url"],
      message: "The HTTP request step is missing the address.",
    },
    {
      path: ["steps", 1, "switch", "cases", 0, "steps", 0, "with", "content"],
      message: issues[1]!.message,
    },
  ]);
  assert(/missing/.test(issues[1]!.message), issues[1]!.message);
});

test("a switch decision says which case ran and why", () => {
  assertEquals(
    switchDecisionReason("prod", '$input.target == "prod"'),
    'Case prod matched because input.target == "prod" held.',
  );
  assertEquals(
    switchDecisionReason("default", null),
    "No case matched, so the default path ran.",
  );
});

test("a wait until a date sleeps only what is left and refuses past the ceiling", () => {
  const planned = {
    kind: "wait" as const,
    key: "pause",
    id: "pause",
    iterationPath: [],
    wait: {
      kind: "duration" as const,
      durationMs: 86_400_000,
      until: "2026-12-25T09:00:00.000Z",
    },
  };
  const now = Date.parse("2026-12-25T08:00:00.000Z");
  assertEquals(untilWaitDispatch(planned, now)?.wait, {
    kind: "duration",
    durationMs: 3_600_000,
    until: "2026-12-25T09:00:00.000Z",
  });
  assertEquals(
    untilWaitDispatch(planned, Date.parse("2026-12-26T00:00:00Z"))?.wait,
    { ...planned.wait, durationMs: 0 },
  );
  assertEquals(
    untilWaitDispatch(planned, Date.parse("2026-12-20T00:00:00Z")),
    undefined,
  );
});
