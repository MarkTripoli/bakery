import { EventEmitter } from "node:events";
import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { openPgDatabase } from "../../packages/persistence/src/postgres.ts";

test("a pool survives an idle client cut off by a database shutdown", async () => {
  const pool = openPgDatabase("postgres://nobody@127.0.0.1:1/none", 1);
  try {
    const shutdown = Object.assign(
      new Error("terminating connection due to administrator command"),
      { code: "57P01" },
    );
    assertEquals(pool.emit("error", shutdown), true);
  } finally {
    await pool.end();
  }
});

test("a checked-out client survives a database shutdown mid-transaction", async () => {
  const pool = openPgDatabase("postgres://nobody@127.0.0.1:1/none", 1);
  try {
    const client = new EventEmitter();
    pool.emit("connect", client);
    const shutdown = Object.assign(
      new Error("terminating connection due to administrator command"),
      { code: "57P01" },
    );
    assertEquals(client.emit("error", shutdown), true);
  } finally {
    await pool.end();
  }
});
