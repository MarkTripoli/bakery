import { test } from "node:test";
import {
  assert,
  assertAlmostEquals,
  assertEquals,
  assertExists,
  assertFalse,
  assertInstanceOf,
  assertLessOrEqual,
  assertMatch,
  assertNotEquals,
  assertRejects,
  assertStrictEquals,
  assertStringIncludes,
  assertThrows,
} from "../helpers/assert.ts";

const boom = () => {
  throw new TypeError("boom happened");
};

test("every assertion passes on a true claim", async () => {
  assert(1);
  assertExists(0);
  assertInstanceOf(new TypeError(), Error);
  assertLessOrEqual(1, 1);
  assertFalse(0);
  assertEquals({ a: [1] }, { a: [1] });
  assertNotEquals({ a: 1 }, { a: 2 });
  assertStrictEquals("a", "a");
  assertMatch("abc", /b/);
  assertStringIncludes("abc", "bc");
  assertAlmostEquals(0.1 + 0.2, 0.3);
  assertEquals(assertThrows(boom, TypeError, "boom").message, "boom happened");
  const rejected = await assertRejects(
    () => Promise.reject(new TypeError("late")),
    TypeError,
  );
  assertEquals(rejected.message, "late");
});

test("every assertion fails on a false claim", async () => {
  const claims: (() => unknown)[] = [
    () => assert(0),
    () => assertExists(null),
    () => assertExists(undefined),
    () => assertInstanceOf({}, Error),
    () => assertLessOrEqual(2, 1),
    () => assertFalse(1),
    () => assertEquals<object>({ a: undefined }, {}),
    () => assertEquals(new URL("http://a/"), new URL("http://b/")),
    () => assertNotEquals({ a: 1 }, { a: 1 }),
    () => assertStrictEquals({}, {}),
    () => assertMatch("abc", /z/),
    () => assertStringIncludes("abc", "z"),
    () => assertAlmostEquals(1, 1.1),
    () => assertThrows(() => 1),
    () => assertThrows(boom, RangeError),
    () => assertThrows(boom, TypeError, "other"),
  ];
  for (const claim of claims) {
    let failed = false;
    try {
      claim();
    } catch {
      failed = true;
    }
    assert(failed, String(claim));
  }
  const rejections: (() => Promise<unknown>)[] = [
    () => assertRejects(() => Promise.resolve(1)),
    () => assertRejects(() => boom()),
    () => assertRejects(() => Promise.reject(new Error("x")), RangeError),
    () => assertRejects(() => Promise.reject(new Error("x")), Error, "y"),
  ];
  for (const claim of rejections) {
    let failed = false;
    try {
      await claim();
    } catch {
      failed = true;
    }
    assert(failed, String(claim));
  }
});
