import { test } from "node:test";
import { assertEquals, assertStringIncludes } from "../helpers/assert.ts";
import { createTranslator } from "@bakery/i18n";
import {
  durationText,
  moneyText,
  spendShare,
} from "../../apps/web/src/pages/media-format.ts";
import { readFile } from "node:fs/promises";

const t = createTranslator({ locale: "en" });

test("durationText writes minutes and zero-padded seconds", () => {
  assertEquals(durationText(6_000), "0:06");
  assertEquals(durationText(30_000), "0:30");
  assertEquals(durationText(125_400), "2:05");
});

test("moneyText rounds to the cent and words a sub-cent amount", () => {
  assertEquals(moneyText(t, "3.100000"), "$3.10");
  assertEquals(moneyText(t, "1234.5"), "$1,234.50");
  assertStringIncludes(moneyText(t, "0.004"), "Less than");
});

test("spendShare is the spent fraction of the cap and zero without a cap", () => {
  assertEquals(spendShare({ spentUsd: "5.000000", capUsd: "20.000000" }), 0.25);
  assertEquals(spendShare({ spentUsd: "5.000000", capUsd: "0" }), 0);
});

test("no component module defines the formatters and every user imports the shared one", async () => {
  const root = new URL("../../apps/web/src/pages/", import.meta.url);
  const read = (path: string) => readFile(new URL(path, root), "utf8");
  const panel = await read("task-media/RunMediaPanel.tsx");
  const spend = await read("task-media/VideoSpend.tsx");
  assertEquals(/export function (durationText|spendShare)/.test(panel), false);
  assertEquals(/usage-money/.test(panel + spend), false);
  for (
    const [path, from] of [
      ["files/FileDetails.tsx", "../media-format.ts"],
      ["FilesPage.tsx", "./media-format.ts"],
      ["task-media/MediaCutPlayer.tsx", "../media-format.ts"],
      ["task-media/VideoSpend.tsx", "../media-format.ts"],
      ["task-media/RunMediaPanel.tsx", "../media-format.ts"],
    ] as const
  ) {
    assertStringIncludes(await read(path), `"${from}"`);
  }
});
