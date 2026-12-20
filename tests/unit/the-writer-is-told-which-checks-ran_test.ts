import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  evidenceInputPrompt,
  renderEvidenceTable,
} from "../../packages/contracts/src/evidence-table.ts";
import { descriptionEvidenceRefusalOf } from "../../apps/server/src/modules/delivery/description-evidence-gate.ts";
import {
  pullRequestEvidencePrompt,
  type VerificationEvidence,
} from "../../apps/server/src/modules/delivery/verification-evidence.ts";

const HEAD = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

function check(checkId: string) {
  return {
    checkId,
    mode: "require",
    status: "passed",
    reason: "passed",
    exitCode: 0,
    blocking: false,
  };
}

function evidenceOf(checkIds: readonly string[]): VerificationEvidence {
  return {
    revision: HEAD,
    candidateHeadSha: HEAD,
    checksBlocked: false,
    checks: checkIds.map(check),
    review: null,
  };
}

function description(body: string): string {
  return `Title: fix(delivery): wait before retrying\n\n## Purpose\n\nx\n\n${body}\n\n## Verification\n\n- [ ] x\n`;
}

test("a head where only routine checks ran names them but keeps them out of the table", () => {
  const prompt = pullRequestEvidencePrompt(
    evidenceOf(["install", "format", "lint", "typecheck"]),
  );
  assert(
    prompt.includes(
      "Checks that ran at this head: install, format, lint, typecheck.",
    ),
  );
  for (const checkId of ["install", "format", "lint", "typecheck"]) {
    assert(!prompt.includes(`| ${checkId} |`), checkId);
  }
  assert(prompt.includes("out of the Evidence section"));
});

test("a head with a test check shows the table and names the checks", () => {
  const prompt = pullRequestEvidencePrompt(evidenceOf(["lint", "unit"]));
  assert(!prompt.includes("| lint |"));
  assert(prompt.includes("| unit |"));
  assert(prompt.includes("Checks that ran at this head: lint, unit."));
});

test("an approved review is its own row when only routine checks ran", () => {
  const input = {
    checks: ["install", "format", "lint", "typecheck"].map((checkId) => ({
      checkId,
      command: `deno task ${checkId}`,
      exitCode: 0,
      result: "passed",
    })),
    review: { verdict: "approved", link: "/v1/runs/r/reviews#c" },
  };
  const rows = renderEvidenceTable(input).split("\n");
  assertEquals(rows.length, 7);
  assertEquals(
    rows[6],
    "| independent review | none | none | [approved](/v1/runs/r/reviews#c) |",
  );
  assertEquals(
    descriptionEvidenceRefusalOf(
      description(`## Evidence @ aaaaaaa\n\n${renderEvidenceTable(input)}`),
      input,
    ),
    null,
  );
});

test("a review with no checks still produces the review row", () => {
  const input = {
    checks: [],
    review: { verdict: "approved", link: "/v1/runs/r/reviews#c" },
  };
  assert(
    renderEvidenceTable(input).includes(
      "| independent review | none | none | [approved](/v1/runs/r/reviews#c) |",
    ),
  );
});

test("a table missing the review row is refused", () => {
  const input = {
    checks: [],
    review: { verdict: "approved", link: "/v1/runs/r/reviews#c" },
  };
  const refusal = descriptionEvidenceRefusalOf(
    description("## Evidence @ aaaaaaa\n\nNothing to show."),
    input,
  );
  assert(refusal?.startsWith("description_evidence_table_mismatch: "));
});

test("a head with no checks and no review keeps the original sentence", () => {
  assertEquals(
    evidenceInputPrompt({ checks: [], review: null }),
    "Bakery recorded no check or review result for this head. Claim no pass and no approval.",
  );
});

test("a description claiming a test pass nobody ran is refused with the reason", () => {
  const recorded = { checks: [], review: null };
  const refusal = descriptionEvidenceRefusalOf(
    description("## Evidence @ aaaaaaa\n\nThe unit test passes."),
    recorded,
  );
  assert(refusal?.startsWith("description_claims_pass_without_result: "));
});

test("a rewrite without the claim is accepted", () => {
  const recorded = { checks: [], review: null };
  assertEquals(
    descriptionEvidenceRefusalOf(
      description(
        "## Evidence @ aaaaaaa\n\nNo test ran. Preview check pending.",
      ),
      recorded,
    ),
    null,
  );
});

test("a description that copies the recorded table is accepted", () => {
  const recorded = {
    checks: [
      {
        checkId: "unit",
        command: "deno task unit",
        exitCode: 0,
        result: "passed",
      },
    ],
    review: null,
  };
  assertEquals(
    descriptionEvidenceRefusalOf(
      description(`## Evidence @ aaaaaaa\n\n${renderEvidenceTable(recorded)}`),
      recorded,
    ),
    null,
  );
});
