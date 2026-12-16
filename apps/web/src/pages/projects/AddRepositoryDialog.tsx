import { useEffect, useId, useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { ArrowRightIcon, SearchIcon, XIcon } from "lucide-react";
import { fieldDescription, FormField } from "@/components/form-field";
import { NothingHereState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import {
  DescriptionItem,
  DescriptionList,
} from "@/components/ui/description-list";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ArtifactNotice } from "../ArtifactPublish.tsx";
import type { ApplicationResponse } from "../../api/client.ts";
import { focusAfterPaint } from "../../app/focus.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { LoadingArea } from "../../shell/offline-read.tsx";
import {
  addRepositoryErrors,
  APPLICATION_SLUG,
  type Candidate,
  deriveSlug,
  matching,
} from "./project-state.ts";
import type { ProjectFailure } from "./useProjectMutations.ts";

const NEW_APPLICATION = "__new__";

export type AddRepositoryDraft = {
  readonly candidate: Candidate;
  readonly slug: string;
  readonly branch: string;
  /** An existing application's id, or a new application to create first. */
  readonly application:
    | { readonly id: string }
    | {
      readonly create: {
        readonly name: string;
        readonly slug: string;
      };
    };
};

/**
 * Add a repository in two steps: pick one the GitHub connection offers (ones
 * already added are shown and cannot be picked), then say which application it
 * belongs to, its default branch and its short name. Nothing is typed that can
 * be picked.
 */
export function AddRepositoryDialog(
  {
    applications,
    candidates,
    failure,
    githubMissing,
    loadFailed,
    loading,
    onClose,
    onSubmit,
    pending,
  }: {
    readonly applications: readonly ApplicationResponse[];
    readonly candidates: readonly Candidate[];
    readonly failure: ProjectFailure | "already" | null;
    readonly githubMissing: boolean;
    readonly loadFailed: boolean;
    readonly loading: boolean;
    readonly onClose: () => void;
    readonly onSubmit: (draft: AddRepositoryDraft) => void;
    readonly pending: boolean;
  },
) {
  const { translate } = useI18n();
  const navigate = useNavigate();
  const id = useId();
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<Candidate | null>(null);
  // Nothing to choose from: a new application; one application: that one.
  const [applicationId, setApplicationId] = useState(() => {
    const open = applications.filter((application) =>
      application.archivedAt === null
    );
    return open.length === 0
      ? NEW_APPLICATION
      : open.length === 1
      ? open[0]!.id
      : "";
  });
  const [newName, setNewName] = useState("");
  const [newSlug, setNewSlug] = useState("");
  const [newSlugEdited, setNewSlugEdited] = useState(false);
  const [branch, setBranch] = useState("main");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [tried, setTried] = useState(false);
  const [submittedNewSlug, setSubmittedNewSlug] = useState<string | null>(null);
  const active = applications.filter((application) =>
    application.archivedAt === null
  );
  const shown = useMemo(() => matching(candidates, query), [candidates, query]);
  const creatingApplication = applicationId === NEW_APPLICATION;
  const shownSlug = slugEdited ? slug : deriveSlug(picked?.name ?? "", 200);
  const shownNewSlug = newSlugEdited ? newSlug : deriveSlug(newName);
  const errors = addRepositoryErrors({
    slug: shownSlug,
    branch,
    applicationId: creatingApplication
      ? (newName.trim() !== "" && APPLICATION_SLUG.test(shownNewSlug)
        ? NEW_APPLICATION
        : "")
      : applicationId,
  });
  const newSlugTaken = failure === "slugTaken" &&
    submittedNewSlug === shownNewSlug;
  useEffect(() => {
    if (failure === "slugTaken") {
      focusAfterPaint(() =>
        globalThis.document.getElementById(`${id}-app-slug`)
      );
    }
  }, [failure, id]);
  const failureKey = failure === null || failure === "slugTaken"
    ? null
    : failure === "already"
    ? "projects.list.add.already"
    : failure === "conflict"
    ? "projects.list.add.conflict"
    : `projects.list.failure.${failure}`;

  const appNameError = tried && newName.trim() === ""
    ? translate("projects.list.application.nameEmpty" as never)
    : undefined;
  const shortNameHint = translate("projects.list.shortNameHelp" as never);
  const appSlugError = tried && shownNewSlug !== "" &&
      !APPLICATION_SLUG.test(shownNewSlug)
    ? translate("projects.list.shortNameInvalid" as never)
    : newSlugTaken
    ? translate("projects.list.application.slugTaken" as never, {
      slug: shownNewSlug,
    })
    : undefined;
  const branchHint = translate("projects.list.add.branchHelp" as never);
  const branchError = tried && errors.branch !== undefined
    ? translate(
      (errors.branch === "empty"
        ? "projects.list.add.branchEmpty"
        : errors.branch === "tooLong"
        ? "projects.repository.settings.branchesTooLong"
        : "projects.list.add.branchInvalid") as never,
    )
    : undefined;
  const slugError = tried && errors.slug !== undefined
    ? translate(
      (errors.slug === "empty"
        ? "projects.list.shortNameEmpty"
        : "projects.list.shortNameInvalid") as never,
    )
    : undefined;
  const openIntegrations = () =>
    void navigate({ to: "/settings/organization/integrations" });

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent
        aria-busy={pending || undefined}
        aria-describedby={undefined}
        className="flex max-h-[calc(100dvh-2rem)] flex-col sm:max-w-lg"
      >
        <DialogHeader>
          <DialogTitle>
            {translate("projects.list.add.title" as never)}
          </DialogTitle>
        </DialogHeader>
        <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1">
          {githubMissing
            ? (
              <NothingHereState
                size="panel"
                title={translate("projects.list.empty.noGithub.title" as never)}
                description={translate(
                  "projects.list.empty.noGithub.description" as never,
                )}
                action={{
                  label: translate("projects.list.openIntegrations" as never),
                  onClick: openIntegrations,
                }}
              />
            )
            : picked === null
            ? (
              <div className="flex flex-col gap-4">
                <p className="text-sm text-muted-foreground">
                  {translate("projects.list.add.pickIntro" as never)}
                </p>
                {candidates.length > 0
                  ? (
                    <div className="relative">
                      <SearchIcon
                        aria-hidden="true"
                        className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                      />
                      <Input
                        type="search"
                        className="pr-9 pl-8"
                        aria-label={translate(
                          "projects.list.add.search" as never,
                        )}
                        placeholder={translate(
                          "projects.list.add.search" as never,
                        )}
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                      />
                      {query === "" ? null : (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          className="absolute top-1/2 right-1.5 -translate-y-1/2"
                          aria-label={translate(
                            "core.actions.clearSearch" as never,
                          )}
                          onClick={() => setQuery("")}
                        >
                          <XIcon aria-hidden="true" />
                        </Button>
                      )}
                    </div>
                  )
                  : null}
                {loading
                  ? (
                    <LoadingArea>
                      <p
                        className="text-sm text-muted-foreground"
                        role="status"
                      >
                        {translate("projects.list.add.loading" as never)}
                      </p>
                    </LoadingArea>
                  )
                  : loadFailed
                  ? (
                    <ArtifactNotice tone="error">
                      {translate("projects.list.add.loadFailed" as never)}
                    </ArtifactNotice>
                  )
                  : candidates.length === 0
                  ? (
                    <div className="flex flex-col items-start gap-2">
                      <p className="text-sm">
                        {translate("projects.list.add.noneOffered" as never)}
                      </p>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={openIntegrations}
                      >
                        {translate("projects.list.openIntegrations" as never)}
                      </Button>
                    </div>
                  )
                  : candidates.every((item) => item.alreadyAdded)
                  ? (
                    <div className="flex flex-col items-start gap-2">
                      <p className="text-sm">
                        {translate("projects.list.add.allAdded" as never)}
                      </p>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={openIntegrations}
                      >
                        {translate("projects.list.openIntegrations" as never)}
                      </Button>
                    </div>
                  )
                  : shown.length === 0
                  ? (
                    <p className="text-sm text-muted-foreground">
                      {translate("projects.list.add.noMatch" as never)}
                    </p>
                  )
                  : (
                    <DescriptionList>
                      {shown.map((item) => (
                        <DescriptionItem
                          key={item.resource.id}
                          title={`${item.owner}/${item.name}`}
                          description={item.alreadyAdded
                            ? translate(
                              "projects.list.add.alreadyAdded" as never,
                            )
                            : undefined}
                          onSelect={item.alreadyAdded ? undefined : () => {
                            setPicked(item);
                            setTried(false);
                          }}
                          action={item.alreadyAdded
                            ? undefined
                            : (
                              <ArrowRightIcon
                                aria-hidden="true"
                                className="size-5 text-muted-foreground"
                              />
                            )}
                        />
                      ))}
                    </DescriptionList>
                  )}
                <div className="flex flex-wrap items-center gap-2">
                  <Button type="button" variant="outline" onClick={onClose}>
                    {translate("core.actions.cancel" as never)}
                  </Button>
                </div>
              </div>
            )
            : (
              <form
                noValidate
                onSubmit={(event) => {
                  event.preventDefault();
                  setTried(true);
                  if (errors.branch === "tooLong") {
                    globalThis.document.getElementById(`${id}-branch`)?.focus();
                  }
                  if (Object.keys(errors).length > 0) return;
                  setSubmittedNewSlug(
                    creatingApplication ? shownNewSlug : null,
                  );
                  onSubmit({
                    candidate: picked,
                    slug: shownSlug,
                    branch: branch.trim(),
                    application: creatingApplication
                      ? { create: { name: newName.trim(), slug: shownNewSlug } }
                      : { id: applicationId },
                  });
                }}
              >
                <div className="flex flex-col gap-4">
                  <p className="text-sm">
                    {translate("projects.list.add.chosen" as never, {
                      repository: `${picked.owner}/${picked.name}`,
                    })}
                  </p>
                  <Combobox
                    label={translate("projects.list.add.application" as never)}
                    value={applicationId}
                    required
                    onChange={(event) => setApplicationId(event.target.value)}
                    options={[
                      {
                        value: "",
                        label: translate(
                          "projects.list.add.chooseApplication" as never,
                        ),
                        disabled: true,
                      },
                      ...active.map((application) => ({
                        value: application.id,
                        label: application.name,
                      })),
                      {
                        value: NEW_APPLICATION,
                        label: translate(
                          "projects.list.add.newApplication" as never,
                        ),
                      },
                    ]}
                  />
                  {tried && errors.application !== undefined &&
                      !creatingApplication
                    ? (
                      <ArtifactNotice tone="error">
                        {translate(
                          "projects.list.add.applicationEmpty" as never,
                        )}
                      </ArtifactNotice>
                    )
                    : null}
                  {creatingApplication
                    ? (
                      <>
                        <FormField
                          label={translate(
                            "projects.list.add.applicationName" as never,
                          )}
                          htmlFor={`${id}-app-name`}
                          required
                          error={appNameError}
                        >
                          <Input
                            className="min-h-(--target-min)"
                            id={`${id}-app-name`}
                            name="applicationName"
                            type="text"
                            autoComplete="off"
                            aria-describedby={fieldDescription(
                              `${id}-app-name`,
                              appNameError,
                              undefined,
                            )}
                            aria-required="true"
                            value={newName}
                            onChange={(event) =>
                              setNewName(
                                event.currentTarget.value.slice(0, 200),
                              )}
                          />
                        </FormField>
                        <FormField
                          label={translate(
                            "projects.list.add.applicationShortName" as never,
                          )}
                          htmlFor={`${id}-app-slug`}
                          required
                          hint={shortNameHint}
                          error={appSlugError}
                        >
                          <Input
                            className="min-h-(--target-min)"
                            id={`${id}-app-slug`}
                            name="applicationSlug"
                            type="text"
                            autoComplete="off"
                            value={shownNewSlug}
                            aria-describedby={fieldDescription(
                              `${id}-app-slug`,
                              appSlugError,
                              shortNameHint,
                            )}
                            aria-invalid={newSlugTaken || undefined}
                            aria-required="true"
                            onChange={(event) => {
                              setNewSlugEdited(true);
                              setNewSlug(
                                event.currentTarget.value.slice(0, 100),
                              );
                            }}
                          />
                        </FormField>
                      </>
                    )
                    : null}
                  <FormField
                    label={translate("projects.list.add.branch" as never)}
                    htmlFor={`${id}-branch`}
                    required
                    hint={branchHint}
                    error={branchError}
                  >
                    <Input
                      className="min-h-(--target-min)"
                      id={`${id}-branch`}
                      name="defaultBranch"
                      type="text"
                      autoComplete="off"
                      value={branch}
                      aria-describedby={fieldDescription(
                        `${id}-branch`,
                        branchError,
                        branchHint,
                      )}
                      aria-invalid={tried && errors.branch !== undefined ||
                        undefined}
                      aria-required="true"
                      onChange={(event) => setBranch(event.currentTarget.value)}
                    />
                  </FormField>
                  <FormField
                    label={translate(
                      "projects.list.add.repositoryShortName" as never,
                    )}
                    htmlFor={`${id}-slug`}
                    required
                    hint={shortNameHint}
                    error={slugError}
                  >
                    <Input
                      className="min-h-(--target-min)"
                      id={`${id}-slug`}
                      name="slug"
                      type="text"
                      autoComplete="off"
                      value={shownSlug}
                      aria-describedby={fieldDescription(
                        `${id}-slug`,
                        slugError,
                        shortNameHint,
                      )}
                      aria-invalid={tried && errors.slug !== undefined ||
                        undefined}
                      aria-required="true"
                      onChange={(event) => {
                        setSlugEdited(true);
                        setSlug(event.currentTarget.value.slice(0, 200));
                      }}
                    />
                  </FormField>
                  {failureKey !== null
                    ? (
                      <ArtifactNotice tone="error">
                        {translate(failureKey as never)}
                      </ArtifactNotice>
                    )
                    : null}
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      disabled={pending}
                      onClick={() => setPicked(null)}
                    >
                      {translate("projects.list.add.back" as never)}
                    </Button>
                    <Button
                      type="submit"
                      disabled={pending}
                      aria-busy={pending || undefined}
                    >
                      {translate("projects.list.add.submit" as never)}
                    </Button>
                  </div>
                </div>
              </form>
            )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
