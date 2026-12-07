const FIXTURE_RUNTIME = String.raw`
const fs = require("node:fs");
const childProcess = require("node:child_process");
const bytesOf = (value) => typeof value === "string" ? Buffer.from(value) : Buffer.from(value);
const scriptOf = (body) => "const __self=" + JSON.stringify(__self) + ";" + __self + "(async()=>{\n" + body + "\n})();";
const writeStream = (stream) => (value) => new Promise((resolve) => stream.write(value, () => resolve(value.length)));
class Command {
  constructor(command, options = {}) {
    this.command = command;
    this.options = options;
  }
  #arguments() {
    const args = this.options.args ?? [];
    return args[0] === "eval" ? ["-e", scriptOf(args[1])] : args;
  }
  #stdio() {
    const piped = (name) => this.options[name] === "piped" ? "pipe" : "ignore";
    return [piped("stdin"), piped("stdout"), piped("stderr")];
  }
  spawn() {
    const child = childProcess.spawn(this.command, this.#arguments(), { detached: this.options.detached === true, stdio: this.#stdio() });
    const status = new Promise((resolve) => child.once("close", (code) => resolve({ code: code ?? 1, success: code === 0 })));
    return { pid: child.pid, status, kill: (signal) => child.kill(signal), stdout: child.stdout, stderr: child.stderr };
  }
  async output() {
    const run = childProcess.spawnSync(this.command, this.#arguments(), { stdio: this.#stdio() });
    return { code: run.status ?? 1, success: run.status === 0, stdout: new Uint8Array(run.stdout ?? []), stderr: new Uint8Array(run.stderr ?? []) };
  }
}
globalThis.Deno = {
  pid: process.pid,
  ppid: process.ppid,
  execPath: () => process.execPath,
  env: { get: (name) => process.env[name] },
  exit: (code) => process.exit(code),
  Command,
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
