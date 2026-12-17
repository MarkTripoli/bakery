import { type ReactNode, useId } from "react";
import { Button } from "@/components/ui/button";
import { CheckIcon } from "lucide-react";
import { CodeBlock } from "@/components/ui/code-block";
import { DataText, DetailItem, DetailList } from "@/components/page-layout";
import { InlineLink } from "@/components/ui/inline-link";
import {
  DeliveryActionButton,
  DeliveryNotice,
} from "@/components/delivery-controls";
import { fieldDescription, FormField } from "@/components/form-field";
import { LoadFailedState } from "@/components/load-failed";
import { Input } from "@/components/ui/input";
import { formatDate } from "@bakery/i18n";
import type {
  ArtifactExtractionResponse,
  ArtifactResponse,
  ArtifactVersionResponse,
} from "../api/client.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { formatFileSize } from "./file-size.ts";
import { kindText } from "./files/files-state.ts";
import { isExtractableMediaType } from "./artifact-media.ts";
import { OfflineRead, useOffline } from "../shell/offline-read.tsx";

function displayValue(
  value: string | null | undefined,
  fallback: string,
): string {
  return value === null || value === undefined || value.length === 0
    ? fallback
    : value;
}

function isSafeArtifactHref(href: string | undefined): href is string {
  if (href === undefined || href.trim() === "") return false;
  if (href.startsWith("/") && !href.startsWith("//")) return true;
  try {
    const protocol = new URL(href).protocol;
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

function ArtifactDescriptor(
  { artifactId, version, digest, size, mediaType, provenance, labels, href }: {
    readonly artifactId: string;
    readonly version: string;
    readonly digest: string;
    readonly size: string;
    readonly mediaType: string;
    readonly provenance: ReactNode;
    readonly labels: Readonly<{
      artifactId: ReactNode;
      version: ReactNode;
      digest: ReactNode;
      size: ReactNode;
      mediaType: ReactNode;
      provenance: ReactNode;
      link: ReactNode;
    }>;
    readonly href?: string | undefined;
  },
) {
  return (
    <div
      data-slot="artifact-descriptor"
      data-state="immutable"
      data-variant="descriptor"
      className="flex min-w-0 flex-col gap-3"
    >
      <DetailList>
        <DetailItem title={labels.artifactId}>{artifactId}</DetailItem>
        <DetailItem title={labels.version}>{version}</DetailItem>
        <DetailItem title={labels.digest}>
          <DataText>{digest}</DataText>
        </DetailItem>
        <DetailItem title={labels.size}>{size}</DetailItem>
        <DetailItem title={labels.mediaType}>{mediaType}</DetailItem>
        <DetailItem title={labels.provenance}>{provenance}</DetailItem>
      </DetailList>
      {isSafeArtifactHref(href)
        ? <InlineLink className="text-sm" href={href}>{labels.link}</InlineLink>
        : null}
    </div>
  );
}

function Detail({
  label,
  value,
  variant,
}: {
  readonly label: string;
  readonly value: string;
  readonly variant?: "identifier" | "timestamp";
}) {
  /**
   * A labelled, scrollable source block. The accessible name comes from a
   * visible heading instead of an `aria-label` on the `<pre>`: `<pre>` maps to
   * role `generic`, which prohibits an accessible name (axe
   * `aria-prohibited-attr`). The block therefore takes `role="region"` — a role
   * that legitimately names — and points at that heading, so the keyboard stop
   * `state="overflowing"` creates for `.ui-code-block`'s always-`overflow:auto`
   * box (WCAG 2.1.1 scrollable region) is a named stop rather than an anonymous
   * one.
   */
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-sm text-foreground/70">{label}</dt>
      <dd className="m-0 min-w-0 text-sm break-words">
        <DataText
          className={variant === "timestamp"
            ? "text-muted-foreground"
            : undefined}
        >
          {value}
        </DataText>
      </dd>
    </div>
  );
}

function LabelledCode({
  code,
  label,
  language,
  testId,
}: {
  readonly code: string;
  readonly label: string;
  readonly language?: string;
  readonly testId: string;
}) {
  const labelId = useId();
  return (
    <div className="flex flex-col gap-2">
      <h3 id={labelId} className="m-0 text-sm font-medium text-foreground">
        {label}
      </h3>
      <CodeBlock
        aria-labelledby={labelId}
        code={code}
        data-testid={testId}
        language={language}
        role="region"
        state="overflowing"
      />
    </div>
  );
}

export type ArtifactRevisionDetailsProps = {
  readonly artifact: ArtifactResponse;
  readonly organizationName: string | null;
  readonly artifactCount?: number;
  readonly retrying: boolean;
  readonly selectedVersion: ArtifactVersionResponse | null;
  readonly versionItems: readonly ArtifactVersionResponse[];
  readonly onSelectVersion: (id: string) => void;
  readonly extraction: {
    readonly maxBytes: number;
    readonly startByte: string;
    readonly onStartByteChange: (value: string) => void;
    readonly onExtract: () => void;
    readonly validationError: string | null;
    readonly loading: boolean;
    readonly failed: boolean;
    readonly requested: boolean;
    readonly invalid: boolean;
    readonly result: ArtifactExtractionResponse | null;
  };
};

export function ArtifactRevisionDetailsView(
  {
    artifact,
    organizationName,
    // The header must use the same formatter as the facts line under the preview:
    // "317705 bytes" above "310.3 KB" is one file described two ways (#437). The
    // translator's keys are a closed union, so the formatter takes the cast the
    // Files panel already uses.
    artifactCount,
    retrying,
    selectedVersion,
    versionItems,
    onSelectVersion,
    extraction,
  }: ArtifactRevisionDetailsProps,
) {
  const { translate, locale, timeZone: dateTimeZone } = useI18n();
  const offline = useOffline();
  const t = (key: string, values?: Record<string, string | number>) =>
    (translate as (id: string, v?: Record<string, string | number>) => string)(
      key,
      values,
    );
  const metadata = selectedVersion === null
    ? null
    : JSON.stringify(selectedVersion.metadata, null, 2) ?? "null";
  const extractable = selectedVersion !== null &&
    isExtractableMediaType(selectedVersion.mediaType);
  const extractionResult = extraction.result;
  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <p className="m-0 text-sm">
          {translate("artifact.retrieval.description")}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {organizationName
            ? (
              <span className="text-xs text-foreground/70">
                {translate("artifact.retrieval.organization", {
                  organization: organizationName,
                })}
              </span>
            )
            : null}
          {artifact.taskTitle
            ? (
              <span className="text-xs text-foreground/70">
                {translate("artifact.retrieval.task", {
                  task: artifact.taskTitle,
                })}
              </span>
            )
            : null}
          {artifactCount !== undefined
            ? (
              <span className="text-xs text-foreground/70">
                {translate("artifact.retrieval.taskArtifactCount", {
                  count: artifactCount,
                })}
              </span>
            )
            : null}
        </div>
        {retrying
          ? (
            <DeliveryNotice
              data-testid="artifact-retrieval-reconnecting"
              role="status"
              tone="neutral"
            >
              {translate("shell.states.reconnectingDescription")}
            </DeliveryNotice>
          )
          : null}
      </div>

      <dl
        data-testid="artifact-retrieval-metadata"
        className="grid gap-3 sm:grid-cols-2"
      >
        <Detail
          label={translate("artifact.retrieval.artifactTypeLabel")}
          value={kindText(artifact.artifactType, translate)}
        />
        <Detail
          label={translate("artifact.retrieval.artifactIdLabel")}
          value={artifact.id}
        />
        <Detail
          label={translate("artifact.retrieval.currentVersionLabel")}
          value={displayValue(
            artifact.currentVersionId,
            translate("artifact.retrieval.noCurrentVersion"),
          )}
        />
        <Detail
          label={translate("artifact.retrieval.updatedLabel")}
          value={formatDate(new Date(artifact.updatedAt), locale, {
            dateStyle: "medium",
            timeStyle: "short",
            timeZone: dateTimeZone,
          })}
          variant="timestamp"
        />
      </dl>

      {artifact.currentVersionId === null
        ? (
          <DeliveryNotice
            data-testid="artifact-retrieval-empty"
            role="status"
            tone="neutral"
          >
            {translate("artifact.retrieval.emptyNotice")}
          </DeliveryNotice>
        )
        : selectedVersion === null
        ? (
          <LoadFailedState
            data-testid="artifact-retrieval-missing-version"
            description={translate(
              "artifact.retrieval.missingVersionDescription",
            )}
            title={translate("artifact.retrieval.missingVersionTitle")}
            variant="region"
          />
        )
        : (
          <>
            <div className="flex flex-col gap-4">
              <h2 className="m-0 text-base font-semibold text-foreground">
                {translate("artifact.retrieval.versionsTitle")}
              </h2>
              <ul
                data-testid="artifact-retrieval-versions"
                className="m-0 flex list-none flex-col gap-1 p-0"
              >
                {versionItems.map((version) => (
                  <li key={version.id}>
                    <Button
                      aria-pressed={version.id === selectedVersion.id}
                      variant="ghost"
                      className="flex h-auto w-full items-center justify-start gap-3 rounded-md border border-border px-3 py-2 text-left font-normal whitespace-normal hover:bg-muted aria-pressed:border-primary"
                      data-testid={`artifact-version-${version.revision}`}
                      onClick={() => onSelectVersion(version.id)}
                      type="button"
                    >
                      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="text-sm font-medium">
                          {translate("artifact.retrieval.versionLabel", {
                            revision: version.revision,
                          })}
                        </span>
                        <span className="truncate text-xs text-foreground/70">
                          {t("artifact.retrieval.versionSummary", {
                            mediaType: version.mediaType,
                            size: formatFileSize(version.sizeBytes, locale, t),
                          })}
                        </span>
                      </span>
                      {version.id === selectedVersion.id
                        ? (
                          <CheckIcon
                            aria-hidden="true"
                            className="size-5 shrink-0 text-primary"
                          />
                        )
                        : null}
                    </Button>
                  </li>
                ))}
              </ul>
            </div>

            <div
              data-testid="artifact-retrieval-provenance"
              className="flex flex-col gap-4"
            >
              <h2 className="m-0 text-base font-semibold text-foreground">
                {translate("artifact.retrieval.provenanceTitle")}
              </h2>
              <ArtifactDescriptor
                artifactId={artifact.id}
                digest={selectedVersion.sha256}
                labels={{
                  artifactId: translate(
                    "artifact.retrieval.artifactIdLabel",
                  ),
                  version: translate("artifact.retrieval.revisionLabel"),
                  digest: translate("artifact.retrieval.digestLabel"),
                  size: translate("artifact.retrieval.sizeLabel"),
                  mediaType: translate(
                    "artifact.retrieval.mediaTypeLabel",
                  ),
                  provenance: translate(
                    "artifact.retrieval.runStepLabel",
                  ),
                  link: translate("tasks.artifact.open"),
                }}
                mediaType={selectedVersion.mediaType}
                provenance={displayValue(
                  selectedVersion.runStepId,
                  translate("artifact.retrieval.notAvailable"),
                )}
                size={formatFileSize(selectedVersion.sizeBytes, locale, t)}
                version={String(selectedVersion.revision)}
              />
              <dl className="grid gap-3 sm:grid-cols-2">
                <Detail
                  label={translate("artifact.retrieval.authorLabel")}
                  value={selectedVersion.authorName ??
                    t("artifact.author.unknown")}
                />
                <Detail
                  label={translate("artifact.retrieval.subjectHeadLabel")}
                  value={displayValue(
                    selectedVersion.subjectHeadSha,
                    translate("artifact.retrieval.notAvailable"),
                  )}
                />
                <Detail
                  label={translate("artifact.retrieval.subjectBaseLabel")}
                  value={displayValue(
                    selectedVersion.subjectBaseSha,
                    translate("artifact.retrieval.notAvailable"),
                  )}
                />
                <Detail
                  label={translate("artifact.retrieval.createdLabel")}
                  value={formatDate(
                    new Date(selectedVersion.createdAt),
                    locale,
                    {
                      dateStyle: "medium",
                      timeStyle: "short",
                      timeZone: dateTimeZone,
                    },
                  )}
                  variant="timestamp"
                />
              </dl>
              {metadata !== null
                ? (
                  <LabelledCode
                    code={metadata}
                    label={translate("artifact.retrieval.metadataLabel")}
                    language="json"
                    testId="artifact-retrieval-version-metadata"
                  />
                )
                : null}
            </div>

            <div className="flex flex-col gap-4">
              <h2 className="m-0 text-base font-semibold text-foreground">
                {translate("artifact.retrieval.downloadTitle")}
              </h2>
              <p className="m-0 text-sm">
                {translate("artifact.retrieval.downloadDescription")}
              </p>
            </div>

            <div
              data-testid="artifact-retrieval-extraction"
              className="flex flex-col gap-4"
            >
              <h2 className="m-0 text-base font-semibold text-foreground">
                {translate("artifact.retrieval.extractionTitle")}
              </h2>
              {extractable
                ? (
                  <>
                    <FormField
                      error={extraction.validationError ?? undefined}
                      hint={translate(
                        "artifact.retrieval.extractionHint",
                        {
                          maxBytes: extraction.maxBytes,
                        },
                      )}
                      htmlFor="artifact-extraction-start-byte"
                      label={translate(
                        "artifact.retrieval.startByteLabel",
                      )}
                    >
                      <Input
                        aria-describedby={fieldDescription(
                          "artifact-extraction-start-byte",
                          extraction.validationError,
                          translate("artifact.retrieval.extractionHint", {
                            maxBytes: extraction.maxBytes,
                          }),
                        )}
                        aria-invalid={extraction.validationError
                          ? true
                          : undefined}
                        autoComplete="off"
                        id="artifact-extraction-start-byte"
                        inputMode="numeric"
                        name="startByte"
                        onChange={(event) =>
                          extraction.onStartByteChange(event.target.value)}
                        type="text"
                        value={extraction.startByte}
                      />
                    </FormField>
                    <DeliveryActionButton
                      className="self-start"
                      data-testid="artifact-retrieval-extract"
                      loading={extraction.loading}
                      onClick={extraction.onExtract}
                      size="default"
                    >
                      {translate("artifact.retrieval.extract")}
                    </DeliveryActionButton>
                    {extraction.failed
                      ? (
                        <DeliveryNotice role="alert" tone="error">
                          {translate(
                            "artifact.retrieval.extractionFailed",
                          )}
                        </DeliveryNotice>
                      )
                      : offline && extraction.requested &&
                          extraction.result === null && !extraction.invalid
                      ? <OfflineRead />
                      : extraction.requested && extraction.loading
                      ? (
                        <DeliveryNotice role="status" tone="neutral">
                          {translate(
                            "artifact.retrieval.extractionLoading",
                          )}
                        </DeliveryNotice>
                      )
                      : extraction.requested &&
                          extraction.invalid
                      ? (
                        <DeliveryNotice role="alert" tone="error">
                          {translate(
                            "artifact.retrieval.extractionFailed",
                          )}
                        </DeliveryNotice>
                      )
                      : extractionResult !== null
                      ? (
                        <div
                          data-testid="artifact-retrieval-extraction-result"
                          className="flex flex-col gap-2"
                        >
                          <DeliveryNotice role="status" tone="neutral">
                            {extractionResult.hasMore
                              ? translate(
                                "artifact.retrieval.extractionTruncated",
                                {
                                  start: extractionResult.startByte,
                                  end: extractionResult.endByteExclusive,
                                },
                              )
                              : translate(
                                "artifact.retrieval.extractionComplete",
                                {
                                  start: extractionResult.startByte,
                                  end: extractionResult.endByteExclusive,
                                },
                              )}
                          </DeliveryNotice>
                          {extractionResult.text.length === 0
                            ? (
                              <DeliveryNotice role="status" tone="neutral">
                                {translate(
                                  "artifact.retrieval.extractionEmpty",
                                )}
                              </DeliveryNotice>
                            )
                            : (
                              <LabelledCode
                                code={extractionResult.text}
                                label={translate(
                                  "artifact.retrieval.extractionTextLabel",
                                )}
                                language={extractionResult.mediaType}
                                testId="artifact-retrieval-extraction-text"
                              />
                            )}
                        </div>
                      )
                      : null}
                  </>
                )
                : (
                  <DeliveryNotice
                    data-testid="artifact-retrieval-unsafe-media"
                    role="status"
                    tone="neutral"
                  >
                    {translate(
                      "artifact.retrieval.unsupportedMediaDescription",
                    )}
                  </DeliveryNotice>
                )}
            </div>
          </>
        )}
    </div>
  );
}
