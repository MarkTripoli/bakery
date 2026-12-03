import { assert, assertEquals, assertRejects } from "@std/assert";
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
    Deno.test(`${label}: ${name}`, () => withSubject(factory, "healthy", body));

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
      argv: [
        "sh",
        "-c",
        "echo one; echo two; echo warn 1>&2; echo three; exit 3",
      ],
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

  test("run passes per-command environment and working directory", async ({ port }) => {
    const { environmentId } = await port.create(CONTRACT_CREATE_REQUEST);
    await port.writeFile(environmentId, "sub/marker.txt", encode("here"));
    const events = await collectCommand(port, environmentId, {
      argv: ["sh", "-c", 'printf "%s:" "$GREETING"; cat marker.txt'],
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
      argv: [
        "sh",
        "-c",
        "cat notes/in.txt > out.txt; printf ' and command' >> out.txt",
      ],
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
      () => port.writeFile(environmentId, "../escape.txt", encode("x")),
      "invalid_request",
      port.provider.name,
    );
  });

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
      () => collectCommand(port, environmentId, { argv: ["true"] }),
      "environment_paused",
      port.provider.name,
    );
    assertEquals((await port.resume(environmentId)).state, "running");
    const events = await collectCommand(port, environmentId, {
      argv: ["cat", "repo/README.md"],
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
        () => collectCommand(port, environmentId, { argv: ["true"] }),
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
    Deno.test(`${label}: a provider that is ${scenario.replaceAll("_", " ")} fails create with a plain message naming it and the fix`, () =>
      withSubject(factory, scenario, async ({ port, liveEnvironmentCount }) => {
        const error = await assertFailsWith(
          () => port.create(CONTRACT_CREATE_REQUEST),
          code,
          port.provider.name,
        );
        assert(error.failure.fix.includes(fixWord), error.failure.fix);
        assert(error.message.includes(error.failure.fix), error.message);
        assertEquals(await liveEnvironmentCount(), 0);
      }));
  }
}
