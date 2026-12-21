import { type ReactNode, useState } from "react";
import { LoaderCircleIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Notice } from "../task-conversation/Notice.tsx";
import { cn } from "@/lib/utils";
import { INLINE_LINK_CLASS, PanelLink } from "../task-tools/PanelLink.tsx";
import { capitalized, formatDate, formatNumber } from "@bakery/i18n";
import { DOCUMENT_VERDICT_METADATA } from "@bakery/contracts/artifact-kinds";
import type { StepGivenResponse } from "../../api/client.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { OfflineRead, useOffline } from "../../shell/offline-read.tsx";
import { fileSize } from "../library/skills-state.ts";
import { DocumentList, ShowAllButton } from "./DocumentList.tsx";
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
    <Sheet
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open
    >
      <SheetContent
        aria-describedby={undefined}
        className="w-full gap-0 sm:max-w-md"
        data-testid="step-given"
        showCloseButton={false}
        side="right"
      >
        <SheetHeader className="flex-row items-start justify-between gap-3 border-b border-border">
          <SheetTitle className="min-w-0 wrap-break-word">
            {t("tasks.run.given.title", { step: stepName })}
          </SheetTitle>
          <SheetClose asChild>
            <Button
              aria-label={t("core.actions.close")}
              className="-my-1 shrink-0 pointer-coarse:size-11"
              size="icon-sm"
              variant="ghost"
            >
              <XIcon aria-hidden="true" />
            </Button>
          </SheetClose>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {data !== undefined
            ? <Given given={data} />
            : offline
            ? <OfflineRead />
            : isFetching
            ? <Skeleton className="h-40 w-full" />
            : (
              <div className="flex flex-col gap-2">
                <Notice tone="warning" role="status">
                  {t("tasks.run.given.failed")}
                </Notice>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    aria-busy={isFetching}
                    className="pointer-coarse:h-11"
                    disabled={isFetching}
                    onClick={() => void refetch()}
                  >
                    {isFetching
                      ? (
                        <LoaderCircleIcon
                          aria-hidden="true"
                          className="animate-spin"
                        />
                      )
                      : null}
                    {t("core.actions.retry")}
                  </Button>
                </div>
              </div>
            )}
        </div>
      </SheetContent>
    </Sheet>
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

function Section(
  { title, children }: { readonly title: string; readonly children: ReactNode },
) {
  return (
    <div className="flex flex-col gap-2">
      <dt className="text-xs font-medium text-foreground/70">{title}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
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
    <div className="flex flex-col gap-4">
      {given.startedAt === null
        ? null
        : (
          <p className="text-xs text-foreground/70">
            {t("tasks.run.given.asOf", {
              when: formatDate(new Date(given.startedAt), locale, {
                timeZone,
                dateStyle: "medium",
                timeStyle: "short",
              }),
            })}
          </p>
        )}
      {nothing
        ? (
          <p className="text-sm text-foreground/70">
            {t("tasks.run.given.nothing")}
          </p>
        )
        : (
          <dl className="flex flex-col gap-4">
            {given.facts.length === 0 && given.factsOmitted === 0
              ? null
              : <Facts facts={given.facts} omitted={given.factsOmitted} />}
            {fileCount === 0 ? null : (
              <Section
                title={t("tasks.run.given.files", { count: fileCount })}
              >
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
              </Section>
            )}
          </dl>
        )}
    </div>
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
    <Section title={t("tasks.run.given.facts", { count: facts.length })}>
      <div className="flex flex-col gap-2">
        {shown.map((fact) => (
          <div className="flex min-w-0 flex-col" key={fact.memoryId}>
            <p className="text-sm text-foreground">{fact.wording}</p>
            <p className="text-xs text-foreground/70">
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
            </p>
            {fact.state === "corrected_since"
              ? (
                <PanelLink
                  item={{ kind: "library", id: fact.memoryId }}
                  className={cn(
                    INLINE_LINK_CLASS,
                    "self-start text-sm font-normal",
                  )}
                  href={`/library?tab=memory&fact=${
                    encodeURIComponent(fact.memoryId)
                  }`}
                  fallback="new-tab"
                >
                  {t("tasks.run.given.seeFact")}
                </PanelLink>
              )
              : null}
          </div>
        ))}
        {facts.length > FACTS_SHOWN && !all
          ? <ShowAllButton count={facts.length} onClick={() => setAll(true)} />
          : null}
        {omitted === 0 ? null : (
          <p
            className="text-sm text-foreground/70"
            data-testid="given-omitted"
          >
            {t("tasks.run.given.omitted", { count: omitted })}
          </p>
        )}
      </div>
    </Section>
  );
}
