import { expect, type Page } from "@playwright/test";
import {
  API,
  EDIT,
  installWorkflowEditor,
  type Start,
} from "./workflow-editor-fixture.ts";

export type Scene = {
  readonly id: string;
  readonly routeId: string;
  readonly path: string;
  readonly arrange: (page: Page) => Promise<void>;
  readonly reveal: (page: Page) => Promise<void>;
};

const nightlyStarts: readonly Start[] = [1, 2, 3].map((number) => ({
  id: "nightly-" + number,
  on: { kind: "schedule", cron: "0 2 * * *", timezone: "Europe/London" },
  inputs: { repositoryId: API.id },
}));

const startCard = (page: Page) => page.locator("[data-card='start']");

export const SCENES: readonly Scene[] = [
  {
    id: "workflow editor with three automatic starts open",
    routeId: "library-workflow-editor",
    path: EDIT,
    arrange: async (page) => {
      await installWorkflowEditor(page, { starts: nightlyStarts });
    },
    reveal: async (page) => {
      await expect(startCard(page)).toBeVisible();
      await startCard(page).getByRole("button").first().click();
      const bar = page.getByTestId("editor-step-bar");
      if (await bar.isVisible()) await bar.click();
      await expect(page.getByTestId("start-row")).toHaveCount(3);
    },
  },
];
