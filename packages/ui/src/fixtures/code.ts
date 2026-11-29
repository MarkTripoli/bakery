export const skillSource = [
  "---",
  "name: review-a-change",
  "description: Read the diff, then run the checks.",
  "---",
  "# Review a change",
  "",
  "1. Read the diff",
  "2. Run `pnpm test`",
].join("\n");

export const workflowSource = [
  "# every push",
  "name: checks",
  "retries: 2",
  "required: true",
  'branch: "main"',
].join("\n");

export const scriptSource = [
  "#!/usr/bin/env bash",
  "set -euo pipefail",
  'echo "checking"',
].join("\n");
