import { expect, type Page, test } from "@playwright/test";
import { registerPageHealth } from "./helpers/page-health.ts";
import { stillReadStates } from "./helpers/read-states.ts";
import { still } from "./helpers/stills.ts";
import {
  alertChannel,
  alertRule,
  alertsFixture,
  type FixtureEvent,
} from "./helpers/alerts-fixture.ts";

registerPageHealth(test);

const TAB = "/installation/monitoring/alerts";
const minutesAgo = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString();

const HISTORY: FixtureEvent[] = [
  {
    id: "00000000-0000-4000-8000-000000009001",
    kind: "fired",
    rule: "queue_age",
    subject: "installation",
    text: "The oldest job ready to run has waited 34 minutes.",
    occurredAt: minutesAgo(12),
    channelsOk: 1,
    channelsFailed: 1,
  },
  {
    id: "00000000-0000-4000-8000-000000009002",
    kind: "resolved",
    rule: "worker_lost",
    subject: "machine-1",
    text: "Build machine reports again.",
    occurredAt: minutesAgo(60),
    channelsOk: 2,
    channelsFailed: 0,
  },
  {
    id: "00000000-0000-4000-8000-000000009003",
    kind: "fired",
    rule: "worker_lost",
    subject: "machine-1",
    text: "Build machine has not reported for 5 minutes.",
    occurredAt: minutesAgo(95),
    channelsOk: 2,
    channelsFailed: 0,
  },
  {
    id: "00000000-0000-4000-8000-000000009004",
    kind: "test",
    rule: null,
    subject: null,
    text:
      "This is a test alert from Bakery. If you can read it, alerts reach you.",
    occurredAt: minutesAgo(300),
    channelsOk: 0,
    channelsFailed: 0,
  },
];

const FIRING = [{
  rule: "queue_age",
  subject: "installation",
  text: "The oldest job ready to run has waited 34 minutes.",
  firedAt: minutesAgo(12),
}];

const open = async (page: Page, path: string) => {
  await page.goto(path);
};

for (
  const viewport of [
    { name: "desktop", width: 1440, height: 900 },
    { name: "phone", width: 390, height: 844 },
  ]
) {
  test.describe(`${viewport.name}: alerts`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test("the tab lists the five alerts and says where they go", async ({ page }) => {
      await alertsFixture(page, { channels: [alertChannel(1)] });
      await open(page, TAB);
      await expect(page.getByRole("heading", { name: "Monitoring", level: 1 }))
        .toBeVisible();
      await expect(page.getByRole("tab", { name: "Destinations" }))
        .toBeVisible();
      await expect(page.getByRole("tab", { name: "Alerts", selected: true }))
        .toBeVisible();
      await expect(page.getByRole("tab", { name: "Alert channels" }))
        .toBeVisible();
      await expect(page.getByRole("tab", { name: "Alert history" }))
        .toBeVisible();
      for (
        const name of [
          "A Bakery service stops",
          "A machine is lost",
          "Work waits too long",
          "A model provider has an incident",
          "Telemetry is being dropped",
        ]
      ) {
        await expect(page.getByText(name, { exact: true }).first())
          .toBeVisible();
      }
      await expect(
        page.getByText("The oldest waiting job is older than 15 minutes"),
      ).toBeVisible();
      await expect(
        page.getByText("A destination drops at least 1 record between checks"),
      ).toBeVisible();
      await expect(page.getByText("Alerts go to every channel that is on."))
        .toBeVisible();
      await expect(page.getByText("Alerts have nowhere to go.")).toHaveCount(0);
      await expect(page.getByText("Recent alerts")).toHaveCount(0);
      await expect(page.getByText("Work waits too long", { exact: true }))
        .toHaveCount(1);
      await page.mouse.move(700, 700);
      await still(page, "alerts-tab");
    });

    test("with no channel the tab says alerts have nowhere to go and offers Add channel", async ({ page }) => {
      await alertsFixture(page);
      await open(page, TAB);
      await expect(
        page.getByText(
          "Alerts have nowhere to go. Add a channel to receive them.",
        ),
      ).toBeVisible();
      await page.getByRole("button", { name: "Add channel" }).click();
      await expect(page).toHaveURL(/\/alerts\?tab=channels$/);
      await expect(
        page.getByRole("tab", { name: "Alert channels", selected: true }),
      )
        .toBeVisible();
      await page.getByRole("button", { name: "Add channel" }).click();
      await expect(page).toHaveURL(/\/alerts\/channels\/new$/);
      await expect(
        page.getByRole("heading", { name: "Add a signed webhook", level: 1 }),
      ).toBeVisible();
    });

    test("what is happening now and what happened before read apart", async ({ page }) => {
      await alertsFixture(page, {
        channels: [
          alertChannel(1),
          alertChannel(2, {
            state: "failing",
            lastAnswerOk: false,
            lastAnswerReason: "It answered 500.",
          }),
        ],
        rules: [
          alertRule("service_down"),
          alertRule("worker_lost"),
          alertRule("queue_age", { firing: 1 }),
          alertRule("route_incident"),
          alertRule("export_loss"),
        ],
        events: HISTORY,
        firing: FIRING,
      });
      await open(page, TAB);
      await expect(page.getByText("1 alert is happening now.")).toBeVisible();
      await expect(page.getByRole("tab", { name: "Alert channels" }))
        .toContainText("A channel is failing");
      await expect(page.getByRole("tab", { name: "Alert history 1" }))
        .toBeVisible();
      await page.getByRole("button", { name: "See alert history" }).click();
      await expect(page).toHaveURL(/\/alerts\?tab=history$/);
      const happening = page.locator("[data-firing]");
      await expect(happening).toHaveCount(1);
      await expect(happening).toContainText("Work waits too long");
      await expect(happening).toContainText("Happening now");
      const rows = page.locator("[data-event]");
      await expect(rows).toHaveCount(4);
      await expect(rows.nth(0)).toContainText("Started");
      await expect(rows.nth(0)).toContainText("1 delivered");
      await expect(rows.nth(0)).toContainText("1 not delivered");
      await expect(rows.nth(1)).toContainText("Over after 35 minutes");
      await expect(rows.nth(3)).toContainText("Test message");
      await expect(rows.nth(3)).toContainText("Not sent: no channel was on");
      await page.mouse.move(700, 700);
      await still(page, "alerts-history");
      await page.getByRole("tab", { name: "Alert channels" }).click();
      await expect(page).toHaveURL(/\/alerts\?tab=channels$/);
      await expect(page.getByText("Failing", { exact: true })).toBeVisible();
      await page.mouse.move(700, 700);
      await still(page, "alerts-channels");
    });

    test("Load more reads the next page of recent alerts", async ({ page }) => {
      const many: FixtureEvent[] = Array.from({ length: 30 }, (_, index) => ({
        id: `00000000-0000-4000-8000-0000000095${
          String(index).padStart(2, "0")
        }`,
        kind: "fired",
        rule: "queue_age",
        subject: `subject-${index}`,
        text: `Waited ${index + 20} minutes.`,
        occurredAt: minutesAgo(index + 1),
        channelsOk: 1,
        channelsFailed: 0,
      }));
      await alertsFixture(page, { channels: [alertChannel(1)], events: many });
      await open(page, `${TAB}?tab=history`);
      await expect(page.locator("[data-event]")).toHaveCount(25);
      await page.getByRole("button", { name: "Load more" }).click();
      await expect(page.locator("[data-event]")).toHaveCount(30);
      await expect(page.getByRole("button", { name: "Load more" })).toHaveCount(
        0,
      );
    });

    test("the switch turns one alert off with the rule's version", async ({ page }) => {
      const { seen } = await alertsFixture(page, {
        channels: [alertChannel(1)],
      });
      await open(page, TAB);
      const toggle = page.getByRole("switch", {
        name: "Alert when Work waits too long",
      });
      await expect(toggle).toBeChecked();
      await toggle.click();
      await expect.poll(() => seen.ruleUpdates.length).toBe(1);
      expect(seen.ruleUpdates[0]).toEqual({
        body: { rule: "queue_age", enabled: false },
        ifMatch: '"v1"',
      });
      await expect(toggle).not.toBeChecked();
    });

    test("an alert's page edits the limit in minutes and saves seconds", async ({ page }) => {
      const { seen } = await alertsFixture(page, {
        channels: [alertChannel(1)],
        rules: [
          alertRule("service_down"),
          alertRule("worker_lost", { threshold: 90 }),
          alertRule("queue_age"),
          alertRule("route_incident"),
          alertRule("export_loss"),
        ],
      });
      await open(page, TAB);
      await page.getByRole("button", { name: "Edit: Work waits too long" })
        .click();
      await expect(page).toHaveURL(/\/alerts\/queue_age$/);
      await expect(
        page.getByRole("heading", { name: "Work waits too long", level: 1 }),
      ).toBeVisible();
      const limit = page.getByRole("textbox", { name: "Limit in minutes" });
      await expect(limit).toHaveValue("15");
      await expect(page.getByText("From 1 to 10080 minutes.")).toBeVisible();
      await expect(
        page.getByText("Bakery also sends a message when the alert is over."),
      ).toBeVisible();
      await expect(page.getByText("It has not fired yet.")).toBeVisible();
      await page.mouse.move(700, 700);
      await still(page, "alert-rule");
      await limit.fill("0");
      await expect(page.getByText("Enter a whole number from 1 to 10080."))
        .toBeVisible();
      await expect(page.getByRole("button", { name: "Save" })).toBeDisabled();
      await limit.fill("2.5");
      await expect(page.getByText("Enter a whole number from 1 to 10080."))
        .toBeVisible();
      await limit.fill("10");
      await page.getByRole("button", { name: "Save" }).click();
      await expect.poll(() => seen.ruleUpdates.length).toBe(1);
      expect(seen.ruleUpdates[0]).toEqual({
        body: { rule: "queue_age", threshold: 600 },
        ifMatch: '"v1"',
      });
      await expect(page).toHaveURL(/\/installation\/monitoring\/alerts$/);
      await expect(
        page.getByText("The oldest waiting job is older than 10 minutes"),
      )
        .toBeVisible();
      await open(page, `${TAB}/worker_lost`);
      await expect(page.getByRole("textbox", { name: "Limit in minutes" }))
        .toHaveValue("2");
      await expect(page.getByText("Saved as 90 seconds.")).toBeVisible();
    });

    test("the telemetry alert counts records, not minutes", async ({ page }) => {
      await alertsFixture(page, { channels: [alertChannel(1)] });
      await open(page, `${TAB}/export_loss`);
      await expect(page.getByRole("textbox", { name: "Records dropped" }))
        .toHaveValue("1");
      await expect(page.getByText("From 1 to 1000000 records.")).toBeVisible();
    });

    test("a rule saved elsewhere asks for a reload before saving again", async ({ page }) => {
      await alertsFixture(page, {
        channels: [alertChannel(1)],
        ruleConflictOnce: true,
      });
      await open(page, `${TAB}/queue_age`);
      await page.getByRole("textbox", { name: "Limit in minutes" }).fill("20");
      await page.getByRole("button", { name: "Save" }).click();
      await expect(page.getByText("This alert changed since you opened it."))
        .toBeVisible();
      await page.getByRole("button", { name: "Reload" }).click();
      await expect(page.getByText("This alert changed since you opened it."))
        .toHaveCount(0);
    });

    test("its loading, failed and refused reads each say so", async ({ page }) => {
      await alertsFixture(page);
      await stillReadStates(page, "alerts", {
        path: TAB,
        endpoint: "/v1/installation/alert-rules",
        failed: "Alerts could not be loaded.",
        refused: "This page was not found.",
      });
    });

    test("an unknown alert says it was not found", async ({ page }) => {
      await alertsFixture(page);
      await open(page, `${TAB}/not_a_rule`);
      await expect(page.getByText("This alert was not found")).toBeVisible();
    });
  });
}

test.describe("channels", () => {
  test.beforeEach(async ({ page, isMobile }) => {
    if (!isMobile) await page.setViewportSize({ width: 1440, height: 900 });
  });

  test("adding a webhook shows its signing secret once, then lists it", async ({ page }) => {
    const { seen } = await alertsFixture(page);
    await page.goto(`${TAB}/channels/new`);
    await expect(page.getByRole("button", { name: "Save and turn on" }))
      .toBeDisabled();
    await page.getByRole("textbox", { name: "Name" }).fill("On-call hook");
    await page.getByRole("textbox", { name: "Address" })
      .fill("https://hooks.example.com/oncall");
    await page.mouse.move(700, 700);
    await still(page, "alert-channel-new");
    await page.getByRole("button", { name: "Save and turn on" }).click();
    await expect.poll(() => seen.channelCreates.length).toBe(1);
    expect(seen.channelCreates[0]).toMatchObject({
      kind: "webhook",
      name: "On-call hook",
      values: { address: "https://hooks.example.com/oncall" },
    });
    await expect(page.getByText("bkr_whsec_test_secret_1")).toBeVisible();
    await expect(page.getByText("Copy it now. Bakery will not show it again."))
      .toBeVisible();
    await expect(page.getByRole("button", { name: "Save and turn on" }))
      .toHaveCount(0);
    await still(page, "alert-channel-secret");
    await page.getByRole("button", { name: "I have copied it" }).click();
    await expect(page).toHaveURL(
      /\/installation\/monitoring\/alerts\?tab=channels$/,
    );
    await expect(page.getByRole("link", { name: "On-call hook" }))
      .toBeVisible();
    await expect(page.getByText("Not tested yet", { exact: true }))
      .toBeVisible();
    await expect(page.getByText("bkr_whsec_test_secret_1")).toHaveCount(0);
  });

  test("a name already taken says so", async ({ page }) => {
    await alertsFixture(page, {
      createProblem: {
        status: 409,
        code: "STATE_CONFLICT",
        reason: "name_taken",
      },
    });
    await page.goto(`${TAB}/channels/new`);
    await page.getByRole("textbox", { name: "Name" }).fill("On-call hook");
    await page.getByRole("textbox", { name: "Address" })
      .fill("https://hooks.example.com/oncall");
    await page.getByRole("button", { name: "Save and turn on" }).click();
    await expect(
      page.getByText("A channel with that name exists. Choose another name."),
    ).toBeVisible();
  });

  test("a channel's page sends a test, makes a new secret and removes it", async ({ page }) => {
    const { seen } = await alertsFixture(page, {
      channels: [alertChannel(1, { name: "Ops hook" })],
    });
    await page.goto(`${TAB}?tab=channels`);
    await page.getByRole("link", { name: "Ops hook" }).click();
    await expect(
      page.getByRole("heading", { name: "Ops hook", level: 1 }),
    ).toBeVisible();
    await expect(page.getByRole("tab", { name: "Settings", selected: true }))
      .toBeVisible();
    await page.getByRole("tab", { name: "Test" }).click();
    await page.getByRole("button", { name: "Send a test alert" }).click();
    await expect(page.getByText("Test passed.")).toBeVisible();
    expect(seen.tests).toEqual([alertChannel(1).id]);
    await page.mouse.move(700, 700);
    await still(page, "alert-channel-tested");
    await page.getByRole("tab", { name: "Settings" }).click();
    await page.getByRole("textbox", { name: "Name" }).fill("Ops hook 2");
    await expect(page.getByRole("tab", { name: "Settings · not saved" }))
      .toBeVisible();
    await page.getByRole("tab", { name: "Test" }).click();
    await expect(page.getByText("Test passed.")).toHaveCount(0);
    await expect(page.getByText("Save your changes first to test them."))
      .toBeVisible();
    await page.getByRole("tab", { name: "Settings · not saved" }).click();
    await page.getByRole("textbox", { name: "Name" }).fill("Ops hook");
    await page.getByRole("tab", { name: "Signing secret" }).click();
    await page.getByRole("button", { name: "Make a new secret" }).click();
    await page.getByRole("button", { name: "Make a new secret" }).last()
      .click();
    await expect(page.getByText("bkr_whsec_rotated_1")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Signing secret" }))
      .toHaveCount(1);
    const strip = (await page.getByRole("tablist").boundingBox())!;
    const shown = (await page.getByText("bkr_whsec_rotated_1").boundingBox())!;
    expect(shown.y).toBeGreaterThan(strip.y + strip.height);
    await page.getByRole("button", { name: "I have copied it" }).click();
    await expect(page.getByText("bkr_whsec_rotated_1")).toHaveCount(0);
    await page.getByRole("tab", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Remove this channel" }).click();
    await page.getByRole("button", { name: "Remove channel" }).click();
    await expect.poll(() => seen.channelRemoves.length).toBe(1);
    await expect(page).toHaveURL(
      /\/installation\/monitoring\/alerts\?tab=channels$/,
    );
    await expect(page.getByText("No channels yet.")).toBeVisible();
  });

  test("a failing channel says so on its row and its page", async ({ page, isMobile }) => {
    await alertsFixture(page, {
      channels: [alertChannel(1, {
        name: "Ops hook",
        state: "failing",
        lastAnswerOk: false,
        lastAnswerReason: "The receiver answered 500.",
      })],
      testResult: {
        ok: false,
        status: 500,
        reason: "The receiver answered 500.",
        answer: "upstream down",
        tookMs: 120,
      },
    });
    await page.goto(`${TAB}?tab=channels`);
    const opener = isMobile
      ? page.getByRole("link", { name: "Ops hook" })
      : page.getByRole("button", { name: "Fix", exact: true });
    await expect(opener).toBeVisible();
    await opener.click();
    await expect(page.getByText("Ops hook did not accept the last message."))
      .toBeVisible();
    await expect(page.getByRole("tab", { name: "Test", selected: true }))
      .toBeVisible();
    await page.getByRole("button", { name: "Send a test alert" }).click();
    await expect(page.getByText("Test failed.")).toBeVisible();
    await expect(page.getByText("upstream down")).toBeVisible();
    await expect(page.getByText("answered 500 in 120 ms")).toBeVisible();
    await expect(page.getByText("The receiver answered 500.")).toHaveCount(1);
    await still(page, "alert-channel-test-failed");
  });

  test("a failed test that answered with a web page shows the code and no markup", async ({ page }) => {
    await alertsFixture(page, {
      channels: [alertChannel(1, { name: "Ops hook" })],
      testResult: {
        ok: false,
        status: 502,
        reason: "The receiver answered 502.",
        answer: "<html><body><h1>Bad gateway</h1></body></html>",
        tookMs: 80,
      },
    });
    await page.goto(`${TAB}/channels/${alertChannel(1).id}`);
    await page.getByRole("tab", { name: "Test" }).click();
    await page.getByRole("button", { name: "Send a test alert" }).click();
    await expect(page.getByText("answered 502 in 80 ms")).toBeVisible();
    await expect(page.getByText("<html>", { exact: false })).toHaveCount(0);
  });

  test("on a phone the channel's buttons are as wide as its fields", async ({ page }) => {
    test.skip(page.viewportSize()!.width > 743, "the phone layout");
    await alertsFixture(page, {
      channels: [alertChannel(1, { name: "Ops hook" })],
    });
    await page.goto(`${TAB}/channels/${alertChannel(1).id}`);
    await page.getByRole("textbox", { name: "Name" }).fill("Ops hook 2");
    const field = (await page.getByRole("textbox", { name: "Name" })
      .boundingBox())!;
    const panel = (await page.getByRole("textbox", { name: "Name" })
      .locator('xpath=ancestor::*[@data-ui-component="panel"][1]')
      .boundingBox())!;
    for (const name of ["Save", "Cancel"]) {
      const button = (await page.getByRole("button", { name, exact: true })
        .boundingBox())!;
      expect(Math.abs(button.width - panel.width)).toBeLessThan(2);
    }
    await page.getByRole("tab", { name: /^Test/ }).click();
    await page.getByRole("button", { name: "Send a test alert" }).focus();
    const send = (await page.getByRole("button", { name: "Send a test alert" })
      .boundingBox())!;
    expect(Math.abs(send.width - field.width)).toBeLessThan(2);
  });

  test("an unknown channel says it was not found", async ({ page }) => {
    await alertsFixture(page, { channels: [alertChannel(1)] });
    await page.goto(`${TAB}/channels/00000000-0000-4000-8000-00000000dead`);
    await expect(page.getByText("This channel was not found")).toBeVisible();
  });
});

test("every tab shows the alert banner while one is happening", async ({ page }) => {
  await alertsFixture(page, {
    rules: [
      alertRule("service_down"),
      alertRule("worker_lost", { firing: 1 }),
      alertRule("queue_age"),
      alertRule("route_incident"),
      alertRule("export_loss"),
    ],
  });
  await page.route(
    (url) => url.pathname === "/v1/installation/telemetry-destinations",
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          kinds: [],
          measurements: [],
          providers: [],
          destinations: [],
          destinationLimit: 200,
          nextCursor: null,
          total: 0,
          stateCounts: {
            all: 0,
            working: 0,
            not_tested_yet: 0,
            failing: 0,
            dropping_data: 0,
            off: 0,
          },
        }),
      }),
  );
  await page.goto("/installation/monitoring");
  await expect(page.getByText("1 alert is happening now.")).toBeVisible();
  await expect(page.getByRole("tab", { name: "Alert history 1" }))
    .toBeVisible();
  await page.getByRole("button", { name: "See alert history" }).click();
  await expect(page).toHaveURL(
    /\/installation\/monitoring\/alerts\?tab=history$/,
  );
  await page.getByRole("tab", { name: "Destinations" }).click();
  await expect(page).toHaveURL(/\/installation\/monitoring$/);
});

test("on a phone the four tabs fit without being cut", async ({ page }) => {
  test.skip(page.viewportSize()!.width > 743, "the phone layout");
  await alertsFixture(page, {
    channels: [alertChannel(1, { name: "Ops hook", state: "failing" })],
    rules: [
      alertRule("service_down"),
      alertRule("worker_lost", { firing: 1 }),
      alertRule("queue_age"),
      alertRule("route_incident"),
      alertRule("export_loss"),
    ],
  });
  await page.goto(`${TAB}?tab=channels`);
  const fits = await page.getByRole("tablist").evaluate((list) =>
    list.scrollWidth <= list.clientWidth
  );
  expect(fits).toBe(true);
});

test("the channels table lines each row's cells up on one line", async ({ page }) => {
  test.skip(page.viewportSize()!.width <= 743, "the phone lists rows as cards");
  await alertsFixture(page, {
    channels: [alertChannel(1, { name: "Ops hook" })],
  });
  await page.goto(`${TAB}?tab=channels`);
  const row = page.getByRole("row").filter({ hasText: "Ops hook" });
  const centre = async (text: string | RegExp) => {
    const box = (await row.getByText(text).first().boundingBox())!;
    return box.y + box.height / 2;
  };
  const name = await centre("Ops hook");
  expect(Math.abs((await centre("Signed webhook")) - name)).toBeLessThan(3);
  expect(Math.abs((await centre(/Working|Not tested yet/)) - name))
    .toBeLessThan(3);
});

test("on a phone the alert's limit and its last times stack", async ({ page }) => {
  await alertsFixture(page, {
    rules: [
      alertRule("service_down"),
      alertRule("worker_lost"),
      alertRule("queue_age"),
      alertRule("route_incident"),
      alertRule("export_loss"),
    ],
  });
  await page.goto(`${TAB}/queue_age`);
  const limit = (await page.getByRole("heading", { name: "The limit" })
    .boundingBox())!;
  const last = (await page.getByRole("heading", { name: "Last five times" })
    .boundingBox())!;
  if (page.viewportSize()!.width <= 743) {
    expect(last.y).toBeGreaterThan(limit.y + limit.height);
  } else {
    expect(Math.abs(last.y - limit.y)).toBeLessThan(4);
  }
  await expect(page.getByText("Nothing is wrong right now.")).toBeVisible();
});
