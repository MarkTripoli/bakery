const FIXTURE_RUNTIME = String.raw`
const fs = require("node:fs");
const childProcess = require("node:child_process");
const bytesOf = (value) => typeof value === "string" ? Buffer.from(value) : Buffer.from(value);
const scriptOf = (body) => "const __self=" + JSON.stringify(__self) + ";" + __self + "(async()=>{\n" + body + "\n})();";
const writeStream = (stream) => (value) => new Promise((resolve) => stream.write(value, () => resolve(value.length)));
globalThis.Deno = {
  pid: process.pid,
  ppid: process.ppid,
  execPath: () => process.execPath,
  env: { get: (name) => process.env[name] },
  exit: (code) => process.exit(code),
  stat: (path) => fs.promises.stat(path),
  readTextFile: (path) => fs.promises.readFile(path, "utf8"),
  writeTextFile: (path, text) => fs.promises.writeFile(path, text),
  readLink: (path) => fs.promises.readlink(path),
  readDir: async function* (path) {
    for (const entry of await fs.promises.readdir(path, { withFileTypes: true })) yield { name: entry.name };
  },
  stdin: {
    read: (buffer) => new Promise((resolve) => fs.read(0, buffer, 0, buffer.length, null, (error, count) => resolve(error || count === 0 ? null : count))),
  },
  stdout: { write: writeStream(process.stdout) },
  stderr: { write: writeStream(process.stderr) },
};
`;

export function nodeFixtureArguments(body: string): string[] {
  const runtime = `const __self=${
    JSON.stringify(FIXTURE_RUNTIME)
  };${FIXTURE_RUNTIME}`;
  return ["-e", `${runtime}(async()=>{\n${body}\n})();`];
}
