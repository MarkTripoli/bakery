import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  composerOpensOn,
  workflowOffer,
} from "../../apps/web/src/pages/task-run-dock/composer-mode.ts";

test("a workflow read is loading, failed, none or some", () => {
  assertEquals(workflowOffer({ failed: false, count: undefined }), "loading");
  assertEquals(workflowOffer({ failed: true, count: undefined }), "failed");
  assertEquals(workflowOffer({ failed: false, count: 0 }), "none");
  assertEquals(workflowOffer({ failed: false, count: 2 }), "some");
  assertEquals(workflowOffer({ failed: true, count: 2 }), "some");
});

test("a plain visit opens on New run only while there is a workflow to wait for or pick", () => {
  const plain = { askedToStart: false, arrivedToReply: false };
  assertEquals(composerOpensOn({ ...plain, offer: "loading" }), "run");
  assertEquals(composerOpensOn({ ...plain, offer: "some" }), "run");
  assertEquals(composerOpensOn({ ...plain, offer: "failed" }), "message");
  assertEquals(composerOpensOn({ ...plain, offer: "none" }), "message");
});

test("arriving to reply opens on the message box whatever the workflows are", () => {
  for (const offer of ["loading", "some", "failed", "none"] as const) {
    assertEquals(
      composerOpensOn({ askedToStart: false, arrivedToReply: true, offer }),
      "message",
    );
  }
});

test("asking to start a run opens on New run, where a failed or empty read gives its reason", () => {
  for (const offer of ["loading", "some", "failed", "none"] as const) {
    for (const arrivedToReply of [false, true]) {
      assertEquals(
        composerOpensOn({ askedToStart: true, arrivedToReply, offer }),
        "run",
      );
    }
  }
});
