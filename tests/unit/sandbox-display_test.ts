import { assertEquals } from "@std/assert";
import { createTranslator } from "@bakery/i18n";
import type {
  SandboxProvider,
  SandboxProviderList,
} from "../../apps/web/src/api/client.ts";
import {
  addableChoices,
  BLANK_SANDBOX_DRAFT,
  centsOf,
  choicesOf,
  createInput,
  draftIssues,
  draftOf,
  hasIssues,
  hoursOf,
  providersOf,
  sameDraft,
  SANDBOX_STATUS_WORDS,
  sandboxRunLine,
  type SandboxRunRecord,
  serverIssues,
  testOutcome,
  updateInput,
} from "../../apps/web/src/screens/sandbox/sandbox-display.ts";

const translate = createTranslator({ locale: "en", surface: "unit" });

const CHOICES = [
  { slug: "local-fake", name: "Local sandbox", needsHostedAccount: false },
  { slug: "e2b", name: "E2B", needsHostedAccount: true },
];

const SAVED: SandboxProvider = {
  id: "00000000-0000-4000-8000-000000000001",
  organizationId: "00000000-0000-4000-8000-000000000002",
  provider: "e2b",
  providerName: "E2B",
  region: "us-east",
  timeLimitHours: 4,
  spendCapUsdCents: 250,
  status: "not_tested",
  apiKeySet: true,
  credentialUpdatedAt: "2026-12-01T10:00:00.000Z",
  lastUsedAt: null,
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
  version: 3,
};

const LIST = {
  items: [SAVED],
  choices: [...CHOICES, { nonsense: true }],
  nextCursor: null,
} as unknown as SandboxProviderList;

Deno.test("the list keeps well-formed choices and offers only providers not yet added", () => {
  assertEquals(choicesOf(LIST), CHOICES);
  assertEquals(providersOf(LIST), [SAVED]);
  assertEquals(addableChoices(choicesOf(LIST), providersOf(LIST)), [
    CHOICES[0],
  ]);
});

Deno.test("status badges read Ready, Key rejected in danger and Not tested in neutral", () => {
  const shown = Object.fromEntries(
    Object.entries(SANDBOX_STATUS_WORDS).map((
      [status, words],
    ) => [status, [translate(words.key), words.tone]]),
  );
  assertEquals(shown, {
    ready: ["Ready", "success"],
    key_rejected: ["Key rejected", "danger"],
    not_tested: ["Not tested", "neutral"],
  });
});

Deno.test("limits accept whole hours from 1 to 168 and dollars with up to two decimals", () => {
  assertEquals(hoursOf("4"), 4);
  assertEquals(hoursOf("0"), null);
  assertEquals(hoursOf("169"), null);
  assertEquals(hoursOf("1.5"), null);
  assertEquals(centsOf("2.50"), 250);
  assertEquals(centsOf("10"), 1000);
  assertEquals(centsOf("0"), null);
  assertEquals(centsOf("1.234"), null);
  assertEquals(centsOf("1000001"), null);
});

Deno.test("a new provider needs a choice, a key when it is hosted, and valid limits", () => {
  const issues = draftIssues(
    { ...BLANK_SANDBOX_DRAFT, timeLimitHours: "", spendCapUsd: "x" },
    null,
    CHOICES,
  );
  assertEquals(
    Object.fromEntries(
      Object.entries(issues).map(([field, key]) => [field, translate(key!)]),
    ),
    {
      provider: "Choose a provider.",
      timeLimitHours: "Enter whole hours from 1 to 168.",
      spendCapUsd: "Enter an amount in US dollars, such as 10 or 2.50.",
    },
  );
  assertEquals(
    draftIssues({ ...BLANK_SANDBOX_DRAFT, provider: "e2b" }, null, CHOICES),
    { apiKey: "installation.sandbox.form.apiKeyError" },
  );
  assertEquals(
    hasIssues(
      draftIssues(
        { ...BLANK_SANDBOX_DRAFT, provider: "local-fake" },
        null,
        CHOICES,
      ),
    ),
    false,
  );
});

Deno.test("a saved key is not asked for again and is never put back in the form", () => {
  const draft = draftOf(SAVED);
  assertEquals(draft, {
    provider: "e2b",
    apiKey: "",
    region: "us-east",
    timeLimitHours: "4",
    spendCapUsd: "2.50",
  });
  assertEquals(draftIssues(draft, SAVED, CHOICES), {});
  assertEquals(
    translate("installation.sandbox.form.apiKeySaved"),
    "Saved. Enter a new key to replace it.",
  );
});

Deno.test("create sends cents and leaves out an empty region or key", () => {
  assertEquals(
    createInput(
      { ...BLANK_SANDBOX_DRAFT, provider: "local-fake", spendCapUsd: "2.5" },
      SAVED.organizationId,
    ),
    {
      organizationId: SAVED.organizationId,
      provider: "local-fake",
      timeLimitHours: 4,
      spendCapUsdCents: 250,
    },
  );
});

Deno.test("update sends only what changed, a cleared region as null, and a new key", () => {
  const draft = draftOf(SAVED);
  assertEquals(updateInput(draft, SAVED), {});
  assertEquals(sameDraft(draft, draftOf(SAVED)), true);
  assertEquals(
    updateInput(
      { ...draft, region: " ", spendCapUsd: "3", apiKey: "new-key" },
      SAVED,
    ),
    { region: null, spendCapUsdCents: 300, apiKey: "new-key" },
  );
});

Deno.test("a 422 puts each server message under its field", () => {
  assertEquals(
    serverIssues([
      { path: "/apiKey", message: "Key missing." },
      { path: "/spendCapUsdCents", message: "Too big." },
      { path: "/other", message: "ignored" },
    ]),
    { apiKey: "Key missing.", spendCapUsd: "Too big." },
  );
});

Deno.test("a test shows how long it took or the provider's reason", () => {
  const worked = testOutcome({
    ok: true,
    seconds: 3,
    reason: null,
    status: "ready",
  });
  assertEquals(worked, { kind: "worked", seconds: 3 });
  assertEquals(
    translate("installation.sandbox.test.worked", { seconds: 3 }),
    "Worked in 3 seconds.",
  );
  assertEquals(
    testOutcome({
      ok: false,
      seconds: 1,
      reason: "E2B refused the key. Enter a new key.",
      status: "key_rejected",
    }),
    { kind: "refused", reason: "E2B refused the key. Enter a new key." },
  );
});

const RECORD: SandboxRunRecord = {
  providerName: "E2B",
  deadlineAt: "2026-12-03T14:00:00.000Z",
  spendCapUsdCents: 1000,
  state: "running",
  stopReason: null,
  startFailure: null,
};

function say(record: SandboxRunRecord, values: Record<string, string> = {}) {
  const line = sandboxRunLine(record);
  if (line === null) return null;
  return translate(line.key, {
    provider: line.provider,
    ...(line.kind === "startFailed" ? { reason: line.reason } : {}),
    ...values,
  });
}

Deno.test("run lines say where the work runs, why it stopped and why it never started", () => {
  assertEquals(
    say(RECORD, { time: "2:00 PM", cost: "$10.00" }),
    "Runs in a sandbox from E2B. It stops at 2:00 PM or after $10.00, whichever comes first.",
  );
  assertEquals(
    say({ ...RECORD, stopReason: "time_limit", state: "destroyed" }),
    "Bakery stopped the E2B sandbox: it reached its time limit.",
  );
  assertEquals(
    say({ ...RECORD, stopReason: "spend_cap", state: "destroyed" }),
    "Bakery stopped the E2B sandbox: it reached its spend cap.",
  );
  assertEquals(
    say({
      ...RECORD,
      stopReason: "start_failed",
      state: "destroyed",
      startFailure: "the account is out of credit.",
    }),
    "E2B couldn't start a sandbox: the account is out of credit.",
  );
  assertEquals(say({ ...RECORD, stopReason: "finished" }), null);
  assertEquals(say({ ...RECORD, state: "destroyed" }), null);
});
