import type { PgTransactionClient } from "../../platform/database.ts";

const TEAM_NOTES_MAX = 20;
const TEAM_NOTE_CHARS_MAX = 1_000;

export function renderTeamNotes(bodies: readonly string[]): string | null {
  const lines = bodies
    .map((body) => body.trim())
    .filter((body) => body !== "")
    .slice(-TEAM_NOTES_MAX)
    .map((body) =>
      `- ${
        body.length > TEAM_NOTE_CHARS_MAX
          ? `${body.slice(0, TEAM_NOTE_CHARS_MAX)} [truncated]`
          : body
      }`
    );
  return lines.length === 0 ? null : lines.join("\n");
}

export async function readTeamNotes(
  transaction: PgTransactionClient,
  organizationId: string,
  task: { id: string; conversation_id: string },
): Promise<string | null> {
  const result = await transaction.query<{ body: string }>(
    `select message.body
       from bakery.messages message
      where message.organization_id = $1
        and message.conversation_id = $2
        and message.message_type = 'user'
        and message.intent = 'discussion'
        and message.created_at > coalesce((
          select max(run.created_at)
            from bakery.workflow_runs run
           where run.organization_id = $1 and run.task_id = $3
        ), '-infinity'::timestamptz)
      order by message.sequence desc
      limit $4`,
    [organizationId, task.conversation_id, task.id, TEAM_NOTES_MAX],
  );
  return renderTeamNotes(result.rows.map((row) => row.body).reverse());
}
