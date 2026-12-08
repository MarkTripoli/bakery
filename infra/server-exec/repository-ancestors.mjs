#!/usr/bin/env node
import { spawn } from "node:child_process";
import process from "node:process";

export const REFUSED = 64;

export function statArguments(args) {
  const [path, ...rest] = args;
  if (rest.length > 0 || path === undefined || !path.startsWith("/")) {
    return null;
  }
  const components = path.split("/");
  if (components.slice(1).some((part) => ["", ".", ".."].includes(part))) {
    return null;
  }
  const ancestors = components.slice(1).map((_, index) =>
    components.slice(0, index + 1).join("/") || "/"
  );
  return ["--format=%f:%u", "--", ...ancestors];
}

if (import.meta.main) {
  const args = statArguments(process.argv.slice(2));
  if (args === null) process.exit(REFUSED);
  const child = spawn("/usr/bin/stat", args, {
    env: {},
    stdio: ["ignore", "inherit", "ignore"],
  });
  child.on("error", () => process.exit(127));
  child.on("close", (code) => process.exit(code ?? 1));
}
