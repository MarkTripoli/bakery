import nodeAssert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";

type ErrorClass<E extends Error> = abstract new(...args: never[]) => E;

const EQUAL_ONLY_AS_ITSELF = [
  Request,
  Response,
  ReadableStream,
  WeakMap,
  WeakSet,
  WeakRef,
];

function isPlainContainer(value: unknown): value is object {
  if (typeof value !== "object" || value === null) return false;
  const prototype = Object.getPrototypeOf(value);
  if (
    prototype === null || prototype === Object.prototype ||
    prototype === Array.prototype
  ) {
    return true;
  }
  return (prototype === Map.prototype || prototype === Set.prototype) &&
    Reflect.ownKeys(value).length === 0;
}

function withObjectPrototypes(
  value: unknown,
  copies = new Map<object, unknown>(),
): unknown {
  if (!isPlainContainer(value)) return value;
  const known = copies.get(value);
  if (known !== undefined) return known;
  const copy = (inner: unknown) => withObjectPrototypes(inner, copies);
  if (value instanceof Map) {
    const map = new Map();
    copies.set(value, map);
    for (const [key, inner] of value) map.set(copy(key), copy(inner));
    return map;
  }
  if (value instanceof Set) {
    const set = new Set();
    copies.set(value, set);
    for (const inner of value) set.add(copy(inner));
    return set;
  }
  const result = Array.isArray(value) ? new Array(value.length) : {};
  copies.set(value, result);
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
    if (!descriptor.enumerable) continue;
    Object.defineProperty(result, key, {
      ...descriptor,
      ...("value" in descriptor ? { value: copy(descriptor.value) } : {}),
    });
  }
  return result;
}

function comparedKeys(value: object): PropertyKey[] {
  const prototype = Object.getPrototypeOf(value);
  const own = Reflect.ownKeys(value);
  if (
    prototype === null || prototype === Object.prototype ||
    prototype === Array.prototype
  ) {
    return own.filter((key) =>
      Object.prototype.propertyIsEnumerable.call(value, key)
    );
  }
  const getters: string[] = [];
  for (
    let next = prototype;
    next !== null && next !== Object.prototype;
    next = Object.getPrototypeOf(next)
  ) {
    const descriptors = Object.getOwnPropertyDescriptors(next);
    for (const [name, descriptor] of Object.entries(descriptors)) {
      if (descriptor.get !== undefined) getters.push(name);
    }
  }
  return [...own, ...getters];
}

function hidesADifference(
  actual: unknown,
  expected: unknown,
  path: [object, object][] = [],
): boolean {
  if (
    Object.is(actual, expected) || typeof actual !== "object" ||
    typeof expected !== "object" || actual === null || expected === null ||
    ArrayBuffer.isView(actual) ||
    path.some(([left, right]) => left === actual && right === expected)
  ) {
    return false;
  }
  if (EQUAL_ONLY_AS_ITSELF.some((type) => actual instanceof type)) return true;
  if (actual instanceof Intl.Locale) {
    return String(actual) !== String(expected);
  }
  const inside: [object, object][] = [...path, [actual, expected]];
  const differs = (left: unknown, right: unknown) =>
    !isDeepStrictEqual(left, right) || hidesADifference(left, right, inside);
  if (
    actual instanceof URLSearchParams || actual instanceof Headers ||
    actual instanceof FormData
  ) {
    return differs([...actual], [...expected as typeof actual]);
  }
  if (actual instanceof Map || actual instanceof Set) {
    if (
      comparedKeys(actual).some((key) =>
        differs(Reflect.get(actual, key), Reflect.get(expected, key))
      )
    ) {
      return true;
    }
    const other = expected as Map<unknown, unknown>;
    const unmatched = [...other.entries()].filter(([key]) =>
      typeof key === "object"
    );
    return [...actual.entries()].some(([key, value]) => {
      if (typeof key !== "object") {
        return actual instanceof Map && differs(value, other.get(key));
      }
      const found = unmatched.findIndex((entry) =>
        !differs([key, value], entry)
      );
      if (found >= 0) unmatched.splice(found, 1);
      return found < 0;
    });
  }
  return comparedKeys(actual).some((key) =>
    differs(Reflect.get(actual, key), Reflect.get(expected, key))
  );
}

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

export function fail(message?: string): never {
  nodeAssert.fail(message);
}

export function assertEquals<T>(
  actual: T,
  expected: T,
  message?: string,
): void {
  const left = withObjectPrototypes(actual);
  const right = withObjectPrototypes(expected);
  nodeAssert.deepStrictEqual(left, right, message);
  nodeAssert.ok(
    !hidesADifference(left, right),
    message ?? "Values differ in state node:assert does not compare",
  );
}

export function assertNotEquals<T>(
  actual: T,
  expected: T,
  message?: string,
): void {
  const left = withObjectPrototypes(actual);
  const right = withObjectPrototypes(expected);
  nodeAssert.ok(
    !isDeepStrictEqual(left, right) || hidesADifference(left, right),
    message ?? "Expected the values to differ",
  );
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

export function assertNotStrictEquals(
  actual: unknown,
  expected: unknown,
  message?: string,
): void {
  nodeAssert.notStrictEqual(actual, expected, message);
}

export function assertNotMatch(
  actual: string,
  expected: RegExp,
  message?: string,
): void {
  nodeAssert.doesNotMatch(actual, expected, message);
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
