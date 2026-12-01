import type { Page, Request } from "@playwright/test";
import {
  MOCK_ORGANIZATION_ID,
  mockAuthenticatedSession,
} from "./mock-session.ts";

const STAMP = "2026-11-20T09:00:00.000Z";
const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

export type FixtureRule = {
  rule: string;
  label: string;
  help: string;
  unit: "seconds" | "records" | null;
  enabled: boolean;
  threshold: number | null;
  defaultThreshold: number | null;
  maxThreshold: number | null;
  firing: number;
  version: number;
  updatedAt: string | null;
};

export type FixtureChannel = {
  id: string;
  kind: "webhook";
  name: string;
  enabled: boolean;
  settings: { address: string };
  signingSecretCreatedAt: string;
  state: "working" | "not_tested_yet" | "failing" | "off";
  lastAnswerAt: string | null;
  lastAnswerOk: boolean | null;
  lastAnswerReason: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
};

export type FixtureEvent = {
  id: string;
  kind: "fired" | "resolved" | "test";
  rule: string | null;
  subject: string | null;
  text: string;
  occurredAt: string;
  channelsOk: number;
  channelsFailed: number;
};

export type FixtureFiring = {
  rule: string;
  subject: string;
  text: string;
  firedAt: string;
};

const RULES: readonly Omit<
  FixtureRule,
  "firing" | "version" | "updatedAt" | "enabled" | "threshold"
>[] = [
  {
    rule: "service_down",
    label: "Service down",
    help: "Events are not being delivered.",
    unit: "seconds",
    defaultThreshold: 300,
    maxThreshold: 86_400,
  },
  {
    rule: "worker_lost",
    label: "Worker lost",
    help: "A machine that took work has stopped reporting.",
    unit: "seconds",
    defaultThreshold: 300,
    maxThreshold: 86_400,
  },
  {
    rule: "queue_age",
    label: "Work is waiting too long",
    help: "The oldest job ready to run has waited longer than the limit.",
    unit: "seconds",
    defaultThreshold: 900,
    maxThreshold: 604_800,
  },
  {
    rule: "route_incident",
    label: "Model route incident",
    help: "A model route has an open incident.",
    unit: null,
    defaultThreshold: null,
    maxThreshold: null,
  },
  {
    rule: "export_loss",
    label: "Telemetry is being lost",
    help: "A telemetry destination dropped records since the last check.",
    unit: "records",
    defaultThreshold: 1,
    maxThreshold: 1_000_000,
  },
];

export const alertRule = (
  rule: string,
  patch: Partial<FixtureRule> = {},
): FixtureRule => {
  const base = RULES.find((entry) => entry.rule === rule);
  if (base === undefined) throw new Error(`no rule ${rule}`);
  return {
    ...base,
    enabled: true,
    threshold: base.defaultThreshold,
    firing: 0,
    version: 1,
    updatedAt: null,
    ...patch,
  };
};

export const alertChannel = (
  n: number,
  patch: Partial<FixtureChannel> = {},
): FixtureChannel => ({
  id: uuid(7000 + n),
  kind: "webhook",
  name: `Channel ${n}`,
  enabled: true,
  settings: { address: `https://hooks.example.com/bakery-${n}` },
  signingSecretCreatedAt: STAMP,
  state: "working",
  lastAnswerAt: STAMP,
  lastAnswerOk: true,
  lastAnswerReason: null,
  createdAt: STAMP,
  updatedAt: STAMP,
  version: 1,
  ...patch,
});

export type AlertsOptions = {
  rules?: FixtureRule[];
  channels?: FixtureChannel[];
  events?: FixtureEvent[];
  firing?: FixtureFiring[];
  pageSize?: number;
  testResult?: Record<string, unknown>;
  createProblem?: { status: number; code: string; reason?: string };
  ruleConflictOnce?: boolean;
};

const problemBody = (status: number, code: string, extra = {}) => ({
  type: `https://bakery.example/problems/${code.toLowerCase()}`,
  title: code,
  status,
  detail: code,
  code,
  requestId: "00000000-0000-4000-8000-0000000000e1",
  traceId: "00000000-0000-4000-8000-0000000000e2",
  retryable: false,
  ...extra,
});

export async function stubAlertRules(page: Page, rules: FixtureRule[]) {
  await page.route(
    (url) => url.pathname === "/v1/installation/alert-rules",
    (route) =>
      route.request().method() === "GET"
        ? route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ rules }),
        })
        : route.fallback(),
  );
}

export async function alertsFixture(page: Page, options: AlertsOptions = {}) {
  await mockAuthenticatedSession(page);
  await page.route(
    `**/v1/organizations/${MOCK_ORGANIZATION_ID}/effective-access`,
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          organizationId: MOCK_ORGANIZATION_ID,
          role: "admin",
          capabilities: [],
        }),
      }),
  );
  const rules = options.rules ?? RULES.map((entry) => alertRule(entry.rule));
  const channels = options.channels ?? [];
  const events = options.events ?? [];
  const firing = options.firing ?? [];
  let conflictOnce = options.ruleConflictOnce ?? false;
  const seen = {
    ruleUpdates: [] as {
      body: Record<string, unknown>;
      ifMatch: string | null;
    }[],
    channelCreates: [] as Record<string, unknown>[],
    channelUpdates: [] as { id: string; body: Record<string, unknown> }[],
    channelRemoves: [] as string[],
    tests: [] as string[],
    rotations: [] as string[],
    eventReads: [] as string[],
  };
  const json = (body: unknown, status = 200) => ({
    status,
    contentType: status >= 400
      ? "application/problem+json"
      : "application/json",
    body: JSON.stringify(body),
  });
  const secretFor = (n: number) => `bkr_whsec_test_secret_${n}`;

  await page.route(
    (url) => url.pathname === "/v1/installation/alert-rules",
    (route) => {
      const request = route.request();
      if (request.method() === "GET") {
        return route.fulfill(json({ rules }));
      }
      const body = request.postDataJSON() as Record<string, unknown>;
      seen.ruleUpdates.push({
        body,
        ifMatch: request.headers()["if-match"] ?? null,
      });
      if (conflictOnce) {
        conflictOnce = false;
        const at = rules.findIndex((entry) => entry.rule === body.rule);
        rules[at] = { ...rules[at], version: rules[at].version + 1 };
        return route.fulfill(
          json(problemBody(412, "PRECONDITION_FAILED"), 412),
        );
      }
      const at = rules.findIndex((entry) => entry.rule === body.rule);
      rules[at] = {
        ...rules[at],
        ...(body.enabled === undefined
          ? {}
          : { enabled: Boolean(body.enabled) }),
        ...(typeof body.threshold === "number"
          ? { threshold: body.threshold }
          : {}),
        version: rules[at].version + 1,
      };
      return route.fulfill(json(rules[at]));
    },
  );
  await page.route(
    (url) => url.pathname === "/v1/installation/alerts",
    (route) => {
      const request: Request = route.request();
      seen.eventReads.push(request.url());
      const query = new URL(request.url()).searchParams;
      const limit = Number(query.get("limit") ?? options.pageSize ?? 25);
      const from = Number(query.get("cursor") ?? 0);
      const slice = events.slice(from, from + limit);
      return route.fulfill(json({
        firing: from === 0 ? firing : [],
        events: slice,
        nextCursor: from + limit < events.length ? String(from + limit) : null,
      }));
    },
  );
  await page.route(
    (url) => url.pathname === "/v1/installation/alert-channels",
    (route) => {
      const request = route.request();
      if (request.method() === "GET") {
        return route.fulfill(json({ channels }));
      }
      const body = request.postDataJSON() as Record<string, unknown>;
      seen.channelCreates.push(body);
      if (options.createProblem !== undefined) {
        const problem = options.createProblem;
        return route.fulfill(
          json(
            problemBody(
              problem.status,
              problem.code,
              problem.reason === undefined ? {} : { reason: problem.reason },
            ),
            problem.status,
          ),
        );
      }
      const made = alertChannel(channels.length + 20, {
        name: String(body.name),
        settings: body.values as { address: string },
        state: "not_tested_yet",
        lastAnswerAt: null,
        lastAnswerOk: null,
      });
      channels.push(made);
      return route.fulfill(
        json({ channel: made, signingSecret: secretFor(channels.length) }, 201),
      );
    },
  );
  await page.route(
    /\/v1\/installation\/alert-channels\/[^/]+(\/tests|\/secret-rotations)?$/,
    (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname.split("/");
      const last = path[path.length - 1];
      const id = last === "tests" || last === "secret-rotations"
        ? path[path.length - 2]
        : last;
      const at = channels.findIndex((entry) => entry.id === id);
      if (last === "tests") {
        seen.tests.push(id);
        return route.fulfill(json(
          options.testResult ??
            { ok: true, status: 200, reason: null, answer: null, tookMs: 61 },
        ));
      }
      if (last === "secret-rotations") {
        seen.rotations.push(id);
        channels[at] = { ...channels[at], version: channels[at].version + 1 };
        return route.fulfill(json({
          channel: channels[at],
          signingSecret: `bkr_whsec_rotated_${seen.rotations.length}`,
        }, 201));
      }
      if (request.method() === "DELETE") {
        seen.channelRemoves.push(id);
        channels.splice(at, 1);
        return route.fulfill({ status: 204 });
      }
      const body = request.postDataJSON() as Record<string, unknown>;
      seen.channelUpdates.push({ id, body });
      channels[at] = {
        ...channels[at],
        ...(body.name === undefined ? {} : { name: String(body.name) }),
        ...(body.enabled === undefined ? {} : {
          enabled: Boolean(body.enabled),
          state: body.enabled ? "working" : "off",
        }),
        ...(body.values === undefined
          ? {}
          : { settings: body.values as { address: string } }),
        version: channels[at].version + 1,
      };
      return route.fulfill(json(channels[at]));
    },
  );
  return { seen, rules, channels, events, firing };
}
