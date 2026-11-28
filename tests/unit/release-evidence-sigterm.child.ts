import { fetchEvidence } from "../../scripts/ci/release-evidence.ts";

const [archivePath, manifestJson, root] = Deno.args;
const archive = await Deno.readFile(archivePath);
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
