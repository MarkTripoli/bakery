import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  hostAllowedCapabilities,
  hostSatisfiedCapabilities,
} from "../../packages/contracts/src/workflow-action-registry.ts";
import { hostMeetsJobRequirements } from "../../packages/persistence/src/job-platform.ts";

test("a Claude enrollment allows the tool gateway its worker advertises", () => {
  assertEquals(hostAllowedCapabilities(["git", "claude"], []), [
    "git",
    "claude",
    "tool-gateway",
  ]);
  assertEquals(hostAllowedCapabilities(["claude-code"], []), [
    "claude-code",
    "tool-gateway",
  ]);
  assertEquals(hostAllowedCapabilities(["claude", "tool-gateway"], []), [
    "claude",
    "tool-gateway",
  ]);
});

test("an enrollment without Claude allows no tool gateway", () => {
  assertEquals(hostAllowedCapabilities(["git", "codex"], []), ["git", "codex"]);
  assertEquals(hostAllowedCapabilities([], []), []);
});

test("a worker that runs Claude Code gets the tool gateway without a Claude enrollment", () => {
  assertEquals(
    hostAllowedCapabilities(["git", "model"], [
      "git",
      "harness:claude_code",
      "tool-gateway",
    ]),
    ["git", "model", "harness:claude_code", "tool-gateway"],
  );
  assertEquals(
    hostAllowedCapabilities(["git", "model"], ["git", "tool-gateway"]),
    ["git", "model"],
  );
});

test("every coding agent a worker advertises is allowed beyond its enrollment", () => {
  assertEquals(
    hostAllowedCapabilities(["git", "model", "harness:codex"], [
      "git",
      "model",
      "harness:codex",
      "harness:claude_code",
      "harness:pi",
    ]),
    [
      "git",
      "model",
      "harness:codex",
      "harness:claude_code",
      "harness:pi",
      "tool-gateway",
    ],
  );
  assertEquals(
    hostAllowedCapabilities(["git", "model"], ["git", "harness:codex"]),
    ["git", "model", "harness:codex"],
  );
});

test("an advertised capability that is not a coding agent stays outside the enrollment", () => {
  assertEquals(
    hostAllowedCapabilities(["git", "model"], [
      "git",
      "ios",
      "harness:unknown",
      "tool-gateway",
    ]),
    ["git", "model"],
  );
});

test("a pre-gateway Claude host meets a design step's paper requirement at attempt start", () => {
  const design = { capabilities: ["paper"] };
  assertEquals(
    hostMeetsJobRequirements(design, {
      id: "00000000-0000-4000-8000-0000000000a1",
      os: "linux",
      capabilities: ["claude"],
    }),
    true,
  );
  assertEquals(
    hostMeetsJobRequirements(design, {
      id: "00000000-0000-4000-8000-0000000000a1",
      os: "linux",
      capabilities: ["codex"],
    }),
    false,
  );
  assertEquals(hostSatisfiedCapabilities(["codex"]).includes("paper"), false);
});

test("a host whose record lists Claude Code meets a design step's paper requirement", () => {
  const design = { capabilities: ["paper"] };
  assertEquals(
    hostMeetsJobRequirements(design, {
      id: "00000000-0000-4000-8000-0000000000a1",
      os: "linux",
      capabilities: ["git", "harness:claude_code"],
    }),
    true,
  );
  assertEquals(
    hostMeetsJobRequirements(design, {
      id: "00000000-0000-4000-8000-0000000000a1",
      os: "linux",
      capabilities: ["git", "harness:codex"],
    }),
    false,
  );
});
