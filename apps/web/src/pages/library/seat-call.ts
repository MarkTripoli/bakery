export const AGENT_SEAT_ACTION = "agent.freeform";
export const PERSON_SEAT_ACTION = "human.approval";
export const HANDOFF_REFERENCE = "$handoff.summary";

export type SeatSource =
  | { readonly kind: "handoff" }
  | { readonly kind: "file"; readonly path: string }
  | { readonly kind: "fixed"; readonly value: string | number | boolean }
  | { readonly kind: "other"; readonly value: unknown };

export type SeatCall = {
  readonly workflow: string;
  readonly inputs: Readonly<Record<string, SeatSource>>;
};

export type SeatFill =
  | { readonly kind: "agent"; readonly agentVersionId: string | null }
  | { readonly kind: "person"; readonly role: string }
  | { readonly kind: "workflow"; readonly call: SeatCall };

export type DeclaredInput = {
  readonly name: string;
  readonly type: string;
  readonly required: boolean;
};

export type SeatProblemField = {
  readonly field: "workflow" | "version" | "input" | "seat";
};

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

export function sourceOf(value: unknown): SeatSource {
  if (value === HANDOFF_REFERENCE) return { kind: "handoff" };
  if (
    typeof value === "string" && !value.startsWith("$") ||
    typeof value === "number" || typeof value === "boolean"
  ) {
    return { kind: "fixed", value };
  }
  const held = record(value);
  const keys = Object.keys(held);
  if (
    keys.length === 1 && keys[0] === "file" && typeof held.file === "string"
  ) {
    return { kind: "file", path: held.file };
  }
  return { kind: "other", value };
}

export function valueOf(source: SeatSource): unknown {
  switch (source.kind) {
    case "handoff":
      return HANDOFF_REFERENCE;
    case "file":
      return { file: source.path };
    case "fixed":
      return source.value;
    case "other":
      return source.value;
  }
}

export function readSeatCall(call: unknown): SeatCall | null {
  const held = record(call);
  if (typeof held.workflow !== "string") return null;
  return {
    workflow: held.workflow,
    inputs: Object.fromEntries(
      Object.entries(record(held.with)).map((
        [name, value],
      ) => [name, sourceOf(value)]),
    ),
  };
}

export function callOf(call: SeatCall): Record<string, unknown> {
  const names = Object.keys(call.inputs);
  return names.length === 0 ? { workflow: call.workflow } : {
    workflow: call.workflow,
    with: Object.fromEntries(
      names.map((name) => [name, valueOf(call.inputs[name])]),
    ),
  };
}

export function declaredInputsOf(spec: unknown): readonly DeclaredInput[] {
  return Object.entries(record(record(spec).inputs)).map(([name, raw]) => {
    const input = record(raw);
    return {
      name,
      type: typeof input.type === "string" ? input.type : "string",
      required: input.required === true,
    };
  });
}

export function fixedValueOf(
  text: string,
  type: string,
): string | number | boolean {
  if (type === "integer" || type === "number") {
    const number = Number(text);
    return text.trim() !== "" && Number.isFinite(number) ? number : text;
  }
  if (type === "boolean" && (text === "true" || text === "false")) {
    return text === "true";
  }
  return text;
}

export function carriedInputs(
  held: Readonly<Record<string, SeatSource>>,
  declared: readonly DeclaredInput[],
): {
  readonly inputs: Readonly<Record<string, SeatSource>>;
  readonly dropped: boolean;
} {
  const names = new Set(declared.map((input) => input.name));
  const kept = Object.entries(held).filter(([name]) => names.has(name));
  return {
    inputs: Object.fromEntries(kept),
    dropped: kept.length !== Object.keys(held).length,
  };
}

export function defaultInputs(
  declared: readonly DeclaredInput[],
  held: Readonly<Record<string, SeatSource>> = {},
): Readonly<Record<string, SeatSource>> {
  return Object.fromEntries([
    ...Object.entries(held),
    ...declared
      .filter((input) => held[input.name] === undefined)
      .filter((input) => /handoff/i.test(input.name))
      .map((input): [string, SeatSource] => [input.name, { kind: "handoff" }]),
  ]);
}

export function unsetInputs(
  call: SeatCall,
  declared: readonly DeclaredInput[],
): readonly string[] {
  return declared
    .filter((input) => input.required && call.inputs[input.name] === undefined)
    .map((input) => input.name);
}

export function seatBodyOf(seat: Record<string, unknown>) {
  return seat.step === undefined ? seat : record(seat.step);
}

export function fillSeat(
  seat: Record<string, unknown>,
  fill: SeatFill,
): Record<string, unknown> {
  const wrapped = seat.step !== undefined;
  const {
    call: _call,
    uses: _uses,
    agentVersionId: _agent,
    role: _role,
    ...rest
  } = seatBodyOf(seat);
  const body = fill.kind === "workflow"
    ? { ...rest, call: callOf(fill.call) }
    : fill.kind === "person"
    ? { ...rest, uses: PERSON_SEAT_ACTION, role: fill.role }
    : {
      ...rest,
      uses: AGENT_SEAT_ACTION,
      ...(fill.agentVersionId === null
        ? {}
        : { agentVersionId: fill.agentVersionId }),
    };
  return wrapped ? { ...seat, step: body } : body;
}

export function seatsHolderOf(
  node: Record<string, unknown>,
): Record<string, unknown> {
  return node.route === undefined ? node : record(node.route);
}

export type SeatProblem = {
  readonly index: number;
  readonly field: SeatProblemField["field"];
  readonly input?: string;
  readonly code: string;
};

const POSITION = /^(0|[1-9][0-9]*)$/;

const VERSION_CODES: ReadonlySet<string> = new Set([
  "call_version_unavailable",
]);
const WORKFLOW_CODES: ReadonlySet<string> = new Set([
  "route_seat_runs_itself",
]);

export function seatProblemOf(
  problem: { readonly code: string; readonly path: string },
): SeatProblem | null {
  const parts = problem.path.split("/").filter((part) => part !== "");
  const seat = parts.lastIndexOf("seats");
  const held = seat === -1 ? undefined : parts[seat + 1];
  if (held === undefined || !POSITION.test(held)) return null;
  const index = Number(held);
  const inside = parts.slice(seat + 2);
  const input = inside[inside.indexOf("with") + 1];
  if (
    problem.code.startsWith("call_input_") && inside.includes("with") &&
    input !== undefined
  ) {
    return problem.code === "call_input_unknown"
      ? { index, field: "version", input, code: problem.code }
      : { index, field: "input", input, code: problem.code };
  }
  if (VERSION_CODES.has(problem.code)) {
    return { index, field: "version", code: problem.code };
  }
  if (WORKFLOW_CODES.has(problem.code)) {
    return { index, field: "workflow", code: problem.code };
  }
  return { index, field: "seat", code: problem.code };
}

export function routePathOf(problemPath: string): string | null {
  const parts = problemPath.split("/").filter((part) => part !== "");
  const seat = parts.lastIndexOf("seats");
  if (seat === -1) return null;
  const before = parts.slice(0, seat);
  if (before[before.length - 1] === "route") before.pop();
  return before.join("/");
}

export type PlacedSeatProblem = {
  readonly routePath: string;
  readonly seatId: string;
  readonly problem: SeatProblem;
};

function walk(root: unknown, parts: readonly string[]): unknown {
  let held = root;
  for (const part of parts) {
    held = Array.isArray(held) ? held[Number(part)] : record(held)[part];
  }
  return held;
}

export function seatProblemsOf(
  problems: readonly { readonly code: string; readonly path: string }[],
  definition: unknown,
): readonly PlacedSeatProblem[] {
  return problems.flatMap((held): PlacedSeatProblem[] => {
    const problem = seatProblemOf(held);
    const routePath = routePathOf(held.path);
    if (problem === null || routePath === null) return [];
    const parts = held.path.split("/").filter((part) => part !== "");
    const at = parts.lastIndexOf("seats");
    const seat = walk(definition, parts.slice(0, at + 2));
    const id = typeof seat === "object" && seat !== null
      ? seatBodyOf(seat as Record<string, unknown>).id
      : undefined;
    return typeof id === "string" ? [{ routePath, seatId: id, problem }] : [];
  });
}

export function seatProblemsAt(
  placed: readonly PlacedSeatProblem[],
  routePath: string,
): ReadonlyMap<string, readonly SeatProblem[]> {
  const byId = new Map<string, SeatProblem[]>();
  for (const held of placed) {
    if (held.routePath !== routePath) continue;
    byId.set(held.seatId, [...(byId.get(held.seatId) ?? []), held.problem]);
  }
  return byId;
}

export type PublishIssue = { readonly code: string; readonly path: string };

function unescapedPointer(pointer: string): string {
  return pointer
    .split("/")
    .filter((part) => part !== "")
    .map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"))
    .join("/");
}

export function publishIssuesOf(failure: unknown): readonly PublishIssue[] {
  const problem = record(record(failure).problem);
  const issues = Array.isArray(problem.issues) ? problem.issues : [];
  const codes = Array.isArray(problem.issueCodes) ? problem.issueCodes : [];
  if (issues.length === 0 || issues.length !== codes.length) return [];
  return issues.flatMap((issue, at): PublishIssue[] => {
    const path = record(issue).path;
    const code = codes[at];
    return typeof path === "string" && typeof code === "string"
      ? [{ code, path: unescapedPointer(path) }]
      : [];
  });
}

export function isSeatCode(code: string): boolean {
  return code.startsWith("call_") || code === "route_seat_runs_itself";
}
