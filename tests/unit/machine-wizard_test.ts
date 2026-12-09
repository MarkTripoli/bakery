import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { WORKFLOW_PRESETS } from "../../packages/contracts/src/workflow-presets.ts";
import { presetActionSteps } from "../../apps/server/src/modules/work/workflow-presets.ts";
import {
  ENROLLMENT_CAPABILITIES,
  enrollmentInput,
  environmentValue,
  initialAnswers,
  installState,
  minutesLeft,
  parsedSlots,
  saveSetupCodeCommand,
  startWorkerCommand,
  systemProblems,
  workerEnvironment,
} from "../../apps/web/src/pages/machine-wizard.ts";

test("a machine added in the web has every capability the coding presets ask of a worker", async () => {
  const enrolled: readonly string[] = ENROLLMENT_CAPABILITIES;
  const asked = new Map<string, readonly string[]>();
  for (const preset of WORKFLOW_PRESETS) {
    const steps = await presetActionSteps(preset.spec);
    if (!steps.some((step) => step.action === "harness.implement")) continue;
    for (const step of steps) {
      if (step.action.startsWith("delivery.")) continue;
      asked.set(step.action, step.requires ?? []);
    }
  }
  assert(asked.has("quality.check") && asked.has("review.independent"));
  assertEquals(
    [...asked].flatMap(([action, requires]) =>
      requires.filter((capability) => !enrolled.includes(capability))
        .map((capability) => `${action} needs ${capability}`)
    ),
    [],
  );
});

test("with two supported systems none is chosen at first, and the first step says so", () => {
  const answers = initialAnswers();
  assertEquals([answers.os, answers.architecture], [null, ""]);
  assertEquals(answers.slots, "1");
  assertEquals(systemProblems(answers), ["nameRequired", "systemRequired"]);
});

test("the first step refuses an empty or oversized name and any slots but a whole number from 1 to 100", () => {
  const ok = {
    ...initialAnswers(),
    name: "build-mac-01",
    os: "linux" as const,
    architecture: "arm64",
  };
  assertEquals(systemProblems(ok), []);
  assertEquals(systemProblems({ ...ok, name: "   " }), ["nameRequired"]);
  assertEquals(systemProblems({ ...ok, name: "x".repeat(201) }), [
    "nameTooLong",
  ]);
  assertEquals(systemProblems({ ...ok, name: "x".repeat(200) }), []);
  for (
    const slots of ["", "0", "101", "-1", "1.5", "1e2", "abc", " ", "1000"]
  ) {
    assertEquals(parsedSlots(slots), null, JSON.stringify(slots));
    assertEquals(systemProblems({ ...ok, slots }), ["slotsInvalid"]);
  }
  for (
    const [text, value] of [["1", 1], [" 7 ", 7], ["100", 100], [
      "042",
      42,
    ]] as const
  ) {
    assertEquals(parsedSlots(text), value, text);
  }
  assertEquals(systemProblems({ ...ok, name: "", slots: "0" }), [
    "nameRequired",
    "slotsInvalid",
  ]);
});

test("a system is required: none chosen, or one Bakery cannot set up, is the same problem", () => {
  const ok = {
    ...initialAnswers(),
    name: "build-box-01",
    os: "linux" as const,
    architecture: "x64",
  };
  assertEquals(systemProblems(ok), []);
  assertEquals(systemProblems({ ...ok, os: null, architecture: "" }), [
    "systemRequired",
  ]);
  assertEquals(systemProblems({ ...ok, os: "macos", architecture: "arm64" }), [
    "systemRequired",
  ]);
  // Shown in the order the fields are: name, system, tasks at once.
  assertEquals(
    systemProblems({ ...ok, name: "", os: null, architecture: "", slots: "0" }),
    ["nameRequired", "systemRequired", "slotsInvalid"],
  );
});

test("the enrollment is made only from complete answers, with the capabilities a coding machine needs and no agent named", () => {
  const complete = {
    name: "  build-arm-01 ",
    os: "linux" as const,
    architecture: "arm64",
    slots: "2",
  };
  assertEquals(enrollmentInput(complete), {
    name: "build-arm-01",
    os: "linux",
    architecture: "arm64",
    capabilities: ["git", "shell", "web", "model", "reviewer"],
    slots: 2,
  });
  assertEquals(enrollmentInput({ ...complete, name: "" }), null);
  assertEquals(enrollmentInput({ ...complete, slots: "0" }), null);
  assertEquals(enrollmentInput({ ...complete, architecture: "  " }), null);
  assertEquals(
    enrollmentInput({ ...complete, os: null, architecture: "" }),
    null,
  );
  // Linux on x86_64 is supported: the row's stored form is x64.
  assertEquals(
    enrollmentInput({ ...complete, architecture: "x64" })?.architecture,
    "x64",
  );
  // A system without an installer never makes a setup, whatever else is filled in.
  for (
    const [os, architecture] of [
      ["linux", "riscv64"],
      ["macos", "arm64"],
      ["macos", "x86_64"],
      ["windows", "x86_64"],
    ] as const
  ) {
    assertEquals(
      enrollmentInput({ ...complete, os: os as "linux", architecture }),
      null,
      `${os} ${architecture}`,
    );
  }
});

test("the worker settings name the machine, its slots and where agents work, no agent, and never the setup code", () => {
  const settings = workerEnvironment({
    serverUrl: "https://bakery.example",
    input: enrollmentInput({
      name: "ci-linux-02",
      os: "linux",
      architecture: "arm64",
      slots: "3",
    })!,
  });
  assertEquals(settings.split("\n"), [
    "BAKERY_SERVER_URL=https://bakery.example",
    "BAKERY_WORKER_STATE_DIR=/var/lib/bakery/worker",
    "BAKERY_WORKER_ENROLLMENT_TOKEN_FILE=/var/lib/bakery/worker/enrollment-token",
    "BAKERY_WORKER_NAME=ci-linux-02",
    "BAKERY_WORKER_SLOTS=3",
    "BAKERY_WORKER_CAPABILITIES=git,shell,web,model,reviewer",
    "BAKERY_WORKER_AGENT_WORKSPACE=/workspace/repository",
  ]);
  assertEquals(/TOKEN=|TOKEN_FD|enrollmentToken/.test(settings), false);
});

test("a machine name the settings file could misread is quoted so the service reads it back exactly", () => {
  const line = (name: string) =>
    workerEnvironment({
      serverUrl: "https://bakery.example",
      input: enrollmentInput({
        name,
        os: "linux",
        architecture: "arm64",
        slots: "1",
      })!,
    }).split("\n").find((entry) => entry.startsWith("BAKERY_WORKER_NAME="));
  // Plain names stay as they are.
  assertEquals(line("ci-linux-02"), "BAKERY_WORKER_NAME=ci-linux-02");
  // A space, an apostrophe, a double quote, a hash or a trailing backslash.
  assertEquals(line("Alex's box"), 'BAKERY_WORKER_NAME="Alex\'s box"');
  assertEquals(
    line('the "big" one'),
    'BAKERY_WORKER_NAME="the \\"big\\" one"',
  );
  assertEquals(line("build #2"), 'BAKERY_WORKER_NAME="build #2"');
  assertEquals(line("path\\"), 'BAKERY_WORKER_NAME="path\\\\"');
  // Escapes do not pile up: a backslash before a quote keeps both.
  assertEquals(line('a\\"b'), 'BAKERY_WORKER_NAME="a\\\\\\"b"');
  // A line break cannot be in a value.
  assertEquals(environmentValue("one\ntwo"), '"one two"');
});

test("the setup code is typed into a file only its owner can read, and a Linux worker starts as its service", () => {
  const save = saveSetupCodeCommand();
  assertEquals(save.split("\n"), [
    "mkdir -p /var/lib/bakery/worker",
    "umask 077",
    "cat > /var/lib/bakery/worker/enrollment-token",
  ]);
  // The command names the file, never a code: nothing secret is in it.
  assertEquals(/[A-Za-z0-9_-]{24,}/.test(save.replace(/[\/.]/g, " ")), false);
  assertEquals(
    startWorkerCommand("linux"),
    "sudo systemctl enable --now bakery-worker",
  );
  assertEquals(startWorkerCommand("macos"), null);
});

test("the install step counts whole minutes left and reads the enrollment's state against the clock", () => {
  const now = Date.parse("2026-01-01T00:00:00.000Z");
  assertEquals(minutesLeft("2026-01-01T00:30:00.000Z", now), 30);
  // A page that showed the code a moment late still reads the whole ten minutes,
  // and one that is nearly out never reads zero while it still works.
  assertEquals(minutesLeft("2026-01-01T00:10:00.200Z", now), 10);
  assertEquals(minutesLeft("2026-01-01T00:09:59.000Z", now), 10);
  assertEquals(minutesLeft("2026-01-01T00:00:01.000Z", now), 1);
  assertEquals(minutesLeft("2026-01-01T00:00:00.000Z", now), 0);
  assertEquals(minutesLeft("2025-12-31T23:00:00.000Z", now), 0);
  assertEquals(minutesLeft("not a date", now), 0);
  const live = "2026-01-01T00:30:00.000Z";
  assertEquals(
    installState({ state: "pending", expiresAt: live }, now),
    "waiting",
  );
  assertEquals(
    installState({ state: "consumed", expiresAt: live }, now),
    "connected",
  );
  assertEquals(
    installState({ state: "canceled", expiresAt: live }, now),
    "canceled",
  );
  assertEquals(
    installState({ state: "expired", expiresAt: live }, now),
    "expired",
  );
  // Pending but past its time: expired, whatever the server has not yet marked.
  assertEquals(
    installState(
      { state: "pending", expiresAt: "2025-12-31T23:59:59.000Z" },
      now,
    ),
    "expired",
  );
  // A connected machine stays connected even after the code's time is up.
  assertEquals(
    installState(
      { state: "consumed", expiresAt: "2025-12-31T23:00:00.000Z" },
      now,
    ),
    "connected",
  );
});
