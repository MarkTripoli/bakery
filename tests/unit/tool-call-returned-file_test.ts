import { assert, assertEquals } from "@std/assert";
import {
  RETURNED_FILE_MAX_BYTES,
  splitReturnedFile,
} from "../../apps/server/src/modules/tool-call/returned-file.ts";
import { HumanApprovalInputSchema } from "../../packages/contracts/src/human-approval.ts";

const base64Of = (size: number) => btoa("a".repeat(size));

Deno.test("a returned file up to 40 KB is split from the rest of the tool's result (#442)", () => {
  const split = splitReturnedFile({
    costUsd: 0.6,
    file: {
      mediaType: "video/mp4",
      contentBase64: base64Of(RETURNED_FILE_MAX_BYTES),
    },
  });
  assert(typeof split === "object");
  assertEquals(split.rest, { costUsd: 0.6 });
  assertEquals(split.file.mediaType, "video/mp4");
});

Deno.test("a returned file over 40 KB or without a media type is refused, and no file is missing (#442)", () => {
  assertEquals(
    splitReturnedFile({
      file: {
        mediaType: "video/mp4",
        contentBase64: base64Of(RETURNED_FILE_MAX_BYTES + 3),
      },
    }),
    "refused",
  );
  assertEquals(
    splitReturnedFile({ file: { contentBase64: base64Of(3) } }),
    "refused",
  );
  assertEquals(splitReturnedFile({ costUsd: 0.6 }), "missing");
  assertEquals(splitReturnedFile(null), "missing");
});

Deno.test("an approval may continue the run on request changes, and nothing else (#442)", () => {
  assert(
    HumanApprovalInputSchema.safeParse({
      prompt: "Watch the cut.",
      onRequestChanges: "continue",
    }).success,
  );
  assert(
    !HumanApprovalInputSchema.safeParse({
      prompt: "Watch the cut.",
      onRequestChanges: "retry",
    }).success,
  );
});
