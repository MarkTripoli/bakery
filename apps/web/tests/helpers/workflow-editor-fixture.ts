import type { Page } from "@playwright/test";
import {
  definition,
  libraryFixture,
  type Options,
  PERSON_ORIGIN,
  uuid,
} from "./library-fixture.ts";
import { repository, repositoryBody } from "./projects-fixture.ts";

export const API = repository(1, uuid(101), "api");
export const WEB = repository(2, uuid(101), "web", {
  providerRepoId: "acme/web",
});
export const WORKFLOW = definition(10, "Release train", {
  activeVersionId: uuid(1001),
});
export const EDIT = `/library/workflows/${WORKFLOW.id}/edit`;

export type Start = Record<string, unknown>;

export type Setup = {
  readonly inputs?: Record<string, unknown>;
  readonly starts?: readonly Start[];
  readonly repositoriesStatus?: number;
  readonly inUse?: "listed" | "none";
  readonly spendLimits?: boolean;
};

export const json = (body: unknown, status = 200) => ({
  status,
  contentType: status < 400 ? "application/json" : "application/problem+json",
  body: JSON.stringify(body),
});

export async function installWorkflowEditor(page: Page, setup: Setup = {}) {
  const workflow = setup.inUse === "none"
    ? { ...WORKFLOW, activeVersionId: null }
    : { ...WORKFLOW };
  const options: Options = {
    workflows: [workflow],
    versions: [{
      id: uuid(1001),
      workflowId: WORKFLOW.id,
      revision: 1,
      status: "published",
      steps: [{ id: "brief", uses: "task.brief" }],
    }, {
      id: uuid(1002),
      workflowId: WORKFLOW.id,
      revision: 2,
      status: "draft",
      steps: [{ id: "brief", uses: "task.brief" }],
    }],
  };
  const seen = await libraryFixture(page, options);
  await page.route(
    (url) => url.pathname === "/v1/spend-settings",
    (route) =>
      route.fulfill(
        json({ enforceLimits: setup.spendLimits ?? true, version: 1 }),
      ),
  );
  const server = {
    starts: [...(setup.starts ?? [])] as Start[],
    version: 1,
    saves: [] as (Start[] | undefined)[],
    repositoriesStatus: setup.repositoriesStatus ?? 200,
    status: "draft",
    id: uuid(1002),
    revision: 2,
    older: [] as unknown[],
    publishes: 0,
    activations: seen.activations,
  };
  const draft = () => ({
    id: server.id,
    workflowId: WORKFLOW.id,
    revision: server.revision,
    sourceYaml: "",
    normalizedSpec: {
      inputs: setup.inputs ?? {},
      steps: [{ id: "brief", uses: "task.brief" }],
    },
    ...PERSON_ORIGIN,
    digest: String(server.version).padStart(2, "0").repeat(32),
    status: server.status,
    createdBy: uuid(1),
    createdAt: "2026-02-02T10:00:00.000Z",
    updatedAt: "2026-02-02T10:00:00.000Z",
    version: server.version,
    starts: server.starts,
  });
  await page.route(
    (url) => url.pathname === `/v1/workflows/${WORKFLOW.id}/versions`,
    (route) => {
      if (route.request().method() === "POST") {
        server.older = [draft()];
        server.id = uuid(1003);
        server.revision = 3;
        server.status = "draft";
        server.version = 1;
        return route.fulfill(json(draft(), 201));
      }
      return route.fulfill(json({
        items: setup.inUse === "listed"
          ? [draft(), {
            ...draft(),
            id: uuid(1001),
            revision: 1,
            status: "published",
            starts: [],
          }]
          : [draft(), ...server.older],
        nextCursor: null,
      }));
    },
  );
  await page.route(
    (url) =>
      url.pathname === `/v1/workflows/${WORKFLOW.id}/versions/${server.id}`,
    async (route) => {
      const sent = route.request().postDataJSON() as { starts?: Start[] };
      server.saves.push(sent.starts);
      server.starts = sent.starts ?? server.starts;
      server.version += 1;
      await route.fulfill(json(draft()));
    },
  );
  await page.route(
    (url) => url.pathname === "/v1/repositories",
    (route) =>
      server.repositoriesStatus === 200
        ? route.fulfill(
          json({ items: [API, WEB].map(repositoryBody), nextCursor: null }),
        )
        : route.fulfill(
          json({
            type: "about:blank",
            title: "x",
            status: server.repositoriesStatus,
            code: "INTERNAL_ERROR",
          }, server.repositoriesStatus),
        ),
  );
  await page.route(
    (url) => url.pathname.endsWith("/publish"),
    (route) => {
      server.publishes += 1;
      if (server.status !== "draft") {
        return route.fulfill(
          json({
            type: "about:blank",
            title: "x",
            status: 409,
            code: "STATE_CONFLICT",
          }, 409),
        );
      }
      server.status = "published";
      server.version += 1;
      return route.fulfill(json(draft()));
    },
  );
  return server;
}
