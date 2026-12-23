import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  AgentDetector,
  type AgentProbeTarget,
  type AgentProgramResult,
  type AgentProgramRunner,
  HARNESS_PROBE_INTERVAL_MS,
} from "../../apps/worker/src/agent-detection.ts";

const CLAUDE: AgentProbeTarget = {
  agentKey: "claude_code",
  executable: "/opt/agents/claude_code",
  cwd: "/srv/agent-workspace",
  environment: { HOME: "/home/someone" },
};

const EXPIRED: AgentProgramResult = {
  kind: "exited",
  code: 1,
  firstLine: null,
  lastLine: '{"is_error":true,"result":"Please run /login"}',
};

const PASSED: AgentProgramResult = {
  kind: "exited",
  code: 0,
  firstLine: null,
  lastLine: '{"is_error":false,"result":"OK"}',
};

const TIMED_OUT: AgentProgramResult = { kind: "timed_out" };

function statusRunner(): AgentProgramRunner {
  return (_target, args) =>
    Promise.resolve(
      args[0] === "--version"
        ? { kind: "exited", code: 0, firstLine: "2.1.331 (Claude Code)" }
        : { kind: "exited", code: 0, firstLine: null },
    );
}

function harness() {
  const clock = { value: 1_000_000 };
  const state = { busy: false, answer: PASSED, probes: 0 };
  const detector = new AgentDetector({
    targets: [CLAUDE],
    acpAgents: [],
    run: statusRunner(),
    realSignInRun: () => {
      state.probes += 1;
      return Promise.resolve(state.answer);
    },
    isBusy: () => state.busy,
    monotonicNow: () => clock.value,
    random: () => 0,
  });
  async function signIn() {
    await detector.detect("schedule");
    return detector.inventoryComponents()[0]?.signIn;
  }
  return { clock, state, detector, signIn };
}

test("an expired login on a signed in harness is reported signed_out", async () => {
  const world = harness();
  world.state.answer = EXPIRED;
  assertEquals(await world.signIn(), "signed_out");
  assertEquals(world.state.probes, 1);
});

test("a later passing probe reports the harness signed_in again", async () => {
  const world = harness();
  world.state.answer = EXPIRED;
  assertEquals(await world.signIn(), "signed_out");
  world.state.answer = PASSED;
  world.clock.value += HARNESS_PROBE_INTERVAL_MS;
  assertEquals(await world.signIn(), "signed_in");
});

test("a passing probe reports signed_in", async () => {
  const world = harness();
  assertEquals(await world.signIn(), "signed_in");
  assertEquals(world.state.probes, 1);
});

test("the probe is skipped while a step is running", async () => {
  const world = harness();
  world.state.busy = true;
  world.state.answer = EXPIRED;
  assertEquals(await world.signIn(), "signed_in");
  assertEquals(world.state.probes, 0);
});

test("the probe runs at most once per interval", async () => {
  const world = harness();
  await world.signIn();
  world.state.answer = EXPIRED;
  world.clock.value += HARNESS_PROBE_INTERVAL_MS - 1;
  assertEquals(await world.signIn(), "signed_in");
  assertEquals(world.state.probes, 1);
  world.clock.value += 1;
  assertEquals(await world.signIn(), "signed_out");
  assertEquals(world.state.probes, 2);
});

test("a timed out probe does not report signed_out", async () => {
  const world = harness();
  world.state.answer = TIMED_OUT;
  assertEquals(await world.signIn(), "unknown");
});
