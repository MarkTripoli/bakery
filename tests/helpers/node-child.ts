function repositoryUrl(path: string): string {
  return new URL(`../../${path}`, import.meta.url).href;
}

export function nodeScriptArgs(): string[] {
  return [
    "--experimental-transform-types",
    "--no-warnings",
    "--import",
    repositoryUrl("scripts/node-test/register.mjs"),
  ];
}

export function nodeTestArgs(testPath: string): string[] {
  return [
    ...nodeScriptArgs(),
    "--import",
    repositoryUrl("scripts/node-test/forget-test-context.mjs"),
    "--import",
    repositoryUrl("tests/helpers/temp-cleanup-preload.ts"),
    "--test",
    "--test-force-exit",
    "--test-reporter=spec",
    testPath,
  ];
}

export function nodeEvalArgs(source: string): string[] {
  return [
    ...nodeScriptArgs(),
    "--input-type=module-typescript",
    "--eval",
    source,
  ];
}
