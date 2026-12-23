import { expect, test } from "@playwright/test";
import { runQueryOptions } from "../src/api/query.ts";

const scope = { organizationId: "org-1" } as Parameters<
  typeof runQueryOptions
>[1];
const client = {} as Parameters<typeof runQueryOptions>[0];

test("run reads leave retrying network failures to the fetch layer", () => {
  const options = runQueryOptions(client, scope, "run-1");

  expect(options.retry).toBeUndefined();
});
