import { register } from "node:module";

process.stdout._handle?.setBlocking?.(true);
register("./resolve-hooks.mjs", import.meta.url);
await import("./lane-guards.mjs");
