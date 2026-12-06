import { assertEquals } from "@std/assert";
import {
  parsePublicationConditions,
  publicationEvidenceRefusals,
} from "../../apps/server/src/modules/delivery/publication-evidence.ts";
import type { PgTransactionClient } from "../../apps/server/src/platform/database.ts";

const HEAD = "a".repeat(40);
const OTHER_HEAD = "b".repeat(40);
const REF = {
  artifactId: "11111111-1111-4111-8111-111111111111",
  versionId: "22222222-2222-4222-8222-222222222222",
  sha256: "c".repeat(64),
};

type Row = {
  sha256: string;
  publicationStatus: string;
  subjectHeadSha: string | null;
  metadata: Record<string, unknown> | null;
};

function transactionReading(row: Row | undefined): PgTransactionClient {
  return {
    query: () => Promise.resolve({ rows: row === undefined ? [] : [row] }),
  } as unknown as PgTransactionClient;
}

const request = (conditions: readonly string[]) => ({
  organizationId: "org",
  taskId: "task",
  headSha: HEAD,
  evidence: [REF],
  conditions,
});

const approved: Row = {
  sha256: REF.sha256,
  publicationStatus: "current",
  subjectHeadSha: HEAD,
  metadata: { documentVerdict: "approve" },
};

Deno.test("evidence written against the head with the stated verdict passes the gate", async () => {
  assertEquals(
    await publicationEvidenceRefusals(
      transactionReading(approved),
      request(["status=approve"]),
    ),
    [],
  );
});

Deno.test("a version that is not current is refused, whatever it says", async () => {
  assertEquals(
    await publicationEvidenceRefusals(
      transactionReading({ ...approved, publicationStatus: "refused" }),
      request(["status=approve"]),
    ),
    [`evidence_not_current:${REF.versionId}`],
  );
});

Deno.test("evidence written against another commit is refused as stale", async () => {
  assertEquals(
    await publicationEvidenceRefusals(
      transactionReading({ ...approved, subjectHeadSha: OTHER_HEAD }),
      request(["status=approve"]),
    ),
    [`evidence_stale:${REF.versionId}`],
  );
});

Deno.test("evidence that names no commit is refused as stale, never trusted", async () => {
  assertEquals(
    await publicationEvidenceRefusals(
      transactionReading({ ...approved, subjectHeadSha: null }),
      request([]),
    ),
    [`evidence_stale:${REF.versionId}`],
  );
});

Deno.test("a verdict that is not the required one names the unmet fact", async () => {
  assertEquals(
    await publicationEvidenceRefusals(
      transactionReading({
        ...approved,
        metadata: { documentVerdict: "changes" },
      }),
      request(["status=approve"]),
    ),
    [`evidence_fact_unmet:${REF.versionId}:status`],
  );
});

Deno.test("a document with no stated verdict cannot meet a status condition", async () => {
  assertEquals(
    await publicationEvidenceRefusals(
      transactionReading({ ...approved, metadata: {} }),
      request(["status=approve"]),
    ),
    [`evidence_fact_unmet:${REF.versionId}:status`],
  );
});

Deno.test("a claimed fact in the metadata is not read as a fact", async () => {
  assertEquals(
    await publicationEvidenceRefusals(
      transactionReading({
        ...approved,
        metadata: { status: "approve" },
      }),
      request(["status=approve"]),
    ),
    [`evidence_fact_unmet:${REF.versionId}:status`],
  );
});

Deno.test("phaseCount reads the numbered phases the server found", async () => {
  const row = {
    ...approved,
    metadata: { documentPhases: [{ number: 1, title: "One" }] },
  };
  assertEquals(
    await publicationEvidenceRefusals(
      transactionReading(row),
      request(["phaseCount=1"]),
    ),
    [],
  );
  assertEquals(
    await publicationEvidenceRefusals(
      transactionReading(row),
      request(["phaseCount=2"]),
    ),
    [`evidence_fact_unmet:${REF.versionId}:phaseCount`],
  );
});

Deno.test("a version of another task, or with another digest, is refused as unknown", async () => {
  assertEquals(
    await publicationEvidenceRefusals(
      transactionReading(undefined),
      request([]),
    ),
    [`evidence_unknown:${REF.versionId}`],
  );
  assertEquals(
    await publicationEvidenceRefusals(
      transactionReading({ ...approved, sha256: "d".repeat(64) }),
      request([]),
    ),
    [`evidence_unknown:${REF.versionId}`],
  );
});

Deno.test("conditions without evidence refuse, and a malformed condition refuses", async () => {
  const none = { ...request(["status=approve"]), evidence: [] };
  assertEquals(
    await publicationEvidenceRefusals(transactionReading(undefined), none),
    ["evidence_missing"],
  );
  assertEquals(
    await publicationEvidenceRefusals(
      transactionReading(approved),
      request(["status"]),
    ),
    ["evidence_condition_malformed"],
  );
  assertEquals(parsePublicationConditions(["status=approve"]), [
    { name: "status", value: "approve" },
  ]);
  assertEquals(parsePublicationConditions(["a=b=c"]), null);
});

Deno.test("no evidence and no conditions asks nothing of the gate", async () => {
  assertEquals(
    await publicationEvidenceRefusals(transactionReading(undefined), {
      ...request([]),
      evidence: [],
    }),
    [],
  );
});
