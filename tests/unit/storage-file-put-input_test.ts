import { test } from "node:test";
import { assert, assertEquals, assertThrows } from "../helpers/assert.ts";
import {
  ActionKind,
  ActionRegistry,
  HttpMethod,
} from "../../packages/contracts/src/action-registry.ts";
import {
  ActionAccess,
  contractSchemas,
  OrganizationContextPolicy,
} from "../../packages/contracts/src/contracts.ts";
import {
  createApiRouter,
  StandardError,
} from "../../packages/contracts/src/http.ts";
import {
  parseStoragePath,
  refuseEdgeSpaceSegments,
  StorageNameError,
} from "../../apps/server/src/modules/knowledge/storage-tree.ts";
import { checkStorageFilePutInput } from "../../apps/server/src/modules/knowledge/storage-working-areas.ts";

const INLINE_LIMIT_MESSAGE =
  "content holds at most 1 MiB. Upload a larger file through blobUploads and put it with blobId.";

function issuesOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    assert(error instanceof StandardError);
    assertEquals(error.code, "UNPROCESSABLE");
    return (error.params as { issues: unknown }).issues;
  }
  throw new Error("expected a refusal");
}

test("a media type that is not type/subtype is refused with 422 before anything is written", () => {
  for (
    const bad of [
      "text/html\r\nX-Injected: 1",
      "text/html\nX: 1",
      "text",
      "text/",
      "/html",
      "text/html extra",
      " text/plain",
      "text/plain\u0000",
    ]
  ) {
    assertEquals(
      issuesOf(() =>
        checkStorageFilePutInput({ path: "/shared/a.txt", mediaType: bad })
      ),
      [{
        path: ["mediaType"],
        code: "invalid_media_type",
        message:
          "mediaType must be a media type such as text/plain or application/octet-stream.",
      }],
      JSON.stringify(bad),
    );
  }
  for (
    const good of [
      "text/plain",
      "application/vnd.api+json",
      "text/plain; charset=utf-8",
      "image/svg+xml",
    ]
  ) {
    checkStorageFilePutInput({ path: "/shared/a.txt", mediaType: good });
  }
});

test("a written path segment with a leading or trailing space is refused, not trimmed", () => {
  for (const bad of ["/shared/qa/ .txt", "/shared/qa/trail. ", "/ shared/a"]) {
    const error = assertThrows(
      () => refuseEdgeSpaceSegments(bad),
      StorageNameError,
    );
    assertEquals(error.reason, "edge_space", bad);
    assertEquals(
      issuesOf(() =>
        checkStorageFilePutInput({ path: bad, mediaType: "text/plain" })
      ),
      [{
        path: ["path"],
        code: "edge_space",
        message: "A name in path cannot start or end with a space.",
      }],
      bad,
    );
  }
  assertEquals(parseStoragePath("/shared/a b.txt").at(-1)?.name, "a b.txt");
});

test("a read path keeps trimming edge spaces, so existing names still resolve", () => {
  assertEquals(
    parseStoragePath("/shared/ briefs /a.md").map((segment) => segment.name),
    ["shared", "briefs", "a.md"],
  );
});

test("inline content over 1 MiB is a 422 that names the limit and the blob route", async () => {
  const handled: unknown[] = [];
  const registry = new ActionRegistry({
    run: (_action, context, _input, next) => next(context),
  });
  registry.register({
    name: "storageFiles.put",
    method: HttpMethod.Put,
    path: "/v1/storage/files",
    input: contractSchemas.StorageFilePut,
    output: contractSchemas.StorageEntry,
    requestMaxBytes: 2 * 1_048_576,
    policy: {
      type: ActionKind.Query,
      access: ActionAccess.Developer,
      organizationContext: OrganizationContextPolicy.None,
    },
    handler: (_context: unknown, input: unknown) => {
      handled.push(input);
      return {};
    },
  } as never);
  const router = createApiRouter({
    publicBaseUrl: "http://localhost:8788",
    registry,
  });
  const content = "A".repeat(1_400_000);
  const response = await router.fetch(
    new Request("http://localhost:8788/v1/storage/files", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        path: "/shared/qa/big.bin",
        mediaType: "application/octet-stream",
        content,
      }),
    }),
  );
  const problem = await response.json() as {
    code: string;
    issues?: { path: string[]; code: string; message: string }[];
  };
  assertEquals(response.status, 422);
  assertEquals(problem.code, "UNPROCESSABLE");
  assertEquals(problem.issues, [{
    path: ["content"],
    code: "inline_too_large",
    message: INLINE_LIMIT_MESSAGE,
  }]);
  assertEquals(handled, []);
});
