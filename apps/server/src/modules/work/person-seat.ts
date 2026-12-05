import {
  type HumanApprovalHandoff,
  HumanApprovalHandoffSchema,
  type HumanApprovalRoute,
  HumanApprovalRouteSchema,
  seatTitle,
} from "@bakery/contracts/human-approval";
import {
  parseStepKey,
  routeExits,
  type WorkflowSemanticDocument,
} from "@bakery/contracts/workflow-compiler";
import { z } from "zod";

export const PersonSeatStepInputSchema = z.object({
  route: HumanApprovalRouteSchema,
  exits: z.array(
    z.string().min(1).max(64).describe("An exit of the visit's team."),
  ).max(33).describe("The names in route.handsTo that end the team."),
}).strict().describe(
  "What a person's team turn stores on its approval wait step: the visit and which of its targets are exits.",
);
export type PersonSeatStepInput = z.output<typeof PersonSeatStepInputSchema>;

function documentOf(snapshot: unknown): WorkflowSemanticDocument | null {
  const document = (snapshot as { runtime?: { document?: unknown } } | null)
    ?.runtime?.document;
  return typeof document === "object" && document !== null
    ? document as WorkflowSemanticDocument
    : null;
}

export function personSeatStepInput(
  stepKey: string,
  route: HumanApprovalRoute,
  snapshot: unknown,
): PersonSeatStepInput {
  const document = documentOf(snapshot);
  const routeId = parseStepKey(stepKey).qualifiedId.split(".").slice(0, -1)
    .join(".");
  const exits = document === null
    ? new Set<string>()
    : routeExits(document).get(routeId) ?? new Set<string>();
  return {
    route,
    exits: route.handsTo.filter((name) => exits.has(name)),
  };
}

const VISIT_KEY = /^(.*)@(\d+)\.[^.@]+$/;

export function previousVisitKey(
  stepKey: string,
  fromSeat: string | undefined,
): string | null {
  const match = VISIT_KEY.exec(stepKey);
  if (fromSeat === undefined || match === null) return null;
  const hop = Number(match[2]);
  return hop < 2 ? null : `${match[1]}@${hop - 1}.${fromSeat}`;
}

export type ApprovalRoute = {
  seat: string;
  seatTitle: string;
  deciding: boolean;
  fromSeat: string | null;
  fromSeatTitle: string | null;
  fromSummary: string | null;
  fromStepKey: string | null;
  targets: { name: string; title: string; exit: boolean }[];
  handoff: HumanApprovalHandoff | null;
  deciders: { principalId: string; displayName: string }[];
};

export const ApprovalDecidersSchema = z.array(
  z.object({
    principalId: z.string().uuid().describe("UUID of the person."),
    displayName: z.string().describe("The person's display name."),
  }).strict().describe("One person who may take a team turn."),
).max(10).describe(
  "Who may take a team turn, as read from the approval's named audience.",
);

export function approvalRouteOf(
  stepKey: string | null,
  stored: unknown,
  handoff: unknown,
  deciders: unknown = [],
): ApprovalRoute | undefined {
  const parsed = PersonSeatStepInputSchema.safeParse(stored);
  if (stepKey === null || !parsed.success) return undefined;
  const { route, exits } = parsed.data;
  const ends = new Set(exits);
  const chosen = HumanApprovalHandoffSchema.safeParse(handoff);
  return {
    seat: route.seat,
    seatTitle: seatTitle(route.seat),
    deciding: route.deciding === true,
    fromSeat: route.fromSeat ?? null,
    fromSeatTitle: route.fromSeat === undefined
      ? null
      : seatTitle(route.fromSeat),
    fromSummary: route.fromSummary ?? null,
    fromStepKey: previousVisitKey(stepKey, route.fromSeat),
    targets: [
      ...route.handsTo.filter((name) => !ends.has(name)),
      ...route.handsTo.filter((name) => ends.has(name)),
    ].map((name) => ({ name, title: seatTitle(name), exit: ends.has(name) })),
    handoff: chosen.success ? chosen.data : null,
    deciders: ApprovalDecidersSchema.safeParse(deciders ?? []).data ?? [],
  };
}
