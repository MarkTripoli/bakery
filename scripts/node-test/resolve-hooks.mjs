import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { transform } from "esbuild";
import { pathToFileURL } from "node:url";
import { join } from "node:path";

const root = process.env.BAKERY_ROOT ??
  fileURLToPath(new URL("../../", import.meta.url));
const importMap = JSON.parse(
  readFileSync(join(root, "scripts/node-test/import-map.json"), "utf8"),
);
const rootUrl = pathToFileURL(join(root, "/"));
const jsrParent = process.env.BAKERY_JSR_HOME === undefined
  ? pathToFileURL(join(root, "package.json"))
  : pathToFileURL(join(process.env.BAKERY_JSR_HOME, "x.mjs"));
const entries = Object.entries(importMap.imports ?? {});
const prefixes = entries.filter(([key]) => key.endsWith("/"));
const exact = new Map(entries);

function npmName(spec) {
  const body = spec.slice("npm:".length);
  const at = body.indexOf("@", 1);
  if (at === -1) return body;
  const slash = body.indexOf("/", at);
  return body.slice(0, at) + (slash === -1 ? "" : body.slice(slash));
}

function jsrPackage(spec) {
  const body = spec.slice("jsr:".length);
  const at = body.indexOf("@", 1);
  const name = at === -1 ? body : body.slice(0, at);
  const [scope, pkg] = name.slice(1).split("/");
  return "@jsr/" + scope + "__" + pkg;
}

function lowered(spec) {
  if (spec.startsWith("npm:")) return { spec: npmName(spec) };
  if (spec.startsWith("jsr:")) {
    return { spec: jsrPackage(spec), parentURL: jsrParent };
  }
  return { spec };
}

function fromImportMap(spec) {
  const target = exact.get(spec);
  if (target !== undefined) return target;
  for (const [key, value] of prefixes) {
    if (spec.startsWith(key)) return value + spec.slice(key.length);
  }
  return undefined;
}

export async function resolve(specifier, context, next) {
  const fromMap = fromImportMap(specifier);
  const mapped = fromMap ?? specifier;
  const rooted = fromMap !== undefined &&
    (mapped.startsWith("./") || mapped.startsWith("../"));
  const target = rooted
    ? { spec: new URL(mapped, rootUrl).href }
    : lowered(mapped);
  return await next(
    target.spec,
    target.parentURL === undefined
      ? context
      : { ...context, parentURL: target.parentURL.href },
  );
}

export async function load(url, context, next) {
  if (!url.startsWith("file:") || !url.endsWith(".tsx")) {
    return await next(url, context);
  }
  const path = fileURLToPath(url);
  const result = await transform(await readFile(path, "utf8"), {
    loader: "tsx",
    jsx: "automatic",
    format: "esm",
    sourcefile: path,
    sourcemap: "inline",
  });
  return { format: "module", source: result.code, shortCircuit: true };
}
