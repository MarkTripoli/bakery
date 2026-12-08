#!/usr/bin/env node
import { spawn } from "node:child_process";
import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const REFUSED = 64;
export const UNAVAILABLE = 70;

const CHECK_DIRECTORY = /^bakery-plugin-check-[A-Za-z0-9]{6}$/;
const here = dirname(fileURLToPath(import.meta.url));
const boundary = join(here, "..", "exec-boundary", "launch.sh");

export function isCheckDirectory(path) {
  return typeof path === "string" && path.startsWith("/") &&
    CHECK_DIRECTORY.test(basename(path)) &&
    path.slice(1).split("/").every((part) => !["", ".", ".."].includes(part));
}

export function typecheckArguments(directory, compiler) {
  return [
    "--exec",
    compiler,
    "--ro",
    dirname(compiler),
    "--ro",
    directory,
    "--no-net",
    "--proc",
    "--cwd",
    directory,
    "--env",
    "HOME",
    "--env",
    "NO_COLOR",
    "--",
    compiler,
    "--noEmit",
    "--project",
    "tsconfig.json",
  ];
}

function installedCompiler() {
  const installed = realpathSync(
    join(here, "..", "..", "apps", "server", "node_modules", "typescript"),
  );
  return join(
    dirname(installed),
    "@typescript",
    `typescript-${process.platform}-${process.arch}`,
    "lib",
    "tsc",
  );
}

if (import.meta.main) {
  const [directory, ...rest] = process.argv.slice(2);
  if (rest.length > 0 || !isCheckDirectory(directory)) process.exit(REFUSED);
  let compiler;
  try {
    if (!lstatSync(directory).isDirectory()) process.exit(REFUSED);
    compiler = installedCompiler();
  } catch {
    process.exit(UNAVAILABLE);
  }
  const child = spawn(boundary, typecheckArguments(directory, compiler), {
    env: { HOME: directory, NO_COLOR: "1" },
    stdio: ["ignore", "inherit", "inherit"],
  });
  child.on("error", () => process.exit(UNAVAILABLE));
  child.on("close", (code) => process.exit(code ?? 1));
}
