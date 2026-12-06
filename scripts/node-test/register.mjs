import { register } from "node:module";

register("./resolve-hooks.mjs", import.meta.url);
await import("./deno-shim.mjs");
