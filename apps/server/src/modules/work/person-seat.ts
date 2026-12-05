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
import type { PgTransactionClient } from "../../platform/database.ts";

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
  fromSeatStuck?: true;
  fromSummary: string | null;
  fromStepKey: string | null;
  targets: { name: string; title: string; exit: boolean }[];
  handoff: HumanApprovalHandoff | null;
  deciders: { principalId: string; displayName: string }[];
  fromDocuments: { artifactId: string; versionId: string; name: string }[];
};

export const PREVIOUS_DOCUMENT_LIMIT = 10;

export const PreviousDocumentsSchema = z.array(
  z.object({
    artifactId: z.string().uuid().describe("UUID of the document."),
    versionId: z.string().uuid().describe(
      "UUID of the version the previous seat saved.",
    ),
    name: z.string().describe("The document's display name."),
  }).strict().describe("One document the previous seat saved on its visit."),
).max(PREVIOUS_DOCUMENT_LIMIT).describe(
  "The documents the previous seat saved on the visit that handed the work in.",
);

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
  documents: unknown = [],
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
    ...(route.stuckSeat !== undefined && route.stuckSeat === route.fromSeat
      ? { fromSeatStuck: true as const }
      : {}),
    fromSummary: route.fromSummary ?? null,
    fromStepKey: previousVisitKey(stepKey, route.fromSeat),
    targets: [
      ...route.handsTo.filter((name) => !ends.has(name)),
      ...route.handsTo.filter((name) => ends.has(name)),
    ].map((name) => ({ name, title: seatTitle(name), exit: ends.has(name) })),
    handoff: chosen.success ? chosen.data : null,
    deciders: ApprovalDecidersSchema.safeParse(deciders ?? []).data ?? [],
    fromDocuments: route.fromSeat === undefined
      ? []
      : PreviousDocumentsSchema.safeParse(documents ?? []).data ?? [],
  };
}

export function decidersSql(question: string): string {
  return `(select coalesce(jsonb_agg(person order by person ->> 'displayName',
                             person ->> 'principalId'), '[]'::jsonb)
     from (select jsonb_build_object('principalId', principal.id,
                                     'displayName', principal.display_name)
                    as person
             from bakery.principals principal
             join bakery.organization_memberships membership
               on membership.principal_id = principal.id
            where membership.organization_id = ${question}.organization_id
              and membership.status = 'active'
              and ${question}.step_key is not null
              and ${question}.audience ->> 'type' = 'principals'
              and ${question}.audience -> 'principalIds' ? principal.id::text
            order by principal.display_name, principal.id
            limit 10) named)`;
}

export async function withSeatDeciders<
  Step extends { id: string; status: string },
>(
  transaction: PgTransactionClient,
  organizationId: string,
  steps: Step[],
): Promise<(Step & { waitingFor?: ApprovalRoute["deciders"] })[]> {
  const waiting = steps.filter((step) => step.status === "waiting")
    .map((step) => step.id);
  if (waiting.length === 0) return steps;
  const found = await transaction.query<{ id: string; deciders: unknown }>(
    `select step.id, ${decidersSql("question")} as deciders
       from bakery.run_steps step
       join bakery.questions question
         on question.organization_id = step.organization_id
        and question.id::text = step.dispatch #>> '{wait,approvalId}'
      where step.organization_id = $1 and step.id = any($2::uuid[])
        and question.decision is null`,
    [organizationId, waiting],
  );
  const byStep = new Map(
    found.rows.map((row) => [
      row.id,
      ApprovalDecidersSchema.safeParse(row.deciders).data ?? [],
    ]),
  );
  return steps.map((step) => {
    const deciders = byStep.get(step.id) ?? [];
    return deciders.length === 0 ? step : { ...step, waitingFor: deciders };
  });
}

export function previousDocumentsSql(question: string): string {
  return `(select coalesce(jsonb_agg(document order by document ->> 'name',
                             document ->> 'artifactId'), '[]'::jsonb)
     from (select distinct on (artifact.id)
                  jsonb_build_object('artifactId', artifact.id,
                                     'versionId', saved.id,
                                     'name', artifact.name) as document
             from bakery.run_steps seat
             join bakery.run_steps previous
               on previous.organization_id = seat.organization_id
              and previous.run_id = seat.run_id
              and previous.step_key =
                    substring(${question}.step_key from '^(.*)@[0-9]+[.][^.@]+$')
                    || '@' ||
                    (substring(${question}.step_key
                               from '@([0-9]+)[.][^.@]+$')::integer - 1)
                    || '.' || (seat.input #>> '{route,fromSeat}')
             join bakery.artifact_versions saved
               on saved.organization_id = previous.organization_id
              and saved.run_step_id = previous.id
             join bakery.artifacts artifact
               on artifact.organization_id = saved.organization_id
              and artifact.id = saved.artifact_id
            where seat.organization_id = ${question}.organization_id
              and seat.run_id = ${question}.run_id
              and seat.dispatch #>> '{wait,approvalId}' = ${question}.id::text
              and ${question}.step_key is not null
              and artifact.artifact_type <> 'log'
            order by artifact.id, saved.created_at desc, saved.id desc
            limit ${PREVIOUS_DOCUMENT_LIMIT}) saved_documents)`;
}
