import { AssertionError } from "node:assert";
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
  assertNotMatch,
  assertNotStrictEquals,
  assertRejects,
  assertStrictEquals,
  assertStringIncludes,
  assertThrows,
} from "../helpers/assert.ts";

const query = (value: number) => new URLSearchParams(`a=${value}`);

const bare = (fields: Record<string, unknown>) =>
  Object.assign(Object.create(null), fields);

const boom = () => {
  throw new TypeError("boom happened");
};

class Sealed {
  readonly #value: number;
  constructor(value: number) {
    this.#value = value;
  }
  get value(): number {
    return this.#value;
  }
}

test("every assertion passes on a true claim", async () => {
  assert(1);
  assertExists(0);
  assertInstanceOf(new TypeError(), Error);
  assertLessOrEqual(1, 1);
  assertFalse(0);
  assertEquals({ a: [1] }, { a: [1] });
  assertNotEquals({ a: 1 }, { a: 2 });
  assertEquals(bare({ a: [bare({ b: 1 })] }), { a: [{ b: 1 }] });
  assertEquals(
    new Map([["k", new Set([bare({})])]]),
    new Map([["k", new Set([{}])]]),
  );
  assertEquals(new URLSearchParams("a=1"), new URLSearchParams("a=1"));
  assertEquals(new Headers({ a: "1" }), new Headers({ a: "1" }));
  assertEquals(new Sealed(1), new Sealed(1));
  const response = new Response(null);
  assertEquals({ response }, { response });
  assertEquals(
    new Set([query(1), query(2)]),
    new Set([query(2), query(1)]),
  );
  assertEquals(
    new Map([[{ k: 1 }, query(1)], [{ k: 2 }, query(2)]]),
    new Map([[{ k: 2 }, query(2)], [{ k: 1 }, query(1)]]),
  );
  assertNotEquals(new URLSearchParams("a=1"), new URLSearchParams("a=2"));
  assertStrictEquals("a", "a");
  assertNotStrictEquals({}, {});
  assertMatch("abc", /b/);
  assertNotMatch("abc", /z/);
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
    () => assertEquals(bare({ a: [bare({ b: 1 })] }), { a: [{ b: 2 }] }),
    () => assertNotEquals(bare({ a: 1 }), { a: 1 }),
    () => assertEquals(bare({ a: undefined }), {}),
    () =>
      assertEquals(
        Object.assign(new Map([["k", 1]]), { extra: 1 }),
        new Map([["k", 1]]),
      ),
    () => assertEquals(Object.assign(new Set([1]), { extra: 1 }), new Set([1])),
    () => assertNotEquals(new Map([["k", 1]]), new Map([["k", 1]])),
    () =>
      assertEquals(
        Object.assign(new Set([1]), { extra: new Headers({ a: "1" }) }),
        Object.assign(new Set([1]), { extra: new Headers({ a: "2" }) }),
      ),
    () => assertEquals(new URLSearchParams("a=1"), new URLSearchParams("a=2")),
    () =>
      assertEquals(
        { in: [new URLSearchParams("a=1")] },
        { in: [new URLSearchParams("a=2")] },
      ),
    () => assertEquals(new Headers({ a: "1" }), new Headers()),
    () =>
      assertEquals(
        new Map([["k", new Headers({ a: "1" })]]),
        new Map([["k", new Headers({ a: "2" })]]),
      ),
    () =>
      assertEquals(
        new Response(null, { status: 200 }),
        new Response(null, { status: 404 }),
      ),
    () => assertEquals(new Request("http://a/"), new Request("http://b/")),
    () => assertEquals(new Sealed(1), new Sealed(2)),
    () => assertEquals(new Response(null), new Response(null)),
    () => assertEquals(new Set([query(1)]), new Set([query(2)])),
    () =>
      assertEquals(
        new Map([[{ k: 1 }, query(1)]]),
        new Map([[{ k: 1 }, query(2)]]),
      ),
    () => {
      const shared = query(1);
      assertEquals([shared, shared], [query(1), query(2)]);
    },
    () => assertEquals(new Intl.Locale("en"), new Intl.Locale("fr")),
    () => assertEquals(new WeakMap(), new WeakMap()),
    () => assertStrictEquals({}, {}),
    () => assertNotStrictEquals("a", "a"),
    () => assertMatch("abc", /z/),
    () => assertNotMatch("abc", /b/),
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
    } catch (error) {
      failed = error instanceof AssertionError;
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
    } catch (error) {
      failed = error instanceof AssertionError;
    }
    assert(failed, String(claim));
  }
});
