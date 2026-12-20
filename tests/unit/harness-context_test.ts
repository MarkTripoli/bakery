/**
 * What a coding harness does with the inputs a step declared (#527).
 *
 * Each case names the rule it holds: a step without pins is untouched, pinned
 * bytes become files plus an index in the prompt, a byte that is not the pinned
 * byte refuses the attempt, and a harness with no way to read the pins refuses
 * rather than starting without them.
 */

import { assert, assertEquals, assertFalse } from "../helpers/assert.ts";
import type { JobAssignment } from "../../apps/worker/src/types.ts";
import type { WorkerContextInput } from "../../apps/worker/src/client.ts";
import { sha256Hex } from "../../apps/worker/src/harness-common.ts";
import { prepareHarnessContext } from "../../apps/worker/src/harness-context.ts";
import { INLINE_SKILL_BYTES_MAX } from "../../apps/worker/src/harness-skills.ts";
import { pinnedSkill } from "../helpers/harness-skill-fixture.ts";
import { localAssignment } from "../helpers/worker-execution/recovery-support.ts";
import { rm, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readdirSync } from "node:fs";
import { makeTempDir } from "../helpers/temp.ts";
import { test } from "node:test";

const encoder = new TextEncoder();

type Pin = NonNullable<JobAssignment["contextInputs"]>[number];

async function pinned(
  slot: string,
  path: string,
  text: string,
): Promise<{ pin: Pin; served: WorkerContextInput }> {
  const bytes = encoder.encode(text);
  const digest = await sha256Hex(bytes);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return {
    pin: {
      entryKind: "file",
      slot,
      path,
      digest,
      sizeBytes: bytes.length,
      mediaType: "text/markdown",
    },
    served: {
      artifactVersionId: crypto.randomUUID(),
      artifactId: crypto.randomUUID(),
      digest,
      sizeBytes: bytes.length,
      mediaType: "text/markdown",
      contentBase64: btoa(binary),
    },
  };
}

function withPins(pins: readonly Pin[]): JobAssignment {
  return { ...localAssignment(), contextInputs: [...pins] } as JobAssignment;
}

async function scratch(): Promise<string> {
  return await makeTempDir({ prefix: "harness-context-" });
}

test("a step with no pinned inputs is left exactly as it was", async () => {
  const root = await scratch();
  try {
    let reads = 0;
    const result = await prepareHarnessContext({
      assignment: localAssignment(),
      attemptRoot: root,
      goal: "Implement the plan.",
      workDir: "/work",
      readAttemptContext: () => {
        reads++;
        return Promise.resolve({ inputs: [], facts: null });
      },
    });
    assertEquals(result, {
      ok: true,
      promptSection: "",
      documentSection: "",
      skillSection: "",
      skillDirectories: [],
    });
    assertEquals(reads, 0, "nothing is read for a step with no pins");
    assertEquals(
      [...readdirSync(root, { withFileTypes: true })],
      [],
      "no directory is created",
    );
  } finally {
    await rm(root, { recursive: true });
  }
});

test("pinned inputs become files and an index that names every slot", async () => {
  const root = await scratch();
  try {
    const plan = await pinned("plan", "plan.md", "# The plan");
    const brief = await pinned("brief", "brief.md", "# The brief");
    const result = await prepareHarnessContext({
      assignment: withPins([plan.pin, brief.pin]),
      attemptRoot: root,
      goal: "Implement the plan.",
      workDir: "/work",
      readAttemptContext: () =>
        Promise.resolve({
          inputs: [plan.served, brief.served],
          facts: null,
        }),
    });
    assert(result.ok);
    assertEquals(result.contextDir, `${root}/context`);
    assertEquals(
      await readFile(`${root}/context/plan.md`, "utf8"),
      "# The plan",
    );
    assertEquals(
      await readFile(`${root}/context/brief.md`, "utf8"),
      "# The brief",
    );
    for (const { pin } of [plan, brief]) {
      assert(result.promptSection.includes(pin.slot), `${pin.slot} named`);
      assert(result.promptSection.includes(pin.path), `${pin.path} named`);
      assert(result.promptSection.includes(pin.digest), `${pin.slot} digest`);
    }
    assert(
      result.promptSection.includes(`${root}/context`),
      "the prompt says where the directory is",
    );
  } finally {
    await rm(root, { recursive: true });
  }
});

test("the facts the read carries reach the index the agent reads", async () => {
  const root = await scratch();
  try {
    const plan = await pinned("plan", "plan.md", "# The plan");
    const result = await prepareHarnessContext({
      assignment: withPins([plan.pin]),
      attemptRoot: root,
      goal: "Implement the plan.",
      workDir: "/work",
      readAttemptContext: () =>
        Promise.resolve({
          inputs: [plan.served],
          facts: {
            facts: [{
              wording: "Tests run with pnpm.",
              recordedAt: "2026-11-20",
            }],
            omitted: 4,
          },
        }),
    });
    assert(result.ok);
    assertEquals(
      await readFile(`${root}/context/CONTEXT.md`, "utf8").then((text) =>
        text.includes("Tests run with pnpm.")
      ),
      true,
    );
    assertEquals(
      result.promptSection.includes("Tests run with pnpm."),
      true,
    );
    assertEquals(
      result.promptSection.includes(
        "4 more facts were left out to stay inside this step's limit.",
      ),
      true,
    );
  } finally {
    await rm(root, { recursive: true });
  }
});

test("bytes that are not the pinned bytes refuse the attempt", async () => {
  const root = await scratch();
  try {
    const plan = await pinned("plan", "plan.md", "# The plan");
    const swapped = {
      ...plan.served,
      contentBase64: btoa("# Some other plan"),
    };
    const result = await prepareHarnessContext({
      assignment: withPins([plan.pin]),
      attemptRoot: root,
      goal: "Implement the plan.",
      workDir: "/work",
      readAttemptContext: () =>
        Promise.resolve({ inputs: [swapped], facts: null }),
    });
    assertFalse(result.ok);
    if (result.ok) throw new Error("unreachable");
    assertEquals(result.code, "CONTEXT_UNMATERIALIZABLE");
    assertEquals(result.retryable, false);
    assert(result.detail.includes("plan"), "the fault names the slot");
  } finally {
    await rm(root, { recursive: true });
  }
});

test("pins with no reader refuse the attempt instead of starting without them", async () => {
  const plan = await pinned("plan", "plan.md", "# The plan");
  const result = await prepareHarnessContext({
    assignment: withPins([plan.pin]),
    attemptRoot: "/never-created",
    goal: "Implement the plan.",
    workDir: "/work",
  });
  assertFalse(result.ok);
  if (result.ok) throw new Error("unreachable");
  assertEquals(result.code, "CONTEXT_READER_MISSING");
  assertEquals(result.retryable, false);
});

test("a reader that cannot reach the server is a retryable fault", async () => {
  const root = await scratch();
  try {
    const plan = await pinned("plan", "plan.md", "# The plan");
    const result = await prepareHarnessContext({
      assignment: withPins([plan.pin]),
      attemptRoot: root,
      goal: "Implement the plan.",
      workDir: "/work",
      readAttemptContext: () => Promise.reject(new Error("connection reset")),
    });
    assertFalse(result.ok);
    if (result.ok) throw new Error("unreachable");
    assertEquals(result.code, "CONTEXT_UNREADABLE");
    assertEquals(result.retryable, true);
    assert(result.detail.includes("connection reset"));
  } finally {
    await rm(root, { recursive: true });
  }
});

function deadlineError(): Error {
  return Object.assign(new Error("WORKER_REQUEST_DEADLINE"), {
    code: "WORKER_REQUEST_DEADLINE",
    retryable: true,
  });
}

test("a read that hits the deadline is retried and the step proceeds", async () => {
  const root = await scratch();
  try {
    const plan = await pinned("plan", "plan.md", "# The plan");
    const waits: number[] = [];
    let reads = 0;
    const result = await prepareHarnessContext({
      assignment: withPins([plan.pin]),
      attemptRoot: root,
      goal: "Implement the plan.",
      workDir: "/work",
      sleep: (ms) => {
        waits.push(ms);
        return Promise.resolve();
      },
      readAttemptContext: () => {
        reads++;
        return reads === 1
          ? Promise.reject(deadlineError())
          : Promise.resolve({ inputs: [plan.served], facts: null });
      },
    });
    assert(result.ok);
    assertEquals(reads, 2);
    assertEquals(waits.length, 1);
    assertEquals(
      await readFile(`${root}/context/plan.md`, "utf8"),
      "# The plan",
    );
  } finally {
    await rm(root, { recursive: true });
  }
});

test("a read that times out on every attempt fails after one retry, so step-level retries do not multiply it further", async () => {
  const root = await scratch();
  try {
    const plan = await pinned("plan", "plan.md", "# The plan");
    let reads = 0;
    const result = await prepareHarnessContext({
      assignment: withPins([plan.pin]),
      attemptRoot: root,
      goal: "Implement the plan.",
      workDir: "/work",
      sleep: () => Promise.resolve(),
      readAttemptContext: () => {
        reads++;
        return Promise.reject(deadlineError());
      },
    });
    assertFalse(result.ok);
    if (result.ok) throw new Error("unreachable");
    assertEquals(result.code, "CONTEXT_UNREADABLE");
    assertEquals(reads, 2);
    assert(result.detail.includes("after 2 attempts"));
    assertEquals(result.retryable, true);
  } finally {
    await rm(root, { recursive: true });
  }
});

test("a read refused for a reason a retry cannot change is not retried", async () => {
  const root = await scratch();
  try {
    const plan = await pinned("plan", "plan.md", "# The plan");
    let reads = 0;
    const result = await prepareHarnessContext({
      assignment: withPins([plan.pin]),
      attemptRoot: root,
      goal: "Implement the plan.",
      workDir: "/work",
      sleep: () => Promise.resolve(),
      readAttemptContext: () => {
        reads++;
        return Promise.reject(
          Object.assign(new Error("not found"), {
            code: "WORKER_HTTP_NOT_FOUND",
            retryable: false,
          }),
        );
      },
    });
    assertFalse(result.ok);
    assertEquals(reads, 1);
  } finally {
    await rm(root, { recursive: true });
  }
});

test("pinned skills with no verified copy refuse the attempt instead of starting without them", async () => {
  const root = await scratch();
  try {
    const { assignment, prepared } = await pinnedSkill(
      `${root}/state`,
      localAssignment(),
    );
    for (
      const missing of [
        { stateDir: `${root}/state` },
        { preparedSkills: prepared },
        { stateDir: `${root}/elsewhere`, preparedSkills: prepared },
      ]
    ) {
      const result = await prepareHarnessContext({
        assignment,
        attemptRoot: root,
        goal: "Implement the plan.",
        workDir: "/work",
        ...missing,
      });
      assertFalse(result.ok);
      if (result.ok) throw new Error("unreachable");
      assertEquals(result.code, "SKILLS_UNAVAILABLE");
      assertEquals(result.retryable, false);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a skill too long for the prompt is named by file, and refuses a step that cannot read it", async () => {
  const root = await scratch();
  try {
    const { assignment, prepared } = await pinnedSkill(
      `${root}/state`,
      localAssignment(),
    );
    const entry = join(prepared.roots[0].rootPath, "SKILL.md");
    await writeFile(entry, "x".repeat(INLINE_SKILL_BYTES_MAX + 1));
    const options = {
      assignment,
      attemptRoot: root,
      goal: "Implement the plan.",
      workDir: "/work",
      stateDir: `${root}/state`,
      preparedSkills: prepared,
    };
    const named = await prepareHarnessContext(options);
    assert(named.ok);
    if (!named.ok) throw new Error("unreachable");
    assert(named.promptSection.includes(`Read ${entry} before you start.`));
    assertFalse(named.promptSection.includes("xxxx"));
    const refused = await prepareHarnessContext({
      ...options,
      canReadFiles: false,
    });
    assertFalse(refused.ok);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the worker main wires the attempt-context reader into every coding harness", async () => {
  const main = await readFile(
    new URL("../../apps/worker/src/main.ts", import.meta.url),
    "utf8",
  );
  for (const name of ["Claude", "Pi", "Codex"]) {
    const start = main.indexOf(`create${name}HarnessExecutor({`);
    assert(start >= 0, `main builds the ${name} harness`);
    const end = main.indexOf("inner: checkedExecutor", start);
    assert(end > start, `the ${name} harness wraps the checked executor`);
    assert(
      main.slice(start, end).includes("readAttemptContext,"),
      `the ${name} harness gets readAttemptContext`,
    );
  }
});
