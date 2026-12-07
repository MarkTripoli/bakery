Deno.test({ name: "skipped before the await", ignore: true, fn: () => {} });
Deno.test("registered before the await", () => {});

await new Promise((resolve) => setTimeout(resolve, 200));

Deno.test("registered after the await", () => {});
