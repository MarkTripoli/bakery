import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { assertEquals } from "../helpers/assert.ts";
import { readBudgetRuntimeConfig } from "../../packages/config/src/env.ts";

const names = [
  "BAKERY_BUDGET_INSTALLATION_MONTHLY_LIMIT_USD",
  "BAKERY_BUDGET_RESERVATION_TTL_SECONDS",
  "BAKERY_BUDGET_MAX_RUN_DURATION_SECONDS",
];

const stacks: Record<string, (name: string) => string> = {
  "infra/compose.yaml": (name) => `^ {6}${name}: \\$\\{${name}-([^}]+)\\}$`,
  ".env.example": (name) => `^${name}=(.+)$`,
  "docs/runbooks/worktree-dev-stack.md": (name) => `^export ${name}=(\\S+)$`,
};

for (const [path, assignment] of Object.entries(stacks)) {
  test(`a stack set up from ${path} can fund a task`, async () => {
    const text = await readFile(
      new URL(`../../${path}`, import.meta.url),
      "utf8",
    );
    const env = Object.fromEntries(
      names.map((
        name,
      ) => [name, new RegExp(assignment(name), "m").exec(text)?.[1]]),
    );
    assertEquals(readBudgetRuntimeConfig(env), {
      installationMonthlyLimitUsd: "100",
      reservationTtlSeconds: 3600,
      maxRunDurationSeconds: 86400,
    });
  });
}
