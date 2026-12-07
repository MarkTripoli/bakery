import nodeAssert from "node:assert/strict";

type ErrorClass<E extends Error> = abstract new(...args: never[]) => E;

export function assertExists<T>(
  actual: T,
  message?: string,
): asserts actual is NonNullable<T> {
  nodeAssert.ok(
    actual !== undefined && actual !== null,
    message ?? `Expected a value, got ${String(actual)}`,
  );
}

export function assertInstanceOf<T>(
  actual: unknown,
  expected: abstract new(...args: never[]) => T,
  message?: string,
): asserts actual is T {
  nodeAssert.ok(
    actual instanceof expected,
    message ?? `Expected an instance of ${expected.name}`,
  );
}

export function assertLessOrEqual<T>(
  actual: T,
  expected: T,
  message?: string,
): void {
  nodeAssert.ok(
    actual <= expected,
    message ?? `Expected ${String(actual)} <= ${String(expected)}`,
  );
}

export function assert(
  expression: unknown,
  message?: string,
): asserts expression {
  nodeAssert.ok(expression, message);
}

export function assertFalse(
  expression: unknown,
  message?: string,
): asserts expression is false | 0 | 0n | "" | null | undefined {
  nodeAssert.ok(!expression, message);
}

export function assertEquals<T>(
  actual: T,
  expected: T,
  message?: string,
): void {
  nodeAssert.deepStrictEqual(actual, expected, message);
}

export function assertNotEquals<T>(
  actual: T,
  expected: T,
  message?: string,
): void {
  nodeAssert.notDeepStrictEqual(actual, expected, message);
}

export function assertStrictEquals<T>(
  actual: unknown,
  expected: T,
  message?: string,
): asserts actual is T {
  nodeAssert.strictEqual(actual, expected, message);
}

export function assertMatch(
  actual: string,
  expected: RegExp,
  message?: string,
): void {
  nodeAssert.match(actual, expected, message);
}

export function assertStringIncludes(
  actual: string,
  expected: string,
  message?: string,
): void {
  nodeAssert.ok(
    actual.includes(expected),
    message ??
      `Expected ${JSON.stringify(actual)} to include ${
        JSON.stringify(expected)
      }`,
  );
}

export function assertAlmostEquals(
  actual: number,
  expected: number,
  tolerance = Number.isFinite(expected) ? Math.abs(expected * 1e-7) : 1e-7,
  message?: string,
): void {
  nodeAssert.ok(
    Object.is(actual, expected) || Math.abs(expected - actual) <= tolerance,
    message ?? `Expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}

function checkError<E extends Error>(
  error: unknown,
  expected: ErrorClass<E>,
  includes?: string,
  message?: string,
): E {
  nodeAssert.ok(
    error instanceof expected,
    message ?? `Expected an instance of ${expected.name}, got ${String(error)}`,
  );
  if (includes !== undefined) {
    assertStringIncludes(error.message, includes, message);
  }
  return error;
}

export function assertThrows(fn: () => unknown, message?: string): unknown;
export function assertThrows<E extends Error>(
  fn: () => unknown,
  expected: ErrorClass<E>,
  includes?: string,
  message?: string,
): E;
export function assertThrows(
  fn: () => unknown,
  expected?: ErrorClass<Error> | string,
  includes?: string,
  message?: string,
): unknown {
  try {
    fn();
  } catch (error) {
    return typeof expected === "function"
      ? checkError(error, expected, includes, message)
      : error;
  }
  nodeAssert.fail(
    typeof expected === "string"
      ? expected
      : message ?? "Expected function to throw",
  );
}

export function assertRejects(
  fn: () => PromiseLike<unknown>,
  message?: string,
): Promise<unknown>;
export function assertRejects<E extends Error>(
  fn: () => PromiseLike<unknown>,
  expected: ErrorClass<E>,
  includes?: string,
  message?: string,
): Promise<E>;
export async function assertRejects(
  fn: () => PromiseLike<unknown>,
  expected?: ErrorClass<Error> | string,
  includes?: string,
  message?: string,
): Promise<unknown> {
  const label = typeof expected === "string" ? expected : message;
  let returned: PromiseLike<unknown>;
  try {
    returned = fn();
  } catch (error) {
    nodeAssert.fail(
      label ?? `Function threw instead of rejecting: ${String(error)}`,
    );
  }
  nodeAssert.ok(
    typeof returned?.then === "function",
    label ?? "Expected function to return a promise",
  );
  try {
    await returned;
  } catch (error) {
    return typeof expected === "function"
      ? checkError(error, expected, includes, message)
      : error;
  }
  nodeAssert.fail(label ?? "Expected function to reject");
}
