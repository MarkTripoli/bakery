import {
  type ActionContext,
  type ActionDefinition,
  ActionKind,
  type TransactionIsolation,
} from "@bakery/contracts/action-registry";
import { transactionWithSignal } from "@bakery/persistence";
import {
  type PgDatabase,
  type PgTransactionClient,
  withPgTransaction,
} from "./database.ts";

const callTransaction = Symbol("callTransaction");

type CallTransactionContext = ActionContext & {
  readonly [callTransaction]?: PgTransactionClient;
};

export function joinCallTransaction<T extends ActionContext>(
  context: T,
  transaction: PgTransactionClient,
): T {
  return Object.assign({}, context, { [callTransaction]: transaction });
}

export function withActionTransaction<T>(
  database: PgDatabase,
  action: Pick<ActionDefinition, "policy">,
  context: ActionContext,
  work: (transaction: PgTransactionClient) => Promise<T>,
  isolation: TransactionIsolation,
): Promise<T> {
  const joined = (context as CallTransactionContext)[callTransaction];
  if (joined !== undefined && action.policy.type === ActionKind.Command) {
    return work(transactionWithSignal(joined, context.signal));
  }
  return withPgTransaction(database, work, context.signal, isolation);
}
