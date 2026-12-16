import { type ReactNode, useState } from "react";
import { Button } from "@/components/ui/button";
import { InlineLink } from "@/components/ui/inline-link";
import { IN_NEW_TAB, OpensInNewTab } from "../task-tools/elsewhere.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";

const DOCUMENTS_SHOWN = 5;

export type ListedDocument = Readonly<{
  versionId: string;
  name: string;
  revision: number;
  detail?: string;
  facts?: readonly Readonly<{ key: string; label: string; value: string }>[];
}>;

export function ShowAllButton(
  { count, onClick }: { readonly count: number; readonly onClick: () => void },
) {
  const { translate: t } = useI18n();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        className="pointer-coarse:h-11"
        size="sm"
        variant="ghost"
        onClick={onClick}
      >
        {t("tasks.run.handover.showAll", { count })}
      </Button>
    </div>
  );
}

function Note(
  { children, testId }: {
    readonly children: ReactNode;
    readonly testId: string;
  },
) {
  return (
    <p className="text-sm text-muted-foreground" data-testid={testId}>
      {children}
    </p>
  );
}

export function DocumentList(
  { documents, unchecked, gone, hidden, children }: {
    readonly documents: readonly ListedDocument[];
    readonly unchecked: number;
    readonly gone: number;
    readonly hidden: number;
    readonly children?: ReactNode;
  },
) {
  const { translate: t } = useI18n();
  const [all, setAll] = useState(false);
  const shown = all ? documents : documents.slice(0, DOCUMENTS_SHOWN);
  return (
    <div className="flex flex-col gap-2">
      {shown.map((document) => (
        <div className="flex min-w-0 flex-col" key={document.versionId}>
          <InlineLink
            className="text-sm font-normal"
            href={`/files/versions/${document.versionId}`}
            {...IN_NEW_TAB}
          >
            {t("tasks.run.handover.documentVersion", {
              name: document.name,
              version: document.revision,
            })}
            <OpensInNewTab />
          </InlineLink>
          {document.detail === undefined
            ? null
            : <p className="text-xs text-muted-foreground">{document.detail}
            </p>}
          {document.facts === undefined
            ? null
            : (
              <dl className="mt-1 flex flex-col gap-1 text-xs">
                {document.facts.map((fact) => (
                  <div
                    className="flex flex-col gap-0.5 sm:flex-row sm:gap-2"
                    key={fact.key}
                  >
                    <dt className="text-muted-foreground sm:w-32 sm:shrink-0">
                      {fact.label}
                    </dt>
                    <dd className="min-w-0 wrap-break-word text-foreground">
                      {fact.value}
                    </dd>
                  </div>
                ))}
              </dl>
            )}
        </div>
      ))}
      {documents.length > DOCUMENTS_SHOWN && !all
        ? (
          <ShowAllButton
            count={documents.length}
            onClick={() => setAll(true)}
          />
        )
        : null}
      {children}
      {unchecked === 0 ? null : (
        <Note testId="documents-unchecked">
          {t("tasks.run.handover.documentsUnchecked", { count: unchecked })}
        </Note>
      )}
      {gone === 0 ? null : (
        <Note testId="documents-gone">
          {t("tasks.run.handover.documentsGone", { count: gone })}
        </Note>
      )}
      {hidden === 0 ? null : (
        <Note testId="documents-hidden">
          {t("tasks.run.handover.documentsHidden", { count: hidden })}
        </Note>
      )}
    </div>
  );
}
