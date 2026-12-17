import { useEffect, useId, useState } from "react";
import { fieldDescription, FormField } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ArtifactNotice } from "../ArtifactPublish.tsx";
import type { ApplicationResponse } from "../../api/client.ts";
import { focusAfterPaint } from "../../app/focus.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { APPLICATION_SLUG, deriveSlug } from "./project-state.ts";
import type { ProjectFailure } from "./useProjectMutations.ts";

export type ApplicationDraft = {
  readonly name: string;
  readonly slug: string;
  readonly description: string;
};

/**
 * Creates an application (name, short name, one line about it) or renames one
 * (its name only). The short name follows the name until the person edits it.
 */
export function ApplicationDialog(
  { application, failure, onClose, onSubmit, pending }: {
    /** The application being renamed; null creates a new one. */
    readonly application: ApplicationResponse | null;
    readonly failure: ProjectFailure | null;
    readonly onClose: () => void;
    readonly onSubmit: (draft: ApplicationDraft) => void;
    readonly pending: boolean;
  },
) {
  const { translate } = useI18n();
  const id = useId();
  const [name, setName] = useState(application?.name ?? "");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [description, setDescription] = useState("");
  const [tried, setTried] = useState(false);
  const [submittedSlug, setSubmittedSlug] = useState<string | null>(null);
  const creating = application === null;
  const shownSlug = slugEdited ? slug : deriveSlug(name);
  const nameError = name.trim() === "" ? "empty" : null;
  const slugError = !creating
    ? null
    : shownSlug === ""
    ? "empty"
    : !APPLICATION_SLUG.test(shownSlug)
    ? "invalid"
    : null;
  const slugTaken = failure === "slugTaken" && submittedSlug === shownSlug;
  const nameMessage = tried && nameError !== null
    ? translate("projects.list.application.nameEmpty" as never)
    : undefined;
  const slugHint = translate("projects.list.shortNameHelp" as never);
  const slugMessage = tried && slugError !== null
    ? translate(
      (slugError === "empty"
        ? "projects.list.shortNameEmpty"
        : "projects.list.shortNameInvalid") as never,
    )
    : slugTaken
    ? translate("projects.list.application.slugTaken" as never, {
      slug: shownSlug,
    })
    : undefined;
  const optional = translate("projects.list.optional" as never);
  useEffect(() => {
    if (failure === "slugTaken") {
      focusAfterPaint(() => globalThis.document.getElementById(`${id}-slug`));
    }
  }, [failure, id]);
  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent
        aria-busy={pending || undefined}
        aria-describedby={undefined}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
      >
        <DialogHeader>
          <DialogTitle>
            {translate(
              (creating
                ? "projects.list.application.createTitle"
                : "projects.list.application.renameTitle") as never,
            )}
          </DialogTitle>
        </DialogHeader>
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            setTried(true);
            if (nameError !== null || slugError !== null) return;
            setSubmittedSlug(shownSlug);
            onSubmit({ name: name.trim(), slug: shownSlug, description });
          }}
        >
          <div className="flex flex-col gap-4">
            {creating
              ? (
                <p className="text-sm text-muted-foreground">
                  {translate("projects.list.application.explain" as never)}
                </p>
              )
              : null}
            <FormField
              label={translate("projects.list.application.name" as never)}
              htmlFor={`${id}-name`}
              required
              error={nameMessage}
            >
              <Input
                id={`${id}-name`}
                name="name"
                type="text"
                autoComplete="off"
                value={name}
                aria-describedby={fieldDescription(
                  `${id}-name`,
                  nameMessage,
                  undefined,
                )}
                aria-invalid={tried && nameError !== null || undefined}
                aria-required="true"
                onChange={(event) =>
                  setName(event.currentTarget.value.slice(0, 200))}
              />
            </FormField>
            {creating
              ? (
                <>
                  <FormField
                    label={translate("projects.list.shortName" as never)}
                    htmlFor={`${id}-slug`}
                    required
                    hint={slugHint}
                    error={slugMessage}
                  >
                    <Input
                      id={`${id}-slug`}
                      name="slug"
                      type="text"
                      autoComplete="off"
                      value={shownSlug}
                      aria-describedby={fieldDescription(
                        `${id}-slug`,
                        slugMessage,
                        slugHint,
                      )}
                      aria-invalid={tried && slugError !== null || slugTaken ||
                        undefined}
                      aria-required="true"
                      onChange={(event) => {
                        setSlugEdited(true);
                        setSlug(event.currentTarget.value.slice(0, 100));
                      }}
                    />
                  </FormField>
                  <FormField
                    label={
                      <>
                        {translate(
                          "projects.list.application.description" as never,
                        )}
                        <span className="font-normal text-muted-foreground">
                          {optional}
                        </span>
                      </>
                    }
                    htmlFor={`${id}-description`}
                  >
                    <Input
                      id={`${id}-description`}
                      name="description"
                      type="text"
                      autoComplete="off"
                      value={description}
                      onChange={(event) =>
                        setDescription(
                          event.currentTarget.value.slice(0, 2000),
                        )}
                    />
                  </FormField>
                </>
              )
              : null}
            {failure !== null && failure !== "slugTaken"
              ? (
                <ArtifactNotice tone="error">
                  {translate(`projects.list.failure.${failure}` as never)}
                </ArtifactNotice>
              )
              : null}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onClick={onClose}
              >
                {translate("core.actions.cancel" as never)}
              </Button>
              <Button
                type="submit"
                disabled={pending}
                aria-busy={pending || undefined}
              >
                {translate(
                  (creating
                    ? "projects.list.application.create"
                    : "projects.list.application.rename") as never,
                )}
              </Button>
            </DialogFooter>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
