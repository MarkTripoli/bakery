import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { turnedOffModelSentences } from "../../apps/web/src/pages/turned-off-model.ts";
import catalog from "../../packages/i18n/locales/en.json" with { type: "json" };

const messages: Readonly<Record<string, string>> = catalog;

const DEFAULT_MODELS_HREF = "/settings/organization/default-agents";

function shown(
  reasons: readonly string[],
  modelName: string | null,
  isAdmin: boolean,
): { text: string; links: readonly string[] } {
  const sentences = turnedOffModelSentences(reasons, modelName, isAdmin);
  return {
    text: sentences.map(({ key, agent }) =>
      messages[key]!.replace("{agent}", agent ?? "")
    ).join(" "),
    links: sentences.flatMap(({ href }) => href === undefined ? [] : [href]),
  };
}

const OFF = "Written content can't start: its model Writer is turned off.";

for (
  const reason of [
    "default_writer_agent_unusable",
    "default_reviewer_agent_unusable",
  ]
) {
  test(`an administrator is linked to Default models for ${reason}`, () => {
    assertEquals(shown([reason], "Writer", true), {
      text: `${OFF} Choose another in Default models`,
      links: [DEFAULT_MODELS_HREF],
    });
  });

  test(`a member is told to ask about Default models for ${reason}`, () => {
    assertEquals(shown([reason], "Writer", false), {
      text:
        `${OFF} Ask an administrator to choose another in Default models.`,
      links: [],
    });
  });

  test(`${reason} with no model name is not called turned off`, () => {
    assertEquals(turnedOffModelSentences([reason], null, true), []);
    assertEquals(turnedOffModelSentences([reason], null, false), []);
  });
}

test("an administrator is told to choose another repository model", () => {
  assertEquals(shown(["coding_agent_disabled"], "Writer", true), {
    text: `${OFF} Choose another coding model for this repository.`,
    links: [],
  });
});

test("a member is told to ask for another repository model", () => {
  assertEquals(shown(["coding_agent_disabled"], "Writer", false), {
    text:
      `${OFF} Ask an administrator to choose another coding model for this repository.`,
    links: [],
  });
});

test("a repository model with no name keeps its next step", () => {
  const off = "Written content can't start: its model is turned off.";
  assertEquals(
    shown(["coding_agent_disabled"], null, true).text,
    `${off} Choose another coding model for this repository.`,
  );
  assertEquals(
    shown(["coding_agent_disabled"], null, false).text,
    `${off} Ask an administrator to choose another coding model for this repository.`,
  );
});

test("both sources show the default-models step, then the repository's", () => {
  assertEquals(
    shown(
      ["coding_agent_disabled", "default_reviewer_agent_unusable"],
      "Writer",
      true,
    ),
    {
      text:
        `${OFF} Choose another in Default models Choose another coding model for this repository.`,
      links: [DEFAULT_MODELS_HREF],
    },
  );
});

test("a refusal with no turned-off model says nothing about one", () => {
  assertEquals(
    turnedOffModelSentences(["budget_below_reservation"], null, true),
    [],
  );
  assertEquals(
    turnedOffModelSentences(["required_check_missing"], "Writer", true),
    [],
  );
});

test("the composer does not ask anyone to turn a model on", () => {
  assertEquals(
    messages["tasks.composer.setup.coding_agent_disabled"],
    "The coding model chosen for this repository is turned off or no longer available. An organization administrator can choose another.",
  );
});
