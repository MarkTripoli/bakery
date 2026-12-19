import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { withVerificationTicksForHead } from "../../apps/server/src/modules/delivery/continued-pull-request-body.ts";

const HEAD = "62b98b0aa1b2c3d4e5f60718293a4b5c6d7e8f90";

const fresh = [
  "## Evidence @ 62b98b0aa1",
  "",
  "- New proof.",
  "",
  "## Verification",
  "",
  "- [ ] Backend verified (reviewer): contracts behave as described.",
  "- [ ] Implementation clean (reviewer): follows existing patterns.",
  "- [ ] Tests cover the change (qa): new behavior has tests.",
  "- [ ] UI verified (design-ux): no visible change.",
].join("\n");

test("a continued description keeps only the ticks that name the new head", () => {
  const previous = [
    "## Evidence @ 18a0643a29",
    "",
    "## Verification",
    "",
    "- [x] Backend verified (orch-pm) @ 62b98b0: real tests pass.",
    "- [x] Implementation clean (orch-pm) @ 18a0643: reviewer approved.",
    "- [x] Tests cover (orch-pm) @ 62B98B0: not a lowercase sha.",
    "- [ ] UI verified: N/A: no UI change.",
  ].join("\r\n");
  assertEquals(
    withVerificationTicksForHead(previous, fresh, HEAD).split("\n").slice(6),
    [
      "- [x] Backend verified (orch-pm) @ 62b98b0: real tests pass.",
      "- [ ] Implementation clean (reviewer): follows existing patterns.",
      "- [ ] Tests cover the change (qa): new behavior has tests.",
      "- [ ] UI verified (design-ux): no visible change.",
    ],
  );
});

test("a continued description keeps an unticked sign-off that names the new head", () => {
  const previous = [
    "## Verification",
    "",
    "- [ ] UI verified: N/A, no visible change; design-ux ✓ @ 62b98b0aa1",
    "- [ ] Backend verified (reviewer): not signed.",
  ].join("\n");
  assertEquals(
    withVerificationTicksForHead(previous, fresh, HEAD).split("\n").slice(6),
    [
      "- [ ] Backend verified (reviewer): contracts behave as described.",
      "- [ ] Implementation clean (reviewer): follows existing patterns.",
      "- [ ] Tests cover the change (qa): new behavior has tests.",
      "- [ ] UI verified: N/A, no visible change; design-ux ✓ @ 62b98b0aa1",
    ],
  );
});

test("a continued description matches lines by their whole label, not their first two words", () => {
  const previous = [
    "## Verification",
    "",
    "- [x] Tests cover (orch-pm) @ 62b98b0: unit tests pass.",
  ].join("\n");
  const next = [
    "## Verification",
    "",
    "- [ ] Tests cover the change (qa): new behavior has tests.",
    "- [ ] Tests cover (qa): the old label.",
  ].join("\n");
  assertEquals(
    withVerificationTicksForHead(previous, next, HEAD),
    [
      "## Verification",
      "",
      "- [ ] Tests cover the change (qa): new behavior has tests.",
      "- [x] Tests cover (orch-pm) @ 62b98b0: unit tests pass.",
    ].join("\n"),
  );
});

test("a continued description ignores ticks outside the old Verification section", () => {
  const previous = [
    "## Decisions",
    "",
    "- [x] Backend verified (orch-pm) @ 62b98b0: in the wrong section.",
    "",
    "## Verification",
    "",
    "- [ ] Backend verified (reviewer): not ticked.",
  ].join("\n");
  assertEquals(withVerificationTicksForHead(previous, fresh, HEAD), fresh);
});

test("a continued description without a Verification section is sent as written", () => {
  const previous = "## Verification\n\n- [x] Backend verified @ 62b98b0: ok.";
  assertEquals(
    withVerificationTicksForHead(previous, "## Purpose\n\nNew.", HEAD),
    "## Purpose\n\nNew.",
  );
});
