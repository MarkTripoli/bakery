import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { networkNamespaceSkipped } from "../../apps/server/src/modules/knowledge/draft-isolation.ts";

const unit = "bakery-draft-00000000-0000-4000-8000-000000000000";
const encode = (text: string) => new TextEncoder().encode(text);
const skipped =
  "PrivateNetwork=yes is configured, but network namespace setup not permitted, proceeding without: Operation not permitted";

test("a start that went on without its network namespace is recognised", () => {
  assertEquals(networkNamespaceSkipped(encode(`${skipped}\n`), unit), true);
  assertEquals(
    networkNamespaceSkipped(
      encode(`other\n${unit}.service: ${skipped}\n`),
      unit,
    ),
    true,
  );
});

test("a start with its network namespace in place is not refused", () => {
  assertEquals(networkNamespaceSkipped(encode(""), unit), false);
  assertEquals(
    networkNamespaceSkipped(
      encode(
        "PrivateIPC=yes is configured, but IPC namespace setup failed, ignoring: x\n",
      ),
      unit,
    ),
    false,
  );
});
