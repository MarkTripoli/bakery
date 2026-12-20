import {
  defaultSystemRow,
  isSupportedSystem,
  type MachineSystem,
} from "./machine-systems.ts";

/**
 * What the add-a-machine wizard asks and what it sends (#70). The wizard holds
 * the answers until the last step, where the one enrollment is made: a machine
 * that is never installed leaves nothing behind but a setup it can cancel.
 */

export const WIZARD_STEPS = ["system", "install"] as const;

export type WizardAnswers = Readonly<{
  name: string;
  /** Null until a system is chosen: with two or more supported rows none is chosen for the person. */
  os: MachineSystem | null;
  architecture: string;
  slots: string;
}>;

/** The system chosen when the page opens: the only supported row, or none when there are several (see `machine-systems.ts`). */
export function initialAnswers(): WizardAnswers {
  const row = defaultSystemRow();
  return {
    name: "",
    os: row?.os ?? null,
    architecture: row?.architecture ?? "",
    slots: "1",
  };
}

export const NAME_MAX = 200;
export const SLOTS_MAX = 100;

export type SystemProblem =
  | "nameRequired"
  | "nameTooLong"
  | "systemRequired"
  | "slotsInvalid";

/** Whether the answers name a system Bakery can set up. */
export function systemChosen(answers: WizardAnswers): boolean {
  return answers.os !== null &&
    isSupportedSystem(answers.os, answers.architecture);
}

/** What is wrong with the first step's answers, in the order the fields are shown. */
export function systemProblems(answers: WizardAnswers): SystemProblem[] {
  const problems: SystemProblem[] = [];
  const name = answers.name.trim();
  if (name.length === 0) problems.push("nameRequired");
  else if (name.length > NAME_MAX) problems.push("nameTooLong");
  if (!systemChosen(answers)) problems.push("systemRequired");
  if (parsedSlots(answers.slots) === null) problems.push("slotsInvalid");
  return problems;
}

/** A whole number of slots from 1 to 100, or null: nothing is rounded or defaulted. */
export function parsedSlots(text: string): number | null {
  if (!/^[0-9]{1,3}$/.test(text.trim())) return null;
  const value = Number(text.trim());
  return value >= 1 && value <= SLOTS_MAX ? value : null;
}

export const ENROLLMENT_CAPABILITIES = [
  "git",
  "shell",
  "web",
  "model",
  "reviewer",
] as const;

export type EnrollmentInput = Readonly<{
  name: string;
  os: MachineSystem;
  architecture: string;
  capabilities: string[];
  slots: number;
}>;

/** The enrollment the answers ask for, or null while a step is unanswered. */
export function enrollmentInput(
  answers: WizardAnswers,
): EnrollmentInput | null {
  const slots = parsedSlots(answers.slots);
  if (
    systemProblems(answers).length > 0 || slots === null ||
    answers.os === null ||
    !isSupportedSystem(answers.os, answers.architecture)
  ) return null;
  return {
    name: answers.name.trim(),
    os: answers.os,
    architecture: answers.architecture.trim(),
    capabilities: [...ENROLLMENT_CAPABILITIES],
    slots,
  };
}

/** Where the worker looks for the setup code and keeps its state: the production layout. */
export const WORKER_STATE_DIR = "/var/lib/bakery/worker";
export const SETUP_CODE_FILE = `${WORKER_STATE_DIR}/enrollment-token`;
export const WORKER_SERVICE = "bakery-worker";

export const AGENT_WORKSPACE = "/workspace/repository";

export const AGENT_WORKSPACE_SETTING = "BAKERY_WORKER_AGENT_WORKSPACE";

/**
 * One value of the worker's settings file (a systemd `EnvironmentFile`). A
 * plain value (letters, digits and `_ . : / @ , = + -`) is written as it is; any
 * other, such as a name with a space, an apostrophe, a quote or a trailing
 * backslash, is double-quoted with `\` and `"` escaped, so the service reads it
 * back exactly. A line break cannot be in a value and becomes a space.
 */
export function environmentValue(value: string): string {
  const single = value.replace(/[\r\n]+/g, " ");
  if (/^[A-Za-z0-9_.:/@,=+-]+$/.test(single)) return single;
  return `"${single.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export function workerEnvironment(options: {
  serverUrl: string;
  input: Pick<EnrollmentInput, "name" | "slots" | "capabilities">;
}): string {
  const { input } = options;
  return [
    `BAKERY_SERVER_URL=${options.serverUrl}`,
    `BAKERY_WORKER_STATE_DIR=${WORKER_STATE_DIR}`,
    `BAKERY_WORKER_ENROLLMENT_TOKEN_FILE=${SETUP_CODE_FILE}`,
    `BAKERY_WORKER_NAME=${environmentValue(input.name)}`,
    `BAKERY_WORKER_SLOTS=${input.slots}`,
    `BAKERY_WORKER_CAPABILITIES=${input.capabilities.join(",")}`,
    `${AGENT_WORKSPACE_SETTING}=${AGENT_WORKSPACE}`,
  ].join("\n");
}

/**
 * Saves a pasted setup code to the file the worker reads, readable by its
 * owner only (the worker refuses a file that others can read). The code is
 * typed into the terminal, never part of the command.
 */
export function saveSetupCodeCommand(): string {
  return [
    `mkdir -p ${WORKER_STATE_DIR}`,
    "umask 077",
    `cat > ${SETUP_CODE_FILE}`,
  ].join("\n");
}

export const WORKER_BWRAP_PATH = "/usr/lib/bakery-worker/bwrap";
export const WORKER_BWRAP_PROFILE_PATH = "/etc/apparmor.d/bakery-worker-bwrap";
export const WORKER_NODE_PATH = "/usr/bin/node";
export const WORKER_NODE_MAJOR = 24;

export function workerSandboxCommand(): string {
  return [
    `sudo install -D -m 0755 /usr/bin/bwrap ${WORKER_BWRAP_PATH}`,
    `sudo tee ${WORKER_BWRAP_PROFILE_PATH} > /dev/null <<'EOF'`,
    "abi <abi/4.0>,",
    "include <tunables/global>",
    `profile bakery-worker-bwrap ${WORKER_BWRAP_PATH} flags=(unconfined) {`,
    "  userns,",
    "  include if exists <local/bakery-worker-bwrap>",
    "}",
    "EOF",
    `sudo apparmor_parser -r -W ${WORKER_BWRAP_PROFILE_PATH}`,
  ].join("\n");
}

export const WORKER_SANDBOX_NOTES: readonly string[] = [
  "The profile lets only the worker's own copy of Bubblewrap create user namespaces on systems that restrict them.",
  "Loading it needs sudo once.",
  "It must load again at every boot: apparmor.service loads /etc/apparmor.d, including on non-Ubuntu hosts that use AppArmor.",
  `If the worker exits with WORKER_SANDBOX_UNAVAILABLE, run sudo apparmor_parser -r -W ${WORKER_BWRAP_PROFILE_PATH} and restart the worker.`,
];

/** The command that starts a Linux worker as its service; none is known for macOS. */
export function startWorkerCommand(os: MachineSystem): string | null {
  return os === "linux"
    ? `sudo systemctl enable --now ${WORKER_SERVICE}`
    : null;
}

/**
 * Minutes left until `expiresAt`, to the nearest minute and never below one
 * while any time remains, so a code issued for ten minutes reads ten however
 * long the page took to show it. Zero only when it has run out.
 */
export function minutesLeft(expiresAt: string, now: number): number {
  const left = Date.parse(expiresAt) - now;
  if (!Number.isFinite(left) || left <= 0) return 0;
  return Math.max(1, Math.round(left / 60_000));
}

/** Where the install step stands, from the enrollment's state and the clock. */
export type InstallState = "waiting" | "connected" | "expired" | "canceled";

export function installState(
  enrollment: { state: string; expiresAt: string },
  now: number,
): InstallState {
  if (enrollment.state === "consumed") return "connected";
  if (enrollment.state === "canceled") return "canceled";
  if (enrollment.state === "expired") return "expired";
  return Date.parse(enrollment.expiresAt) <= now ? "expired" : "waiting";
}
