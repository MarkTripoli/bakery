import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  readStepTranscriptLink,
  withTranscriptLink,
} from "../../apps/server/src/modules/execution/step-transcript.ts";

type Rows = Readonly<{
  sessions: readonly { id: string }[];
  streams: readonly { id: string }[];
}>;

function transactionOver(rows: Rows) {
  const asked: unknown[][] = [];
  return {
    asked,
    transaction: {
      query: (sql: string, params: unknown[]) => {
        asked.push(params);
        return Promise.resolve({
          rows: sql.includes("bakery.agent_sessions")
            ? rows.sessions
            : rows.streams,
        });
      },
    } as never,
  };
}

const fault = {
  code: "CLAUDE_HARNESS_NO_CHANGES",
  detail: "The agent finished without changing any file. Read its transcript.",
  retryable: false,
};

test("a failed step links the agent session and output it recorded (#2302)", async () => {
  const { asked, transaction } = transactionOver({
    sessions: [{ id: "session-1" }],
    streams: [{ id: "stream-1" }, { id: "stream-2" }],
  });
  const link = await readStepTranscriptLink(transaction, "org-a", "step-a");
  assertEquals(link, {
    sessionId: "session-1",
    outputStreamIds: ["stream-1", "stream-2"],
  });
  assertEquals(asked, [["org-a", "step-a"], ["org-a", "step-a"]]);
  assertEquals(withTranscriptLink(fault, link), {
    ...fault,
    transcript: {
      sessionId: "session-1",
      outputStreamIds: ["stream-1", "stream-2"],
    },
  });
});

test("a failed step with only raw output still links that output (#2302)", async () => {
  const { transaction } = transactionOver({
    sessions: [],
    streams: [{ id: "stream-1" }],
  });
  assertEquals(
    await readStepTranscriptLink(transaction, "org-a", "step-a"),
    { sessionId: null, outputStreamIds: ["stream-1"] },
  );
});

test("a failed step that recorded nothing keeps its fault as it was (#2302)", async () => {
  const { transaction } = transactionOver({ sessions: [], streams: [] });
  const link = await readStepTranscriptLink(transaction, "org-a", "step-a");
  assertEquals(link, null);
  assertEquals(withTranscriptLink(fault, link), fault);
});

test("a fault that is not a record is never rewritten (#2302)", () => {
  const link = { sessionId: "session-1", outputStreamIds: [] };
  assertEquals(withTranscriptLink(undefined, link), undefined);
  assertEquals(withTranscriptLink(null, link), null);
  assertEquals(withTranscriptLink("WORKER_FAILED", link), "WORKER_FAILED");
  assertEquals(withTranscriptLink(["a"], link), ["a"]);
});
