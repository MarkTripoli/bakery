/** Postgres SQLSTATE for a unique-constraint violation. */
export const POSTGRES_UNIQUE_VIOLATION = "23505";

export const POSTGRES_FOREIGN_KEY_REFUSALS: readonly string[] = [
  "23503",
  "23001",
];

export function isPostgresForeignKeyRefusal(error: unknown): boolean {
  return POSTGRES_FOREIGN_KEY_REFUSALS.includes(postgresErrorCode(error) ?? "");
}

/** Reads `.code` off an unknown thrown value without asserting its shape. */
export function postgresErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return undefined;
  }
  const { code } = error;
  return typeof code === "string" ? code : undefined;
}

/** Reads `.cause` off an unknown thrown value without asserting its shape. */
function errorCause(error: unknown): unknown {
  if (typeof error !== "object" || error === null || !("cause" in error)) {
    return undefined;
  }
  return error.cause;
}

/**
 * Walks `.cause` chains (kysely/pg wrap the driver error) looking for a
 * Postgres unique-violation. Only this specific, identified failure means
 * "the code was already accepted or is in flight"; anything else (a
 * connection drop, a genuine adapter bug) must surface as a 500, not be
 * silently reinterpreted as a wrong code.
 */
export function isPostgresUniqueViolation(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current !== undefined; depth++) {
    if (postgresErrorCode(current) === POSTGRES_UNIQUE_VIOLATION) return true;
    current = errorCause(current);
  }
  return false;
}

/** Postgres SQLSTATE for a detected deadlock: one transaction was aborted. */
export const POSTGRES_DEADLOCK_DETECTED = "40P01";

/** True when `error`, or a cause it wraps, is a Postgres deadlock abort. */
export function isPostgresDeadlock(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current !== undefined; depth++) {
    if (postgresErrorCode(current) === POSTGRES_DEADLOCK_DETECTED) return true;
    current = errorCause(current);
  }
  return false;
}

const POSTGRES_BUSY_SQLSTATES: ReadonlySet<string> = new Set([
  "57014",
  "55P03",
  "53300",
  "53400",
  "40001",
  "40P01",
  "57P01",
  "57P03",
  "08000",
  "08001",
  "08003",
  "08004",
  "08006",
]);

const POOL_EXHAUSTED_MESSAGE =
  /timeout exceeded when trying to connect|connection terminated unexpectedly/i;

export function isPostgresBusy(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current !== undefined; depth++) {
    if (POSTGRES_BUSY_SQLSTATES.has(postgresErrorCode(current) ?? "")) {
      return true;
    }
    if (
      current instanceof Error && !("code" in current) &&
      POOL_EXHAUSTED_MESSAGE.test(current.message)
    ) return true;
    current = errorCause(current);
  }
  return false;
}
