import { nodeBinary } from "./exec-broker.ts";

const source = new URL("../../infra/draft-worker/launch.sh", import.meta.url);
const boundarySource = new URL(
  "../../infra/exec-boundary/launch.sh",
  import.meta.url,
);
const knowledge = new URL(
  "../../apps/server/src/modules/knowledge/",
  import.meta.url,
);

export type LauncherOptions = {
  workerPath?: string;
  nodePath?: string;
  prelude?: string;
  bwrapPath?: string;
  visible?: string[];
};

export async function launcherCopy(
  options: LauncherOptions = {},
): Promise<{ path: string; directory: string; cleanup(): Promise<void> }> {
  const home = Deno.env.get("HOME") ?? "/tmp";
  const worker = options.workerPath ??
    new URL("draft-import-worker.ts", knowledge).pathname;
  let text = await Deno.readTextFile(source);
  const replace = (from: RegExp, to: string) => {
    if (!from.test(text)) throw new Error(`LAUNCHER_COPY_PATTERN ${from}`);
    text = text.replace(from, to);
  };
  replace(/^WORKER_MODULE=.*$/m, `WORKER_MODULE='${worker}'`);
  replace(
    /^WORKER_DRAFTS=.*$/m,
    `WORKER_DRAFTS='${new URL("drafts.ts", knowledge).pathname}'`,
  );
  replace(
    /^WORKER_LORO=.*$/m,
    `WORKER_LORO='${
      new URL("../../apps/server/node_modules/loro-crdt", import.meta.url)
        .pathname
    }'`,
  );
  replace(
    /^WORKER_NODE=.*$/m,
    `WORKER_NODE='${options.nodePath ?? nodeBinary()}'`,
  );
  replace(/^WORKER_HOME=.*$/m, `WORKER_HOME='${home}'`);
  const directory = await Deno.makeTempDir({ prefix: "bakery-draft-launch-" });
  let boundary = boundarySource.pathname;
  if (options.bwrapPath !== undefined) {
    boundary = `${directory}/boundary.sh`;
    const original = await Deno.readTextFile(boundarySource);
    if (!/^BWRAP=.*$/m.test(original)) {
      throw new Error("LAUNCHER_COPY_PATTERN BWRAP");
    }
    await Deno.writeTextFile(
      boundary,
      original.replace(/^BWRAP=.*$/m, `BWRAP='${options.bwrapPath}'`),
    );
    await Deno.chmod(boundary, 0o700);
  }
  replace(/^WORKER_BOUNDARY=.*$/m, `WORKER_BOUNDARY='${boundary}'`);
  for (const path of options.visible ?? []) {
    replace(/ --ro-root /, ` --ro-root --rw '${path}' `);
  }
  if (options.prelude) {
    replace(/^#!\/bin\/sh\n/, `#!/bin/sh\n${options.prelude}\n`);
  }
  const path = `${directory}/launch.sh`;
  await Deno.writeTextFile(path, text);
  await Deno.chmod(path, 0o700);
  return {
    path,
    directory,
    cleanup: () => Deno.remove(directory, { recursive: true }),
  };
}
