import { assertEquals, assertThrows } from "@std/assert";
import { StandardError } from "../../packages/contracts/src/http.ts";
import {
  type AgentSetting,
  applyAgentSettingChange,
  newlyDetectedAgentSettings,
  reconcileDetectedAgentSettings,
} from "../../packages/persistence/src/worker-agent-settings.ts";
import {
  agentVersionIsNewer,
  workerAgentStatus,
} from "../../packages/contracts/src/coding-agents.ts";

function setting(
  agentKey: string,
  position: number,
  options: Partial<AgentSetting> = {},
): AgentSetting {
  return {
    agentKey,
    enabled: true,
    position,
    isDefault: false,
    autoUpdate: false,
    detected: true,
    ...options,
  };
}

const machine = [
  setting("claude_code", 1, { isDefault: true }),
  setting("codex", 2),
  setting("pi", 3),
];

function summary(settings: readonly AgentSetting[]) {
  return settings.map((entry) =>
    `${entry.position}:${entry.agentKey}:${entry.enabled ? "on" : "off"}${
      entry.isDefault ? ":default" : ""
    }`
  );
}

function refusedWith(code: string, run: () => unknown) {
  const error = assertThrows(run, StandardError);
  assertEquals(error.code, code);
}

Deno.test("the first detected agent becomes the default and later ones join the end of the order", () => {
  assertEquals(
    summary(newlyDetectedAgentSettings([], ["claude_code", "codex"])),
    ["1:claude_code:on:default", "2:codex:on"],
  );
  assertEquals(
    summary(
      newlyDetectedAgentSettings(machine.slice(0, 2), [
        "claude_code",
        "codex",
        "pi",
        "pi",
      ]),
    ),
    ["3:pi:on"],
  );
});

Deno.test("an agent detected on a machine with every agent turned off becomes the default", () => {
  assertEquals(
    summary(
      newlyDetectedAgentSettings([setting("codex", 1, { enabled: false })], [
        "pi",
      ]),
    ),
    ["2:pi:on:default"],
  );
});

Deno.test("making an agent the default leaves exactly one default", () => {
  assertEquals(
    summary(applyAgentSettingChange(machine, "codex", { isDefault: true })),
    ["1:claude_code:on", "2:codex:on:default", "3:pi:on"],
  );
});

Deno.test("a disabled agent cannot be made the default", () => {
  const codexOff = applyAgentSettingChange(machine, "codex", {
    enabled: false,
  });
  refusedWith(
    "UNPROCESSABLE",
    () => applyAgentSettingChange(codexOff, "codex", { isDefault: true }),
  );
  refusedWith(
    "UNPROCESSABLE",
    () =>
      applyAgentSettingChange(machine, "codex", {
        enabled: false,
        isDefault: true,
      }),
  );
});

Deno.test("clearing the current default without choosing another is refused", () => {
  refusedWith(
    "UNPROCESSABLE",
    () => applyAgentSettingChange(machine, "claude_code", { isDefault: false }),
  );
  assertEquals(
    summary(applyAgentSettingChange(machine, "codex", { isDefault: false })),
    summary(machine),
  );
});

Deno.test("turning off the default moves it to the next agent that is on, after the old default", () => {
  const reordered = applyAgentSettingChange(machine, "pi", { position: 1 });
  assertEquals(
    summary(applyAgentSettingChange(reordered, "claude_code", {
      enabled: false,
    })),
    ["1:pi:on", "2:claude_code:off", "3:codex:on:default"],
  );
  const codexDefault = [
    setting("claude_code", 1),
    setting("codex", 2, { isDefault: true }),
    setting("pi", 3),
  ];
  assertEquals(
    summary(applyAgentSettingChange(codexDefault, "codex", { enabled: false })),
    ["1:claude_code:on", "2:codex:off", "3:pi:on:default"],
  );
  const lastDefault = [
    setting("claude_code", 1),
    setting("codex", 2),
    setting("pi", 3, { isDefault: true }),
  ];
  assertEquals(
    summary(applyAgentSettingChange(lastDefault, "pi", { enabled: false })),
    ["1:claude_code:on:default", "2:codex:on", "3:pi:off"],
  );
});

Deno.test("a default the latest report leaves out moves to the next agent that is on and detected", () => {
  const settings = [
    setting("claude_code", 1),
    setting("codex", 2, { isDefault: true }),
    setting("pi", 3, { enabled: false }),
    setting("gemini", 4),
  ];
  assertEquals(
    summary(
      reconcileDetectedAgentSettings(settings, ["claude_code", "pi", "gemini"]),
    ),
    [
      "1:claude_code:on",
      "2:codex:on",
      "3:pi:off",
      "4:gemini:on:default",
    ],
  );
  assertEquals(
    summary(reconcileDetectedAgentSettings(settings, [])),
    ["1:claude_code:on", "2:codex:on", "3:pi:off", "4:gemini:on"],
  );
  assertEquals(
    summary(reconcileDetectedAgentSettings(settings, ["codex", "claude_code"])),
    ["1:claude_code:on", "2:codex:on:default", "3:pi:off", "4:gemini:on"],
  );
});

Deno.test("an agent the machine no longer detects cannot be made the default and is skipped when it moves", () => {
  const codexGone = [
    setting("claude_code", 1, { isDefault: true }),
    setting("codex", 2, { detected: false }),
    setting("pi", 3),
  ];
  refusedWith(
    "UNPROCESSABLE",
    () => applyAgentSettingChange(codexGone, "codex", { isDefault: true }),
  );
  assertEquals(
    summary(applyAgentSettingChange(codexGone, "claude_code", {
      enabled: false,
    })),
    ["1:claude_code:off", "2:codex:on", "3:pi:on:default"],
  );
});

Deno.test("turning off the last enabled agent is allowed and leaves no default", () => {
  const onlyClaude = [
    setting("claude_code", 1, { isDefault: true }),
    setting("codex", 2, { enabled: false }),
  ];
  assertEquals(
    summary(applyAgentSettingChange(onlyClaude, "claude_code", {
      enabled: false,
    })),
    ["1:claude_code:off", "2:codex:off"],
  );
});

Deno.test("turning an agent back on when none is the default makes it the default", () => {
  const allOff = [
    setting("claude_code", 1, { enabled: false }),
    setting("codex", 2, { enabled: false }),
  ];
  assertEquals(
    summary(applyAgentSettingChange(allOff, "codex", { enabled: true })),
    ["1:claude_code:off", "2:codex:on:default"],
  );
});

Deno.test("moving an agent renumbers the order densely", () => {
  assertEquals(
    summary(applyAgentSettingChange(machine, "claude_code", { position: 3 })),
    ["1:codex:on", "2:pi:on", "3:claude_code:on:default"],
  );
  assertEquals(
    summary(applyAgentSettingChange(machine, "pi", { position: 99 })),
    summary(machine),
  );
  const gapped = [
    setting("claude_code", 4, { isDefault: true }),
    setting("pi", 9),
  ];
  assertEquals(
    summary(applyAgentSettingChange(gapped, "pi", { position: 1 })),
    ["1:pi:on", "2:claude_code:on:default"],
  );
  refusedWith(
    "UNPROCESSABLE",
    () => applyAgentSettingChange(machine, "pi", { position: 0 }),
  );
});

Deno.test("auto-update changes only the named agent", () => {
  const next = applyAgentSettingChange(machine, "codex", { autoUpdate: true });
  assertEquals(next.map((entry) => entry.autoUpdate), [false, true, false]);
});

Deno.test("an agent the machine has no row for is not found", () => {
  refusedWith(
    "RESOURCE_NOT_FOUND",
    () => applyAgentSettingChange(machine, "acp:other", { enabled: false }),
  );
});

Deno.test("an agent row reads one status from its detection", () => {
  const detection = {
    detected: true,
    support: "supported",
    signIn: "signed_in",
    version: "2.1.50",
    latestVersion: null,
  };
  assertEquals(workerAgentStatus(detection), "ready");
  assertEquals(
    workerAgentStatus({ ...detection, latestVersion: "2.2.0" }),
    "update_available",
  );
  assertEquals(
    workerAgentStatus({ ...detection, latestVersion: "2.1.50" }),
    "ready",
  );
  assertEquals(
    workerAgentStatus({ ...detection, signIn: "unknown" }),
    "sign_in",
  );
  assertEquals(
    workerAgentStatus({ ...detection, support: "unsupported" }),
    "unsupported_version",
  );
  assertEquals(
    workerAgentStatus({ ...detection, detected: false }),
    "not_detected",
  );
  assertEquals(agentVersionIsNewer("0.44.10", "0.44.9"), true);
  assertEquals(agentVersionIsNewer("unknown", "0.44.9"), false);
});

Deno.test("an ACP agent cannot be made the default", () => {
  assertThrows(
    () =>
      applyAgentSettingChange(
        [
          setting("claude_code", 1, { isDefault: true }),
          setting("acp:gemini", 2),
        ],
        "acp:gemini",
        { isDefault: true },
      ),
    StandardError,
  );
});

Deno.test("turning off the only built-in agent leaves no default even with an ACP agent on", () => {
  const after = applyAgentSettingChange(
    [
      setting("claude_code", 1, { isDefault: true }),
      setting("acp:gemini", 2),
    ],
    "claude_code",
    { enabled: false },
  );
  assertEquals(after.map((each) => each.isDefault), [false, false]);
});

Deno.test("an ACP agent detected first does not become the default", () => {
  const after = reconcileDetectedAgentSettings([], ["acp:gemini", "codex"]);
  assertEquals(
    after.map((each) => [each.agentKey, each.isDefault]),
    [["acp:gemini", false], ["codex", true]],
  );
});
