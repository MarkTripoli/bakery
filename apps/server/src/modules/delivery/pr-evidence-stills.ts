export const PR_EVIDENCE_BRANCH = "pr-evidence";
export const SHORT_SHA_LENGTH = 7;

const FULL_SHA = /^[0-9a-f]{40}$/;
const REPOSITORY_PART = /^[A-Za-z0-9._-]+$/;
const STILL_FILE =
  /^[A-Za-z0-9][A-Za-z0-9._-]*-(desktop|phone)-(light|dark)(-scrolled)?\.png$/;

export type PrEvidenceStill = Readonly<{
  file: string;
}>;

export type PrEvidenceStillsInput = Readonly<{
  owner: string;
  repository: string;
  pullRequestNumber: number;
  headSha: string;
  evidenceCommitSha: string;
  stills: readonly PrEvidenceStill[];
}>;

function assertInput(input: PrEvidenceStillsInput): void {
  if (
    !REPOSITORY_PART.test(input.owner) ||
    !REPOSITORY_PART.test(input.repository) ||
    input.owner === ".." || input.repository === ".."
  ) {
    throw new RangeError("owner and repository must be plain names");
  }
  if (
    !Number.isSafeInteger(input.pullRequestNumber) ||
    input.pullRequestNumber < 1
  ) throw new RangeError("pullRequestNumber must be a positive integer");
  if (!FULL_SHA.test(input.headSha)) {
    throw new RangeError("headSha must be a full lowercase sha");
  }
  if (!FULL_SHA.test(input.evidenceCommitSha)) {
    throw new RangeError("evidenceCommitSha must be a full lowercase sha");
  }
  for (const still of input.stills) {
    if (!STILL_FILE.test(still.file)) {
      throw new RangeError(`not a still file name: ${still.file}`);
    }
  }
}

export function prEvidenceDirectory(
  pullRequestNumber: number,
  headSha: string,
): string {
  return `pr-${pullRequestNumber}/${headSha.slice(0, SHORT_SHA_LENGTH)}`;
}

export function prEvidenceStillPath(
  pullRequestNumber: number,
  headSha: string,
  file: string,
): string {
  return `${prEvidenceDirectory(pullRequestNumber, headSha)}/${file}`;
}

export function prEvidenceStillUrl(
  input: PrEvidenceStillsInput,
  file: string,
): string {
  return `https://raw.githubusercontent.com/${input.owner}/${input.repository}/${input.evidenceCommitSha}/${
    prEvidenceStillPath(input.pullRequestNumber, input.headSha, file)
  }`;
}

const VIEWPORT_LABEL = {
  desktop: "Desktop 1440x900",
  phone: "Phone 390x844",
} as const;

function labelOf(file: string): string {
  const match = STILL_FILE.exec(file)!;
  return `${VIEWPORT_LABEL[match[1] as keyof typeof VIEWPORT_LABEL]}, ${
    match[2]
  }${match[3] === undefined ? "" : ", scrolled"}`;
}

export function stillsEvidenceSection(input: PrEvidenceStillsInput): string {
  if (input.stills.length === 0) return "";
  assertInput(input);
  const order = (file: string) => {
    const match = STILL_FILE.exec(file)!;
    return `${match[1] === "desktop" ? 0 : 1}${match[2] === "light" ? 0 : 1}${
      match[3] === undefined ? 0 : 1
    }${file}`;
  };
  const files = [...new Set(input.stills.map((still) => still.file))]
    .sort((a, b) => order(a).localeCompare(order(b)));
  return [
    `Stills at ${input.headSha} (hosted on ${PR_EVIDENCE_BRANCH} at ${input.evidenceCommitSha}):`,
    "",
    ...files.map((file) =>
      `- ${labelOf(file)}: ![${file}](${prEvidenceStillUrl(input, file)})`
    ),
  ].join("\n");
}
