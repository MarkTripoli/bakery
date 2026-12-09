import { test } from "node:test";
import {
  onlineManager,
  QueryClient,
  QueryObserver,
} from "../../apps/web/node_modules/@tanstack/react-query/build/modern/index.js";
import { assertEquals } from "../helpers/assert.ts";
import { checkHostsPendingOf } from "../../apps/web/src/pages/task-delivery/check-hosts-pending.ts";

const settled = { isLoading: false };
const loading = { isLoading: true };

test("a read that is still fetching holds the host lines back", () => {
  const reads = { repositoryId: "r1", task: settled, repository: settled };
  assertEquals(checkHostsPendingOf({ ...reads, hosts: loading }), true);
  assertEquals(
    checkHostsPendingOf({ ...reads, hosts: settled, repository: loading }),
    true,
  );
  assertEquals(
    checkHostsPendingOf({
      ...reads,
      repositoryId: null,
      task: loading,
      hosts: settled,
    }),
    true,
  );
  assertEquals(checkHostsPendingOf({ ...reads, hosts: settled }), false);
});

test("a read that a lost connection paused does not hold the lines back", async () => {
  const client = new QueryClient();
  onlineManager.setOnline(false);
  try {
    const observer = new QueryObserver(client, {
      queryKey: ["paused"],
      queryFn: () => Promise.resolve("never"),
      retry: false,
    });
    const unsubscribe = observer.subscribe(() => {});
    await Promise.resolve();
    const result = observer.getCurrentResult();
    assertEquals(result.isPending, true);
    assertEquals(result.fetchStatus, "paused");
    assertEquals(result.isLoading, false);
    assertEquals(
      checkHostsPendingOf({
        repositoryId: null,
        task: result,
        repository: result,
        hosts: result,
      }),
      false,
    );
    assertEquals(
      checkHostsPendingOf({
        repositoryId: "r1",
        task: result,
        repository: result,
        hosts: result,
      }),
      false,
    );
    unsubscribe();
  } finally {
    onlineManager.setOnline(true);
    client.clear();
  }
});

test("a read that failed is settled", async () => {
  const client = new QueryClient();
  const observer = new QueryObserver(client, {
    queryKey: ["failed"],
    queryFn: () => Promise.reject(new Error("down")),
    retry: false,
  });
  const unsubscribe = observer.subscribe(() => {});
  await observer.refetch().catch(() => {});
  const result = observer.getCurrentResult();
  assertEquals(result.isError, true);
  assertEquals(
    checkHostsPendingOf({
      repositoryId: "r1",
      task: result,
      repository: result,
      hosts: result,
    }),
    false,
  );
  unsubscribe();
  client.clear();
});
