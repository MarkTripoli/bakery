import { Buffer } from "node:buffer";
import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import type { WorkerInputRange } from "@bakery/contracts/worker-input-read";
import {
  LARGE_INPUT_TOOL_NAME,
  offersLargeInputRead,
} from "../../apps/worker/src/large-inputs.ts";
import { createToolGatewayFactory } from "../../apps/worker/src/tool-gateway.ts";
import type { JobAssignment } from "../../apps/worker/src/types.ts";

const VERSION = "33333333-3333-4333-8333-333333333333";
const SESSION = "66666666-6666-4666-8666-666666666666";

test("the session gateway serves the read tool and reads with the worker's lease", async () => {
  const whole = new TextEncoder().encode("read through the gateway");
  const proofs: unknown[] = [];
  const read = (range: WorkerInputRange) => ({
    attemptId: VERSION,
    runId: VERSION,
    versionId: range.versionId,
    digest: "c".repeat(64),
    sizeBytes: whole.length,
    offset: range.offset,
    length: range.length,
    contentBase64: Buffer.from(
      whole.subarray(range.offset, range.offset + range.length),
    ).toString("base64"),
  });
  const open = createToolGatewayFactory(
    {
      effectiveTools: () => Promise.resolve({ value: { tools: [] } }),
      attemptContextRange: (
        _attemptId: string,
        proof: unknown,
        range: WorkerInputRange,
      ) => {
        proofs.push(proof);
        return Promise.resolve({ value: read(range) });
      },
    } as unknown as Parameters<typeof createToolGatewayFactory>[0],
    () =>
      Promise.resolve({
        workerSessionId: SESSION,
        workerSessionGeneration: "2",
      }),
  );
  const gateway = await open({
    attemptId: VERSION,
    leaseToken: "l".repeat(43),
    fence: "7",
    contextInputs: [
      {
        entryKind: "file",
        slot: "dataset",
        path: "dataset.txt",
        digest: "c".repeat(64),
        sizeBytes: whole.length,
        mediaType: "text/plain",
        lazy: true,
        versionId: VERSION,
      },
    ] as JobAssignment["contextInputs"],
  });
  try {
    assert(offersLargeInputRead(gateway));
    const call = async (method: string, params: unknown) => {
      const response = await fetch(gateway.url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${gateway.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      return (await response.json()).result;
    };
    const listed = await call("tools/list", {});
    assertEquals(
      listed.tools.map((tool: { name: string }) => tool.name),
      [LARGE_INPUT_TOOL_NAME],
    );
    const answered = await call("tools/call", {
      name: LARGE_INPUT_TOOL_NAME,
      arguments: { versionId: VERSION, offset: 5 },
    });
    assertEquals(
      JSON.parse(answered.content[0].text).text,
      "through the gateway",
    );
    assertEquals(proofs, [{
      leaseToken: "l".repeat(43),
      fence: "7",
      workerSessionId: SESSION,
      workerSessionGeneration: "2",
    }]);
  } finally {
    await gateway.close();
  }
});
