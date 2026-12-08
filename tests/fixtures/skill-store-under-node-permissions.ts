import { createHash, randomUUID } from "node:crypto";
import process from "node:process";
import { SkillFileStore } from "../../apps/server/src/modules/catalog/storage.ts";

const [root] = process.argv.slice(2);
if (!root) throw new Error("skill store root argument is missing");

const content = new TextEncoder().encode("saved under node permissions\n");
const digest = createHash("sha256").update(content).digest("hex");
const newKey = () =>
  `organizations/${randomUUID()}/skill-versions/${randomUUID()}/sha256/${digest}`;

const saved = newKey();
await new SkillFileStore(root).putIfAbsent(saved, content, digest);

const interrupted = newKey();
await new SkillFileStore(root, undefined, {
  hooks: { afterLink: () => "simulate-crash" },
}).putIfAbsent(interrupted, content, digest).catch((error: Error) => {
  if (error.message !== "SKILL_FILE_STORE_SIMULATED_CRASH") throw error;
});

const store = new SkillFileStore(root);
await store.recover(interrupted, digest, content.byteLength);

for (const key of [saved, interrupted]) {
  process.stdout.write(
    new TextDecoder().decode(
      await store.read(key, digest, content.byteLength),
    ),
  );
}
