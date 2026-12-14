import { useState } from "react";
import * as UI from "@bakery/ui";
import { IN_NEW_TAB, OpensInNewTab } from "../task-tools/elsewhere.tsx";
import { capitalized, formatDate, formatNumber } from "@bakery/i18n";
import { DOCUMENT_VERDICT_METADATA } from "@bakery/contracts/artifact-kinds";
import type { StepGivenResponse } from "../../api/client.ts";
import { RouterLink } from "../../app/router-link.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { OfflineRead, useOffline } from "../../shell/offline-read.tsx";
import { fileSize } from "../library/skills-state.ts";
import { DocumentList } from "./DocumentList.tsx";
import { GivenFolderRow } from "./GivenFolderRow.tsx";
import type { StepGivenOffer } from "./use-step-given.ts";

const FACTS_SHOWN = 5;

export function GivenPanel(
  { offer, stepName, onClose }: {
    readonly offer: StepGivenOffer;
    readonly stepName: string;
    readonly onClose: () => void;
  },
) {
  const { translate: t } = useI18n();
  const offline = useOffline();
  const { data, isFetching, refetch } = offer.read;
  return (
    <UI.Sheet
      data-testid="step-given"
      dismissLabel={t("core.actions.close")}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open
      title={t("tasks.run.given.title", { step: stepName })}
      variant="side"
    >
      {data !== undefined
        ? <Given given={data} />
        : offline
        ? <OfflineRead />
        : isFetching
        ? <UI.Skeleton shape="surface" />
        : (
          <UI.Stack gap="compact">
            <UI.InlineNotice tone="warning" role="status">
              {t("tasks.run.given.failed")}
            </UI.InlineNotice>
            <UI.Inline>
              <UI.Button onClick={() => void refetch()}>
                {t("core.actions.retry")}
              </UI.Button>
            </UI.Inline>
          </UI.Stack>
        )}
    </UI.Sheet>
  );
}

type DocumentFact = NonNullable<
  StepGivenResponse["documents"][number]["facts"]
>[number];

const factLabel = (name: string) =>
  capitalized(name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase());

function useFactValue() {
  const { translate: t, locale, timeZone } = useI18n();
  return ({ name, type, value }: DocumentFact): string => {
    if (name === DOCUMENT_VERDICT_METADATA) {
      return t(
        value === "approve"
          ? "tasks.run.given.fact.approve"
          : "tasks.run.given.fact.changes",
      );
    }
    switch (type) {
      case "string":
        return value;
      case "integer":
      case "number":
        return formatNumber(Number(value), locale, {
          maximumFractionDigits: 20,
        });
      case "boolean":
        return t(
          value === "true"
            ? "tasks.run.given.fact.yes"
            : "tasks.run.given.fact.no",
        );
      case "timestamp":
        return formatDate(new Date(value), locale, {
          timeZone,
          dateStyle: "medium",
          timeStyle: "short",
        });
    }
  };
}

function Given({ given }: { readonly given: StepGivenResponse }) {
  const { translate: t, locale, timeZone } = useI18n();
  const factValue = useFactValue();
  const documents = given.documents.flatMap((document) =>
    document.name === null || document.version === null ? [] : [{
      versionId: document.artifactVersionId,
      name: document.name,
      revision: document.version,
      detail: [
        document.kind === null ? null : capitalized(document.kind),
        fileSize(document.sizeBytes, locale),
      ].filter((part) => part !== null).join(" · "),
      facts: document.facts?.map((fact) => ({
        key: fact.name,
        label: fact.name === DOCUMENT_VERDICT_METADATA
          ? t("tasks.run.given.fact.verdict")
          : factLabel(fact.name),
        value: factValue(fact),
      })),
    }]
  );
  const folderFiles = given.folders.reduce(
    (total, folder) => total + folder.files.length,
    0,
  );
  const fileCount = documents.length + folderFiles + given.documentsHidden +
    given.documentsGone + given.documentsUnchecked;
  const nothing = fileCount === 0 && given.facts.length === 0 &&
    given.factsOmitted === 0;
  return (
    <UI.Stack gap="standard">
      {given.startedAt === null ? null : (
        <UI.Text variant="caption">
          {t("tasks.run.given.asOf", {
            when: formatDate(new Date(given.startedAt), locale, {
              timeZone,
              dateStyle: "medium",
              timeStyle: "short",
            }),
          })}
        </UI.Text>
      )}
      {nothing
        ? <UI.Text variant="muted">{t("tasks.run.given.nothing")}</UI.Text>
        : (
          <UI.DescriptionList>
            {given.facts.length === 0 && given.factsOmitted === 0
              ? null
              : <Facts facts={given.facts} omitted={given.factsOmitted} />}
            {fileCount === 0 ? null : (
              <UI.DescriptionItem
                title={t("tasks.run.given.files", { count: fileCount })}
                description={
                  <DocumentList
                    documents={documents}
                    gone={given.documentsGone}
                    hidden={given.documentsHidden}
                    unchecked={given.documentsUnchecked}
                  >
                    {given.folders.map((folder) => (
                      <GivenFolderRow folder={folder} key={folder.id} />
                    ))}
                  </DocumentList>
                }
              />
            )}
          </UI.DescriptionList>
        )}
    </UI.Stack>
  );
}

function Facts(
  { facts, omitted }: {
    readonly facts: StepGivenResponse["facts"];
    readonly omitted: number;
  },
) {
  const { translate: t, locale, timeZone } = useI18n();
  const [all, setAll] = useState(false);
  const shown = all ? facts : facts.slice(0, FACTS_SHOWN);
  return (
    <UI.DescriptionItem
      title={t("tasks.run.given.facts", { count: facts.length })}
      description={
        <UI.Stack gap="compact">
          {shown.map((fact) => (
            <UI.Stack gap="none" key={fact.memoryId}>
              <UI.Text>{fact.wording}</UI.Text>
              <UI.Text variant="caption">
                {t("tasks.run.given.wordingOf", {
                  date: formatDate(new Date(fact.recordedAt), locale, {
                    timeZone,
                    dateStyle: "medium",
                  }),
                })}
                {fact.state === "stopped_since"
                  ? ` · ${t("tasks.run.given.stopped")}`
                  : null}
                {fact.state === "corrected_since"
                  ? ` · ${t("tasks.run.given.corrected")}`
                  : null}
              </UI.Text>
              {fact.state === "corrected_since"
                ? (
                  <RouterLink
                    search={{ tab: "memory", fact: fact.memoryId }}
                    to="/library"
                    variant="sentence"
                    {...IN_NEW_TAB}
                  >
                    {t("tasks.run.given.seeFact")}
                    <OpensInNewTab />
                  </RouterLink>
                )
                : null}
            </UI.Stack>
          ))}
          {facts.length > FACTS_SHOWN && !all
            ? (
              <UI.Inline>
                <UI.Button variant="quiet" onClick={() => setAll(true)}>
                  {t("tasks.run.handover.showAll", { count: facts.length })}
                </UI.Button>
              </UI.Inline>
            )
            : null}
          {omitted === 0
            ? null
            : (
              <UI.Text variant="muted" data-testid="given-omitted">
                {t("tasks.run.given.omitted", { count: omitted })}
              </UI.Text>
            )}
        </UI.Stack>
      }
    />
  );
}
