import { z } from "zod";
import {
  type DataMigration,
  runDataMigrationBatch,
} from "../../../../platform/data-migrate.ts";

const BATCH_SIZE = 1_000;

const UnplacedQuestionSchema = z.object({
  id: z.string().uuid().describe(
    "Question asked before questions carried a place in the conversation feed.",
  ),
  feed_sequence: z.string().regex(/^\d+$/).describe(
    "Sequence of the newest message in the question's conversation created no later than the question, or 0 when none was.",
  ),
}).strict().describe(
  "Question without a feed sequence, with the place it takes in the task transcript.",
);

type UnplacedQuestion = z.infer<typeof UnplacedQuestionSchema>;

async function placeBatch(
  connection: Parameters<DataMigration["run"]>[0],
  beforeCommit?: () => Promise<void>,
): Promise<number> {
  return await runDataMigrationBatch(
    connection,
    async (transaction) => {
      const rawRows = await transaction<UnplacedQuestion[]>`
        select question.id,
               coalesce(
                 (select max(message.sequence)
                    from bakery.messages as message
                   where message.organization_id = question.organization_id
                     and message.conversation_id = question.conversation_id
                     and message.created_at <= question.created_at),
                 0
               )::text as feed_sequence
        from bakery.questions as question
        where question.feed_sequence is null
        order by question.id
        for update of question
        limit ${BATCH_SIZE}
      `;
      for (const rawRow of rawRows) {
        const row = UnplacedQuestionSchema.parse(rawRow);
        await transaction`
          update bakery.questions
          set feed_sequence = ${row.feed_sequence}::bigint
          where id = ${row.id} and feed_sequence is null
        `;
      }
      return rawRows.length;
    },
    beforeCommit,
  );
}

export const questionFeedSequenceBackfill: DataMigration = {
  version: "0474_question_feed_sequence",
  source: new URL(import.meta.url),
  async run(connection, options): Promise<boolean> {
    for (let batch = 0; batch < options.maxBatches; batch += 1) {
      if (await placeBatch(connection, options.beforeCommit) === 0) {
        return true;
      }
    }
    return false;
  },
};
