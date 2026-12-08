import type { EventEmitter } from "node:events";

export function reportLostConnections(pool: EventEmitter): void {
  const report = (error: Error) =>
    console.error(`fixture database connection lost: ${error.message}`);
  pool.on("error", report);
  pool.on("connect", (client: EventEmitter) => client.on("error", report));
}
