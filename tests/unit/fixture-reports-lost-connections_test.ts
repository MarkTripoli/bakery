import { EventEmitter } from "node:events";
import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { reportLostConnections } from "../helpers/lost-connections.ts";

test("a dropped database connection is reported, not thrown over the test's own error", () => {
  const pool = new EventEmitter();
  reportLostConnections(pool);
  const client = new EventEmitter();
  pool.emit("connect", client);
  const reported: string[] = [];
  const original = console.error;
  console.error = (line: string) => reported.push(line);
  try {
    client.emit("error", new Error("checked out"));
    pool.emit("error", new Error("idle"));
  } finally {
    console.error = original;
  }
  assertEquals(reported, [
    "fixture database connection lost: checked out",
    "fixture database connection lost: idle",
  ]);
});
