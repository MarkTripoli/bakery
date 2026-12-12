import type { Page } from "@playwright/test";

export type RouteCoverageEntry = {
  readonly id: string;
  readonly path: string;
  readonly classification: string;
  readonly states: readonly string[];
};

export type RouteCoverage = {
  readonly routes: readonly RouteCoverageEntry[];
  readonly shellStates: readonly string[];
  readonly authStates: readonly string[];
};

function routeEntry(candidate: unknown): RouteCoverageEntry {
  if (candidate === null || typeof candidate !== "object") {
    throw new Error("route entry must be an object");
  }
  if (
    !("id" in candidate) || typeof candidate.id !== "string" ||
    !("path" in candidate) || typeof candidate.path !== "string" ||
    !("classification" in candidate) ||
    typeof candidate.classification !== "string" ||
    !("states" in candidate) || !Array.isArray(candidate.states)
  ) {
    throw new Error(
      "route entry must declare id, path, classification, states",
    );
  }
  const states: unknown[] = candidate.states;
  for (const state of states) {
    if (typeof state !== "string") {
      throw new Error(`route ${candidate.id} must declare string states`);
    }
  }
  return {
    id: candidate.id,
    path: candidate.path,
    classification: candidate.classification,
    states: states.map(String),
  };
}

function stringArray(value: unknown, label: string): readonly string[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
  return value.map((entry) => {
    if (typeof entry !== "string") throw new Error(`${label} must be strings`);
    return entry;
  });
}

export async function readRouteCoverage(page: Page): Promise<RouteCoverage> {
  const value: unknown = await page.evaluate(
    `(() => {
      const hook = window.__bakeryRouteCoverage;
      if (!hook) throw new Error("route coverage hook missing");
      return {
        routes: hook.routeCoverage.map((route) => ({
          id: route.id,
          path: route.path,
          classification: route.classification,
          states: [...route.states],
        })),
        shellStates: [...hook.shellFixtureStates],
        authStates: [...hook.authFixtureStates],
      };
    })()`,
  );
  if (
    value === null || typeof value !== "object" ||
    !("routes" in value) || !Array.isArray(value.routes) ||
    !("shellStates" in value) || !("authStates" in value)
  ) {
    throw new Error("route coverage module did not expose routes and states");
  }
  const routes: unknown[] = value.routes;
  return {
    routes: routes.map(routeEntry),
    shellStates: stringArray(value.shellStates, "shell state"),
    authStates: stringArray(value.authStates, "auth fixture state"),
  };
}

export type RoutedCase = { readonly id: string; readonly path: string };

export function routedCases(
  coverage: RouteCoverage,
): readonly RoutedCase[] {
  return coverage.routes.flatMap((route) => {
    if (route.id === "fixture-auth") {
      return coverage.authStates.map((state) => ({
        id: `${route.id}:${state}`,
        path: route.path.replace("$state", state),
      }));
    }
    return route.path.includes("$state")
      ? route.states.map((state) => ({
        id: `${route.id}:${state}`,
        path: route.path.replace("$state", state),
      }))
      : [{ id: route.id, path: route.path }];
  });
}
