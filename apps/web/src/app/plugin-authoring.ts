import type {
  PluginAuthoringRunCreateInput,
  PluginAuthoringRunResponse,
} from "../api/client.ts";
import { PLUGIN_CAPABILITIES, type PluginCapability } from "./plugins.ts";

export const DEFAULT_BUDGET = "2.00";
export const DEFAULT_TRIES = 3;
export const TRY_CHOICES = [1, 2, 3] as const;
const MAX_BUDGET = 200;
const MAX_PROBLEMS = 10;

export type AuthoringFormErrors = {
  readonly request?: "empty";
  readonly capabilities?: "none";
  readonly budget?: "invalid";
};

export type AuthoringFormCheck =
  | { readonly ok: true; readonly input: PluginAuthoringRunCreateInput }
  | { readonly ok: false; readonly errors: AuthoringFormErrors };

export type AuthoringOutcome =
  | "running"
  | "ready"
  | "updated"
  | "unchanged"
  | "blocked"
  | "rolledBack"
  | "budget"
  | "interrupted";

export function normalizeBudget(text: string): string | null {
  const plain = text.trim().replace(/^\$/, "").trim();
  if (!/^\d{1,8}(\.\d{1,6})?$/.test(plain)) return null;
  const amount = Number(plain);
  if (!(amount > 0) || amount > MAX_BUDGET) return null;
  return plain.replace(/^0+(?=\d)/, "");
}

export function checkAuthoringForm(
  form: {
    readonly request: string;
    readonly capabilities: readonly PluginCapability[];
    readonly budget: string;
    readonly tries: number;
  },
  installId?: string,
): AuthoringFormCheck {
  const request = form.request.trim();
  const budget = normalizeBudget(form.budget);
  const capabilities = PLUGIN_CAPABILITIES.filter((capability) =>
    form.capabilities.includes(capability)
  );
  const errors = {
    ...(request === "" ? { request: "empty" as const } : {}),
    ...(capabilities.length === 0 ? { capabilities: "none" as const } : {}),
    ...(budget === null ? { budget: "invalid" as const } : {}),
  };
  if (Object.keys(errors).length > 0 || budget === null) {
    return { ok: false, errors };
  }
  return {
    ok: true,
    input: {
      request,
      authorizedCapabilities: capabilities,
      budgetUsd: budget,
      maxAttempts: form.tries,
      ...(installId === undefined ? {} : { installId }),
    },
  };
}

export function authoringOutcome(
  run: PluginAuthoringRunResponse,
): AuthoringOutcome {
  switch (run.status) {
    case "succeeded":
      return run.basePluginInstallId === null ? "ready" : "updated";
    case "unchanged":
      return "unchanged";
    case "budget_exhausted":
      return "budget";
    case "interrupted":
      return "interrupted";
    case "blocked":
      return run.events.some((event) =>
          event.kind === "compensated" || event.kind === "rolled_back"
        )
        ? "rolledBack"
        : "blocked";
    default:
      return "running";
  }
}

export function passedTry(
  run: PluginAuthoringRunResponse,
): { readonly tried: number; readonly of: number } {
  const passed = run.attempts.find((attempt) => attempt.outcome === "passed");
  return {
    tried: passed?.attemptNumber ?? run.attempts.length,
    of: run.maxAttempts,
  };
}

function problemText(value: unknown): string {
  if (typeof value === "string") return value;
  if (
    value !== null && typeof value === "object" &&
    typeof (value as { message?: unknown }).message === "string"
  ) return (value as { message: string }).message;
  return JSON.stringify(value);
}

export function lastCheckProblems(
  run: PluginAuthoringRunResponse,
): string[] {
  const last = run.attempts[run.attempts.length - 1];
  if (last === undefined) return [];
  return [...new Set(last.diagnostics.map(problemText))].slice(0, MAX_PROBLEMS);
}

export function plainProblem(
  text: string,
  nameOf: (capability: PluginCapability) => string,
): string {
  return PLUGIN_CAPABILITIES.reduce(
    (said, capability) =>
      said.split(capability).join(`“${nameOf(capability)}”`),
    text,
  );
}

export function newPermissions(
  before: readonly PluginCapability[],
  ticked: readonly PluginCapability[],
): PluginCapability[] {
  return PLUGIN_CAPABILITIES.filter((capability) =>
    ticked.includes(capability) && !before.includes(capability)
  );
}
