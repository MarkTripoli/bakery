import { test as nodeTest } from "node:test";
import { assert, assertEquals, assertRejects } from "./assert.ts";
import type {
  CreateExecutionEnvironmentRequest,
  ExecutionCommand,
  ExecutionCommandEvent,
} from "../../packages/contracts/src/execution-environments.ts";
import {
  ExecutionCommandEventSchema,
  ExecutionEnvironmentDescriptorSchema,
  ExecutionEnvironmentFailureSchema,
} from "../../packages/contracts/src/execution-environments.ts";
import {
  ExecutionEnvironmentError,
  type ExecutionEnvironmentPort,
} from "../../apps/server/src/platform/execution-environments/port.ts";

export type ExecutionProviderScenario =
  | "healthy"
  | "down"
  | "credentials_rejected";

export type ExecutionEnvironmentContractSubject = {
  readonly port: ExecutionEnvironmentPort;
  readonly liveEnvironmentCount: () => Promise<number>;
  readonly cleanup: () => Promise<void>;
};

export type ExecutionEnvironmentContractFactory = (
  scenario: ExecutionProviderScenario,
) => Promise<ExecutionEnvironmentContractSubject>;

export const CONTRACT_CREATE_REQUEST: CreateExecutionEnvironmentRequest = {
  ownership: {
    organizationId: "4b1f0c52-7a0e-4f4e-9a55-0d6f3c1b2e10",
    ownerId: "user-contract",
    taskId: "task-contract",
  },
  source: { kind: "image", image: "bakery/contract-base:1" },
  limits: { timeLimitSeconds: 3600, spendCapUsdCents: 500 },
};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

export async function collectCommand(
  port: ExecutionEnvironmentPort,
  environmentId: string,
  command: ExecutionCommand,
): Promise<ExecutionCommandEvent[]> {
  const events: ExecutionCommandEvent[] = [];
  for await (const event of port.run(environmentId, command)) {
    events.push(ExecutionCommandEventSchema.parse(event));
  }
  return events;
}

function stdoutOf(events: readonly ExecutionCommandEvent[]): string {
  return events.flatMap((event) =>
    event.kind === "output" && event.stream === "stdout" ? [event.data] : []
  ).join("");
}

function exitCodeOf(events: readonly ExecutionCommandEvent[]): number {
  const last = events.at(-1);
  assert(last?.kind === "exit", "the stream ends with an exit event");
  return last.exitCode;
}

const nodeScript = (source: string) => ["node", "-e", source];

async function assertFailsWith(
  call: () => Promise<unknown>,
  code: ExecutionEnvironmentError["code"],
  providerName: string,
): Promise<ExecutionEnvironmentError> {
  const error = await assertRejects(call, ExecutionEnvironmentError);
  assertEquals(error.code, code);
  assertEquals(error.failure.providerName, providerName);
  assert(error.message.includes(providerName), error.message);
  ExecutionEnvironmentFailureSchema.parse(error.failure);
  return error;
}

async function withSubject(
  factory: ExecutionEnvironmentContractFactory,
  scenario: ExecutionProviderScenario,
  body: (subject: ExecutionEnvironmentContractSubject) => Promise<void>,
): Promise<void> {
  const subject = await factory(scenario);
  try {
    await body(subject);
  } finally {
    await subject.cleanup();
  }
}

export function registerExecutionEnvironmentContract(
  label: string,
  factory: ExecutionEnvironmentContractFactory,
): void {
  const test = (
    name: string,
    body: (subject: ExecutionEnvironmentContractSubject) => Promise<void>,
  ) =>
    nodeTest(`${label}: ${name}`, () => withSubject(factory, "healthy", body));

  test("create returns a running environment carrying owner, task, time limit and spend cap", async ({ port }) => {
    const descriptor = ExecutionEnvironmentDescriptorSchema.parse(
      await port.create(CONTRACT_CREATE_REQUEST),
    );
    assertEquals(descriptor.state, "running");
    assertEquals(descriptor.providerSlug, port.provider.slug);
    assertEquals(descriptor.ownership, CONTRACT_CREATE_REQUEST.ownership);
    assertEquals(descriptor.limits, CONTRACT_CREATE_REQUEST.limits);
    assertEquals(
      Date.parse(descriptor.expiresAt) - Date.parse(descriptor.createdAt),
      CONTRACT_CREATE_REQUEST.limits.timeLimitSeconds * 1000,
    );
    assertEquals(await port.describe(descriptor.environmentId), descriptor);
  });

  test("create rejects a request without a time limit as invalid_request", async ({ port, liveEnvironmentCount }) => {
    await assertFailsWith(
      () =>
        port.create({
          ...CONTRACT_CREATE_REQUEST,
          limits: { timeLimitSeconds: 0, spendCapUsdCents: 500 },
        }),
      "invalid_request",
      port.provider.name,
    );
    assertEquals(await liveEnvironmentCount(), 0);
  });

  test("run streams stdout and stderr in order and ends with the exit code", async ({ port }) => {
    const { environmentId } = await port.create(CONTRACT_CREATE_REQUEST);
    const events = await collectCommand(port, environmentId, {
      argv: nodeScript(
        "process.stdout.write('one\\ntwo\\n'); process.stderr.write('warn\\n'); process.stdout.write('three\\n', () => process.exit(3));",
      ),
    });
    assertEquals(stdoutOf(events), "one\ntwo\nthree\n");
    assert(
      events.some((event) =>
        event.kind === "output" && event.stream === "stderr" &&
        event.data.includes("warn")
      ),
    );
    assertEquals(
      events.map((event) => event.sequence),
      events.map((_, index) => index),
    );
    assertEquals(exitCodeOf(events), 3);
  });

  test("a command stopped by a signal ends with 128 plus that signal's number", async ({ port }) => {
    const { environmentId } = await port.create(CONTRACT_CREATE_REQUEST);
    const events = await collectCommand(port, environmentId, {
      argv: nodeScript("process.kill(process.pid, 'SIGKILL');"),
    });
    assertEquals(exitCodeOf(events), 137);
  });

  test("a name that starts with two dots stays inside the workspace", async ({ port }) => {
    const { environmentId } = await port.create(CONTRACT_CREATE_REQUEST);
    await port.writeFile(environmentId, "..cache", encode("kept"));
    await port.writeFile(environmentId, "..cache-dir/..note", encode("deep"));
    assertEquals(
      new TextDecoder().decode(await port.readFile(environmentId, "..cache")),
      "kept",
    );
    assertEquals(
      new TextDecoder().decode(
        await port.readFile(environmentId, "..cache-dir/..note"),
      ),
      "deep",
    );
  });

  test("run passes per-command environment and working directory", async ({ port }) => {
    const { environmentId } = await port.create(CONTRACT_CREATE_REQUEST);
    await port.writeFile(environmentId, "sub/marker.txt", encode("here"));
    const events = await collectCommand(port, environmentId, {
      argv: nodeScript(
        "process.stdout.write(process.env.GREETING + ':' + require('node:fs').readFileSync('marker.txt', 'utf8'));",
      ),
      cwd: "sub",
      env: { GREETING: "hello" },
    });
    assertEquals(stdoutOf(events), "hello:here");
    assertEquals(exitCodeOf(events), 0);
  });

  test("files written through the port are visible to commands and back", async ({ port }) => {
    const { environmentId } = await port.create(CONTRACT_CREATE_REQUEST);
    await port.writeFile(environmentId, "notes/in.txt", encode("from port"));
    const events = await collectCommand(port, environmentId, {
      argv: nodeScript(
        "const fs = require('node:fs'); fs.writeFileSync('out.txt', fs.readFileSync('notes/in.txt', 'utf8') + ' and command');",
      ),
    });
    assertEquals(exitCodeOf(events), 0);
    assertEquals(
      decode(await port.readFile(environmentId, "out.txt")),
      "from port and command",
    );
  });

  test("a path outside the workspace is refused", async ({ port }) => {
    const { environmentId } = await port.create(CONTRACT_CREATE_REQUEST);
    await assertFailsWith(
      () => port.writeFile(environmentId, "../outside.txt", encode("x")),
      "invalid_request",
      port.provider.name,
    );
  });

  test("the suite pins workspace bounds for ../ paths and links that lead outside, on read and write", async ({ port }) => {
    const { environmentId } = await port.create(CONTRACT_CREATE_REQUEST);
    const setup = await collectCommand(port, environmentId, {
      argv: nodeScript(
        "const fs = require('node:fs'); fs.mkdirSync('../outside-folder', { recursive: true }); fs.writeFileSync('../outside-folder/note.txt', 'kept'); fs.symlinkSync('../outside-folder', 'linked-folder'); fs.symlinkSync('../outside-folder/note.txt', 'linked-note');",
      ),
    });
    assertEquals(exitCodeOf(setup), 0);
    for (
      const path of [
        "../outside-folder/note.txt",
        "linked-note",
        "linked-folder/note.txt",
      ]
    ) {
      await assertFailsWith(
        () => port.readFile(environmentId, path),
        "invalid_request",
        port.provider.name,
      );
    }
    for (
      const path of [
        "../outside-folder/new.txt",
        "linked-note",
        "linked-folder/new.txt",
      ]
    ) {
      await assertFailsWith(
        () => port.writeFile(environmentId, path, encode("changed")),
        "invalid_request",
        port.provider.name,
      );
    }
    const after = await collectCommand(port, environmentId, {
      argv: nodeScript(
        "const fs = require('node:fs'); process.stdout.write(fs.readFileSync('../outside-folder/note.txt', 'utf8') + fs.readdirSync('../outside-folder').join(',') + '\\n');",
      ),
    });
    assertEquals(stdoutOf(after), "keptnote.txt\n");
  });

  test("the suite pins workspace bounds for dangling links, single-level, deeper and chained, on read and write", async ({ port }) => {
    const { environmentId } = await port.create(CONTRACT_CREATE_REQUEST);
    const setup = await collectCommand(port, environmentId, {
      argv: nodeScript(
        "const fs = require('node:fs'); fs.mkdirSync('../outside-folder', { recursive: true }); fs.writeFileSync('../outside-folder/note.txt', 'kept'); fs.symlinkSync('../outside-folder/made.txt', 'dangling'); fs.symlinkSync('../outside-folder/missing/deeper/made.txt', 'dangling-deep'); fs.symlinkSync('dangling', 'chained');",
      ),
    });
    assertEquals(exitCodeOf(setup), 0);
    for (const path of ["dangling", "dangling-deep", "chained"]) {
      const written = await assertFailsWith(
        () => port.writeFile(environmentId, path, encode("changed")),
        "invalid_request",
        port.provider.name,
      );
      assert(
        written.message.includes("outside the workspace"),
        written.message,
      );
      assert(written.message.includes(path), written.message);
      const read = await assertFailsWith(
        () => port.readFile(environmentId, path),
        "invalid_request",
        port.provider.name,
      );
      assert(read.message.includes("outside the workspace"), read.message);
    }
    const after = await collectCommand(port, environmentId, {
      argv: nodeScript(
        "const fs = require('node:fs'); process.stdout.write(fs.readdirSync('../outside-folder').join(',') + ':' + fs.readFileSync('../outside-folder/note.txt', 'utf8') + '\\n');",
      ),
    });
    assertEquals(stdoutOf(after), "note.txt:kept\n");
  });

  test("missing folders in a link target are not skipped, on read, write and cwd", async ({ port }) => {
    const { environmentId } = await port.create(CONTRACT_CREATE_REQUEST);
    const setup = await collectCommand(port, environmentId, {
      argv: nodeScript(
        "const fs = require('node:fs'); fs.mkdirSync('../outside-folder', { recursive: true }); fs.writeFileSync('../outside-folder/seed', 'kept'); fs.symlinkSync('../outside-folder', 'out'); fs.symlinkSync('missing/../out/seed', 'r'); fs.symlinkSync('missing/../out/made', 'w'); fs.symlinkSync('missing/../out', 'd'); fs.writeFileSync('plain', 'x'); fs.symlinkSync('plain/../out/made', 'through-file');",
      ),
    });
    assertEquals(exitCodeOf(setup), 0);
    for (
      const [name, call] of [
        ["read r", () => port.readFile(environmentId, "r")],
        ["write w", () => port.writeFile(environmentId, "w", encode("x"))],
        [
          "write through-file",
          () => port.writeFile(environmentId, "through-file", encode("x")),
        ],
        [
          "cwd d",
          () =>
            collectCommand(port, environmentId, {
              argv: nodeScript("console.log(process.cwd());"),
              cwd: "d",
            }),
        ],
      ] as const
    ) {
      const error = await assertFailsWith(
        call,
        "invalid_request",
        port.provider.name,
      );
      assert(error.message.length > 0, name);
    }
    const after = await collectCommand(port, environmentId, {
      argv: nodeScript(
        "const fs = require('node:fs'); process.stdout.write(fs.readdirSync('../outside-folder').join(',') + ':' + fs.readFileSync('../outside-folder/seed', 'utf8') + '\\n');",
      ),
    });
    assertEquals(stdoutOf(after), "seed:kept\n");
  });

  test("paths with '.', '//', a trailing '/', absolute link targets and link chains resolve step by step", async ({ port }) => {
    const { environmentId } = await port.create(CONTRACT_CREATE_REQUEST);
    const setup = await collectCommand(port, environmentId, {
      argv: nodeScript(
        "const fs = require('node:fs'); const here = fs.realpathSync('.'); fs.mkdirSync('../outside-folder/inner', { recursive: true }); fs.writeFileSync('../outside-folder/note', 'outer'); fs.mkdirSync('real'); fs.writeFileSync('real/f', 'inside'); fs.writeFileSync('note', 'inside note'); fs.symlinkSync('real', 'inlink'); fs.symlinkSync('inlink/f', 'chain'); fs.symlinkSync('chain', 'chain2'); fs.symlinkSync('./real/../real/f', 'dots'); fs.symlinkSync(here + '/real/f', 'absolute-inside'); fs.symlinkSync('../outside-folder/inner', 'away'); fs.symlinkSync(here + '/away/../note', 'absolute-through-link'); fs.symlinkSync(here + '/../outside-folder/note', 'absolute-outside');",
      ),
    });
    assertEquals(exitCodeOf(setup), 0);
    for (
      const path of [
        "real/f",
        "./real/./f",
        "real//f",
        "chain",
        "chain2",
        "dots",
        "absolute-inside",
        "inlink/../real/f",
      ]
    ) {
      assertEquals(
        decode(await port.readFile(environmentId, path)),
        "inside",
        path,
      );
    }
    for (
      const path of [
        "absolute-through-link",
        "absolute-outside",
        "away/../note",
        "real/f/",
      ]
    ) {
      await assertFailsWith(
        () => port.readFile(environmentId, path),
        "invalid_request",
        port.provider.name,
      );
    }
    await port.writeFile(environmentId, "inlink/new/deep", encode("ok"));
    assertEquals(
      decode(await port.readFile(environmentId, "real/new/deep")),
      "ok",
    );
    const listed = await collectCommand(port, environmentId, {
      argv: nodeScript(
        "console.log(require('node:fs').readdirSync('.').join(','));",
      ),
      cwd: "inlink/",
    });
    assertEquals(stdoutOf(listed), "f,new\n");
    const outside = await collectCommand(port, environmentId, {
      argv: nodeScript(
        "process.stdout.write(require('node:fs').readFileSync('../outside-folder/note', 'utf8'));",
      ),
    });
    assertEquals(stdoutOf(outside), "outer");
  });

  test("no-permission files, folders and links into unopenable outside folders fail with a plain invalid_request", async ({ port }) => {
    if (process.getuid?.() === 0) return;
    const { environmentId } = await port.create(CONTRACT_CREATE_REQUEST);
    const setup = await collectCommand(port, environmentId, {
      argv: nodeScript(
        "const fs = require('node:fs'); fs.writeFileSync('locked', 'x'); fs.chmodSync('locked', 0o000); fs.mkdirSync('shut'); fs.writeFileSync('shut/f', 'y'); fs.chmodSync('shut', 0o000); fs.mkdirSync('noenter'); fs.chmodSync('noenter', 0o600); fs.mkdirSync('../closed-outside'); fs.chmodSync('../closed-outside', 0o000); fs.symlinkSync(fs.realpathSync('..') + '/closed-outside/x', 'outward');",
      ),
    });
    assertEquals(exitCodeOf(setup), 0);
    try {
      for (
        const [call, path, words] of [
          [
            () => port.readFile(environmentId, "locked"),
            "locked",
            "permission denied",
          ],
          [
            () => port.writeFile(environmentId, "locked", encode("z")),
            "locked",
            "permission denied",
          ],
          [
            () => port.readFile(environmentId, "shut/f"),
            "shut/f",
            "permission denied",
          ],
          [
            () =>
              collectCommand(port, environmentId, {
                argv: nodeScript(""),
                cwd: "noenter",
              }),
            "noenter",
            "permission denied",
          ],
          [
            () => port.readFile(environmentId, "outward"),
            "outward",
            "outside the workspace",
          ],
          [
            () => port.writeFile(environmentId, "outward", encode("z")),
            "outward",
            "outside the workspace",
          ],
        ] as const
      ) {
        const error = await assertFailsWith(
          call,
          "invalid_request",
          port.provider.name,
        );
        assert(error.message.includes(path), error.message);
        assert(error.message.includes(words), error.message);
      }
    } finally {
      await collectCommand(port, environmentId, {
        argv: nodeScript(
          "const fs = require('node:fs'); fs.chmodSync('locked', 0o600); fs.chmodSync('shut', 0o700); fs.chmodSync('noenter', 0o700); fs.chmodSync('../closed-outside', 0o700);",
        ),
      });
    }
  });

  test("a looping link or an over-long name fails with a plain invalid_request naming the path", async ({ port }) => {
    const { environmentId } = await port.create(CONTRACT_CREATE_REQUEST);
    const setup = await collectCommand(port, environmentId, {
      argv: nodeScript("require('node:fs').symlinkSync('loop', 'loop');"),
    });
    assertEquals(exitCodeOf(setup), 0);
    const longName = "n".repeat(300);
    for (
      const [call, path] of [
        [() => port.readFile(environmentId, "loop"), "loop"],
        [() => port.writeFile(environmentId, "loop", encode("x")), "loop"],
        [
          () =>
            collectCommand(port, environmentId, {
              argv: nodeScript(""),
              cwd: "loop",
            }),
          "loop",
        ],
        [() => port.readFile(environmentId, longName), longName],
      ] as const
    ) {
      const error = await assertFailsWith(
        call,
        "invalid_request",
        port.provider.name,
      );
      assert(error.message.includes(path), error.message);
    }
  });

  test("destroy stops background processes left by commands that already finished", async ({ port }) => {
    const { environmentId } = await port.create(CONTRACT_CREATE_REQUEST);
    const started = await collectCommand(port, environmentId, {
      argv: nodeScript(
        "const child = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 8000)'], { stdio: 'ignore' }); child.unref(); process.stdout.write(String(child.pid));",
      ),
    });
    assertEquals(exitCodeOf(started), 0);
    const backgroundPid = Number(stdoutOf(started));
    assert(backgroundPid > 0, stdoutOf(started));
    await port.destroy(environmentId);
    const checker = await port.create(CONTRACT_CREATE_REQUEST);
    const probe = await collectCommand(port, checker.environmentId, {
      argv: nodeScript(
        `const deadline = Date.now() + 3000; const check = () => { try { process.kill(${backgroundPid}, 0); } catch { return console.log('stopped'); }  if (Date.now() > deadline) return console.log('alive'); setTimeout(check, 100); }; check();`,
      ),
    });
    assertEquals(stdoutOf(probe), "stopped\n");
  });

  test("destroy returns promptly when a detached child still holds the output", async ({ port }) => {
    const { environmentId } = await port.create(CONTRACT_CREATE_REQUEST);
    const stream = port.run(environmentId, {
      argv: nodeScript(
        "require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 4000)'], { stdio: 'inherit', detached: true }).unref(); console.log('started'); setTimeout(() => {}, 4000);",
      ),
    })[Symbol.asyncIterator]();
    const first = await stream.next();
    assert(!first.done && first.value.kind === "output", "the command started");
    const began = Date.now();
    await port.destroy(environmentId);
    const elapsed = Date.now() - began;
    assert(elapsed < 1000, `destroy took ${elapsed} ms`);
    await assertFailsWith(
      async () => {
        for (
          let next = await stream.next();
          !next.done;
          next = await stream.next()
        ) {
          continue;
        }
      },
      "environment_destroyed",
      port.provider.name,
    );
  });

  test("file calls on a folder, or through a file, fail with a plain invalid_request", async ({ port }) => {
    const { environmentId } = await port.create(CONTRACT_CREATE_REQUEST);
    await port.writeFile(environmentId, "folder/inner.txt", encode("x"));
    await port.writeFile(environmentId, "plain.txt", encode("x"));
    for (
      const [call, path] of [
        [() => port.readFile(environmentId, "folder"), "folder"],
        [() => port.writeFile(environmentId, "folder", encode("x")), "folder"],
        [
          () => port.writeFile(environmentId, "plain.txt/child", encode("x")),
          "plain.txt/child",
        ],
      ] as const
    ) {
      const error = await assertFailsWith(
        call,
        "invalid_request",
        port.provider.name,
      );
      assert(error.message.includes(path), error.message);
      assert(!/E[A-Z]{3,}/.test(error.message), error.message);
    }
  });

  test("a program that can't start fails with a named error or a non-zero exit, never as empty success", async ({ port }) => {
    const { environmentId } = await port.create(CONTRACT_CREATE_REQUEST);
    let events: ExecutionCommandEvent[];
    try {
      events = await collectCommand(port, environmentId, {
        argv: ["bakery-missing-program"],
      });
    } catch (error) {
      assert(error instanceof ExecutionEnvironmentError, String(error));
      ExecutionEnvironmentFailureSchema.parse(error.failure);
      assert(error.message.includes("bakery-missing-program"), error.message);
      return;
    }
    assert(exitCodeOf(events) !== 0, JSON.stringify(events));
  });

  test("run in a missing working directory fails naming that directory", async ({ port }) => {
    const { environmentId } = await port.create(CONTRACT_CREATE_REQUEST);
    const error = await assertFailsWith(
      () =>
        collectCommand(port, environmentId, {
          argv: nodeScript(""),
          cwd: "missing-folder",
        }),
      "invalid_request",
      port.provider.name,
    );
    assert(error.message.includes("missing-folder"), error.message);
  });

  test("output that ends partway through a character is kept, not dropped", async ({ port }) => {
    const { environmentId } = await port.create(CONTRACT_CREATE_REQUEST);
    const events = await collectCommand(port, environmentId, {
      argv: nodeScript(
        "process.stdout.write(Buffer.from([0x61, 0xe2, 0x82]));",
      ),
    });
    assertEquals(exitCodeOf(events), 0);
    assertEquals(stdoutOf(events), "a\uFFFD");
  });

  test("links keep their relative target across pause, resume and snapshot", async ({ port }) => {
    const { environmentId } = await port.create(CONTRACT_CREATE_REQUEST);
    const setup = await collectCommand(port, environmentId, {
      argv: nodeScript(
        "const fs = require('node:fs'); fs.writeFileSync('target.txt', 'original'); fs.symlinkSync('target.txt', 'link.txt');",
      ),
    });
    assertEquals(exitCodeOf(setup), 0);
    const readLink = async (id: string) =>
      stdoutOf(
        await collectCommand(port, id, {
          argv: nodeScript(
            "process.stdout.write(require('node:fs').readlinkSync('link.txt') + '\\n');",
          ),
        }),
      );
    if (port.capabilities.has("pause_resume")) {
      await port.pause(environmentId);
      await port.resume(environmentId);
      assertEquals(await readLink(environmentId), "target.txt\n");
    }
    if (
      !port.capabilities.has("snapshot") ||
      !port.capabilities.has("create_from_snapshot")
    ) return;
    const snapshot = await port.snapshot(environmentId);
    const restored = await port.create({
      ...CONTRACT_CREATE_REQUEST,
      source: { kind: "snapshot", snapshotId: snapshot.snapshotId },
    });
    assertEquals(await readLink(restored.environmentId), "target.txt\n");
    await port.writeFile(
      restored.environmentId,
      "link.txt",
      encode("restored"),
    );
    assertEquals(
      decode(await port.readFile(environmentId, "target.txt")),
      "original",
    );
    assertEquals(
      decode(await port.readFile(restored.environmentId, "target.txt")),
      "restored",
    );
  });

  for (
    const [action, code, capability] of [
      ["destroy", "environment_destroyed", undefined],
      ["pause", "environment_paused", "pause_resume"],
    ] as const
  ) {
    test(`${action} stops a running command and its stream ends with ${code}`, async ({ port }) => {
      if (capability !== undefined && !port.capabilities.has(capability)) {
        return;
      }
      const { environmentId } = await port.create(CONTRACT_CREATE_REQUEST);
      const stream = port.run(environmentId, {
        argv: nodeScript(
          "console.log('started'); setTimeout(() => { require('node:fs').writeFileSync('late.txt', 'x'); console.log('late'); }, 1500);",
        ),
      })[Symbol.asyncIterator]();
      const first = await stream.next();
      assert(
        !first.done && first.value.kind === "output",
        "the command started",
      );
      const began = Date.now();
      if (action === "destroy") await port.destroy(environmentId);
      else await port.pause(environmentId);
      const rest: ExecutionCommandEvent[] = [];
      const error = await assertFailsWith(
        async () => {
          for (
            let next = await stream.next();
            !next.done;
            next = await stream.next()
          ) {
            rest.push(next.value);
          }
        },
        code,
        port.provider.name,
      );
      assert(Date.now() - began < 10_000, error.message);
      assertEquals(stdoutOf(rest), "");
      if (action === "pause") {
        await port.resume(environmentId);
        const after = await collectCommand(port, environmentId, {
          argv: nodeScript(
            "setTimeout(() => console.log(require('node:fs').existsSync('late.txt') ? 'alive' : 'stopped'), 2500);",
          ),
        });
        assertEquals(stdoutOf(after), "stopped\n");
      }
    });
  }

  test("expose port returns a reachable URL or a named unsupported error", async ({ port }) => {
    const { environmentId } = await port.create(CONTRACT_CREATE_REQUEST);
    if (port.capabilities.has("expose_port")) {
      const exposed = await port.exposePort(environmentId, 8080);
      assertEquals(exposed.port, 8080);
      assert(URL.canParse(exposed.url));
    } else {
      await assertFailsWith(
        () => port.exposePort(environmentId, 8080),
        "unsupported_capability",
        port.provider.name,
      );
    }
  });

  test("files persist across pause and resume, or pause fails as unsupported", async ({ port }) => {
    const { environmentId } = await port.create(CONTRACT_CREATE_REQUEST);
    await port.writeFile(
      environmentId,
      "repo/README.md",
      encode("cloned once"),
    );
    if (!port.capabilities.has("pause_resume")) {
      await assertFailsWith(
        () => port.pause(environmentId),
        "unsupported_capability",
        port.provider.name,
      );
      await assertFailsWith(
        () => port.resume(environmentId),
        "unsupported_capability",
        port.provider.name,
      );
      return;
    }
    assertEquals((await port.pause(environmentId)).state, "paused");
    await assertFailsWith(
      () => collectCommand(port, environmentId, { argv: nodeScript("") }),
      "environment_paused",
      port.provider.name,
    );
    assertEquals((await port.resume(environmentId)).state, "running");
    const events = await collectCommand(port, environmentId, {
      argv: nodeScript(
        "process.stdout.write(require('node:fs').readFileSync('repo/README.md', 'utf8'));",
      ),
    });
    assertEquals(stdoutOf(events), "cloned once");
    await assertFailsWith(
      () => port.resume(environmentId),
      "environment_not_paused",
      port.provider.name,
    );
  });

  test("a snapshot restores its files into a new environment, or fails as unsupported", async ({ port }) => {
    const { environmentId } = await port.create(CONTRACT_CREATE_REQUEST);
    await port.writeFile(environmentId, "state.txt", encode("before"));
    if (!port.capabilities.has("snapshot")) {
      await assertFailsWith(
        () => port.snapshot(environmentId),
        "unsupported_capability",
        port.provider.name,
      );
      return;
    }
    const snapshot = await port.snapshot(environmentId);
    assertEquals(snapshot.environmentId, environmentId);
    await port.writeFile(environmentId, "state.txt", encode("after"));
    const fromSnapshot = {
      ...CONTRACT_CREATE_REQUEST,
      source: { kind: "snapshot" as const, snapshotId: snapshot.snapshotId },
    };
    if (!port.capabilities.has("create_from_snapshot")) {
      await assertFailsWith(
        () => port.create(fromSnapshot),
        "unsupported_capability",
        port.provider.name,
      );
      return;
    }
    const restored = await port.create(fromSnapshot);
    assertEquals(
      decode(await port.readFile(restored.environmentId, "state.txt")),
      "before",
    );
    assertEquals(
      decode(await port.readFile(environmentId, "state.txt")),
      "after",
    );
  });

  test("destroy removes the environment and later calls fail with environment_destroyed", async ({ port, liveEnvironmentCount }) => {
    const { environmentId } = await port.create(CONTRACT_CREATE_REQUEST);
    await port.writeFile(environmentId, "work.txt", encode("x"));
    assertEquals(await liveEnvironmentCount(), 1);
    await port.destroy(environmentId);
    assertEquals(await liveEnvironmentCount(), 0);
    for (
      const call of [
        () => port.describe(environmentId),
        () => port.readFile(environmentId, "work.txt"),
        () => port.writeFile(environmentId, "work.txt", encode("y")),
        () => collectCommand(port, environmentId, { argv: nodeScript("") }),
        () => port.destroy(environmentId),
      ]
    ) {
      await assertFailsWith(call, "environment_destroyed", port.provider.name);
    }
  });

  test("an unknown environment fails with environment_not_found", async ({ port }) => {
    await assertFailsWith(
      () => port.describe("never-created"),
      "environment_not_found",
      port.provider.name,
    );
  });

  for (
    const [scenario, code, fixWord] of [
      ["down", "provider_unavailable", "try again"],
      ["credentials_rejected", "credentials_rejected", "API key"],
    ] as const
  ) {
    nodeTest(
      `${label}: a provider that is ${
        scenario.replaceAll("_", " ")
      } fails create with a plain message naming it and the fix`,
      () =>
        withSubject(
          factory,
          scenario,
          async ({ port, liveEnvironmentCount }) => {
            const error = await assertFailsWith(
              () => port.create(CONTRACT_CREATE_REQUEST),
              code,
              port.provider.name,
            );
            assert(error.failure.fix.includes(fixWord), error.failure.fix);
            assert(error.message.includes(error.failure.fix), error.message);
            assertEquals(await liveEnvironmentCount(), 0);
          },
        ),
    );
  }
}
