import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  type CatalogActionName,
  contractSchemas,
} from "../../packages/contracts/src/contracts.ts";
import {
  createApiRouter,
  installProblemErrorReporter,
} from "../../packages/contracts/src/http.ts";
import {
  ActionRegistry,
  HttpMethod,
} from "../../packages/contracts/src/action-registry.ts";

function stalledRouter(deadlineMs: number, started: () => void = () => {}) {
  const release = Promise.withResolvers<never>();
  const registry = new ActionRegistry().register({
    name: "health.stall" as CatalogActionName,
    method: HttpMethod.Get,
    path: "/v1/stall",
    input: contractSchemas.CursorQuery,
    output: contractSchemas.NoContent,
    policy: { type: "query", access: "Public" },
    handler: () => {
      started();
      return release.promise;
    },
  });
  return createApiRouter({
    publicBaseUrl: "http://localhost:8788",
    registry,
    deadlineMs,
  });
}

async function observed(
  run: () => Promise<Response>,
): Promise<{ response: Response; logged: string[]; reported: number }> {
  const logged: string[] = [];
  let reported = 0;
  const original = console.error;
  console.error = (line: unknown) => void logged.push(String(line));
  const restore = installProblemErrorReporter(() => void reported++);
  try {
    return { response: await run(), logged, reported };
  } finally {
    restore();
    console.error = original;
  }
}

test("a read the caller cancels ends as 499 and reports no problem", async () => {
  const caller = new AbortController();
  const router = stalledRouter(60_000, () => caller.abort());
  const { response, logged, reported } = await observed(() =>
    Promise.resolve(
      router.request(
        new Request("http://localhost/v1/stall", { signal: caller.signal }),
      ),
    )
  );
  assertEquals(response.status, 499);
  assertEquals(await response.text(), "");
  assertEquals(logged, []);
  assertEquals(reported, 0);
});

test("a read cancelled before routing ends as 499 without running", async () => {
  let runs = 0;
  const router = stalledRouter(60_000, () => runs++);
  const { response, logged } = await observed(() =>
    Promise.resolve(
      router.request(
        new Request("http://localhost/v1/stall", {
          signal: AbortSignal.abort(),
        }),
      ),
    )
  );
  assertEquals(response.status, 499);
  assertEquals(logged, []);
  assertEquals(runs, 0);
});

test("a read that outlives the deadline is still a logged timeout", async () => {
  const router = stalledRouter(5);
  const { response, logged, reported } = await observed(() =>
    Promise.resolve(router.request("http://localhost/v1/stall"))
  );
  assertEquals(response.status, 504);
  assertEquals((await response.json()).code, "DEPENDENCY_TIMEOUT");
  assertEquals(logged.length, 1);
  assertEquals(reported, 1);
});
