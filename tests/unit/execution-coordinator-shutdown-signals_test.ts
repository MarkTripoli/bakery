import { test } from "node:test";
import process from "node:process";
import { assertEquals } from "../helpers/assert.ts";
import { abortOnShutdownSignals } from "../../apps/server/src/modules/execution/coordination.ts";

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  test(`${signal} stops the execution coordinator through the Node process`, () => {
    const before = process.listenerCount(signal);
    const controller = new AbortController();
    const release = abortOnShutdownSignals(controller);
    assertEquals(process.listenerCount(signal), before + 1);
    process.emit(signal, signal);
    assertEquals(controller.signal.aborted, true);
    release();
    assertEquals(process.listenerCount(signal), before);
  });
}
