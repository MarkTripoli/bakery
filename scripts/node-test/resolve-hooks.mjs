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

function fromImportMap(spec) {
  const target = exact.get(spec);
  if (target !== undefined) return target;
  for (const [key, value] of prefixes) {
    if (spec.startsWith(key)) return value + spec.slice(key.length);
  }
  return undefined;
}

export async function resolve(specifier, context, next) {
  const mapped = fromImportMap(specifier);
  if (mapped === undefined) return await next(specifier, context);
  if (mapped.startsWith("./") || mapped.startsWith("../")) {
    return await next(new URL(mapped, rootUrl).href, context);
  }
  return await next(
    mapped,
    mapped.startsWith("@jsr/")
      ? { ...context, parentURL: jsrParent.href }
      : context,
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
