import { existsSync, readFileSync } from "node:fs";
import Module, { registerHooks } from "node:module";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { compileFunction } from "node:vm";

const TYPESCRIPT_URL = /^file:.*\.[cm]?ts$/;
const COMMONJS_SCOPE = [
  "exports",
  "require",
  "module",
  "__filename",
  "__dirname",
];

function parsesAsCommonJs(source) {
  try {
    compileFunction(source, COMMONJS_SCOPE);
    return true;
  } catch {
    return false;
  }
}

function packageType(path) {
  for (
    let directory = dirname(path);
    directory !== dirname(directory);
    directory = dirname(directory)
  ) {
    const manifest = join(directory, "package.json");
    if (process.permission?.has("fs.read", manifest) === false) break;
    if (existsSync(manifest)) {
      return JSON.parse(readFileSync(manifest, "utf8")).type;
    }
  }
  return undefined;
}

function formatOf(url, source) {
  if (url.endsWith(".mts")) return "module";
  if (url.endsWith(".cts")) return "commonjs";
  return packageType(fileURLToPath(url)) ??
    (parsesAsCommonJs(source) ? "commonjs" : "module");
}

for (const extension of [".ts", ".cts", ".mts"]) {
  Object.defineProperty(Module._extensions, extension, {
    value: (module, filename) => {
      const source = readFileSync(filename, "utf8");
      const format = formatOf(pathToFileURL(filename).href, source);
      module._compile(source, filename, format);
    },
  });
}

registerHooks({
  load(url, context, nextLoad) {
    if (!TYPESCRIPT_URL.test(url)) return nextLoad(url, context);
    const source = readFileSync(new URL(url), "utf8");
    return { format: formatOf(url, source), source, shortCircuit: true };
  },
});
