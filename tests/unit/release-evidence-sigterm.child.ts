import { fetchEvidence } from "../../scripts/ci/release-evidence.ts";
import process from "node:process";
import { readFile } from "node:fs/promises";

const [archivePath, manifestJson, root] = process.argv.slice(2);
const archive = await readFile(archivePath);
try {
  await fetchEvidence(
    {
      request: (): Promise<Response> =>
        Promise.resolve(new Response(archive as unknown as BodyInit)),
    },
    9,
    JSON.parse(manifestJson),
    `${root}/evidence`,
    `${root}/artifacts`,
  );
  console.log("RESOLVED");
} catch (error) {
  console.log(
    `REJECTED ${error instanceof Error ? error.message : String(error)}`,
  );
}
