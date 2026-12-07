import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  mcpWriteFailure,
  pollVerdict,
} from "../../apps/server/src/modules/mcp/effect-port.ts";
import { McpToolCallError } from "../../apps/server/src/modules/mcp/tool-transport.ts";
import { dispatchMcpEffect } from "../../apps/server/src/modules/effects/mcp.ts";
import {
  type ExternalEffectRow,
  providerMessageOf,
} from "../../apps/server/src/modules/effects/schema.ts";

const SAID = "The provider rejected the prompt.";

test("a tool that answers with an error keeps the provider's words on the refusal (#442)", () => {
  assertEquals(mcpWriteFailure(new McpToolCallError("tool_failed", SAID)), {
    kind: "rejected",
    retryable: false,
    providerMessage: SAID,
  });
  assertEquals(mcpWriteFailure(new McpToolCallError("tool_failed")), {
    kind: "rejected",
    retryable: false,
  });
});

test("a failed poll answer keeps the provider's words (#442)", () => {
  assertEquals(pollVerdict({ state: "failed", message: `  ${SAID}  ` }), {
    status: "failed",
    failureCode: "async_poll_failed",
    providerMessage: SAID,
  });
  assertEquals(pollVerdict({ state: "failed" }), {
    status: "failed",
    failureCode: "async_poll_failed",
  });
});

test("a rejected write's outcome carries the provider's words to the ledger (#442)", async () => {
  const effect = {
    operation: "generate_clip",
    dispatchGeneration: 1,
  } as unknown as ExternalEffectRow;
  const sent = await dispatchMcpEffect({
    deadlineMs: 1_000,
    mcp: {
      admit: () => Promise.resolve({ ok: true, effectClass: "write_async" }),
      write: () =>
        Promise.resolve({
          kind: "rejected",
          retryable: false,
          providerMessage: SAID,
        }),
      confirm: () => Promise.resolve({ status: "unconfirmed" }),
    },
  }, effect);
  assertEquals(sent.outcome, {
    kind: "failed",
    failureCode: "provider_rejected",
    providerMessage: SAID,
  });
});

test("the provider's words are read back from a failed effect's result only when well formed (#442)", () => {
  assertEquals(providerMessageOf({ providerMessage: SAID }), SAID);
  assertEquals(providerMessageOf({ providerMessage: "" }), null);
  assertEquals(providerMessageOf(null), null);
  assertEquals(providerMessageOf({ providerMessage: 7 }), null);
});
