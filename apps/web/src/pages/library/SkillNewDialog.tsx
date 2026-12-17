import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { fieldDescription, FormField } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { ArtifactNotice } from "../ArtifactPublish.tsx";
import { useBakeryApi } from "../../api/context.tsx";
import {
  effectiveAccessQueryOptions,
  skillDraftQueryOptions,
} from "../../api/query.ts";
import { failureStatus } from "../../app/async-state.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { clip } from "./copy-workflow.ts";
import { draftFailure, SKILL_NAME_LIMIT, slugOf } from "./skill-draft-state.ts";
import { useOrganizationInSentence } from "./useOrganizationName.ts";

type Choice = "organization" | "personal";
export function SkillNewDialog({ onClose }: { readonly onClose: () => void }) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { translate } = useI18n();
  const organizationId = scope.organizationId as string;
  const access = useQuery(effectiveAccessQueryOptions(api, scope));
  const admin = access.data?.role === "admin";
  const organizationName = useOrganizationInSentence();
  const [who, setWho] = useState<Choice | null>(null);
  const chosen: Choice = who ?? (admin ? "organization" : "personal");
  const [name, setName] = useState("");
  const [tried, setTried] = useState(false);
  const [failure, setFailure] = useState<
    ReturnType<typeof draftFailure> | null
  >(null);
  const key = useRef<string | null>(null);

  const create = useMutation({
    mutationKey: ["skills.create"],
    mutationFn: async (input: { name: string; scope: Choice }) => {
      key.current ??= crypto.randomUUID();
      const made = await api.createSkill({
        organizationId,
        input: {
          slug: slugOf(input.name),
          name: input.name,
          scope: input.scope,
        },
        idempotencyKey: key.current,
      });
      if (!made.ok) throw made.error;
      const draft = await api.openSkillDraft({
        organizationId,
        id: made.data.id,
      });
      if (draft.ok) {
        queryClient.setQueryData(
          skillDraftQueryOptions(
            api,
            scope,
            made.data.id,
          ).queryKey,
          draft.data,
        );
      }
      return made.data;
    },
  });
  const pending = create.isPending;
  const empty = name.trim() === "";
  const submit = async () => {
    setTried(true);
    if (empty) return;
    setFailure(null);
    try {
      const made = await create.mutateAsync({
        name: name.trim(),
        scope: chosen,
      });
      key.current = null;
      void queryClient.invalidateQueries({ queryKey: ["protected"] });
      void navigate({
        to: "/library/skills/$skillId/edit",
        params: { skillId: made.id },
      });
    } catch (error) {
      const status = failureStatus(error);
      if (status !== null && status < 500) key.current = null;
      setFailure(draftFailure(error));
    }
  };
  const nameError = tried && empty
    ? translate("library.skill.nameEmpty")
    : failure === "nameTaken"
    ? translate("library.skills.new.nameTaken")
    : failure === "rejected"
    ? translate("library.skill.nameRejected")
    : undefined;
  const failureLine = failure === null || failure === "nameTaken" ||
      failure === "rejected"
    ? null
    : (
      <ArtifactNotice tone="error">
        {translate(`library.skills.editor.failure.${failure}` as never)}
      </ArtifactNotice>
    );

  return (
    <Dialog
      open
      onOpenChange={(next) => !next && !pending && onClose()}
    >
      <DialogContent
        aria-busy={pending || undefined}
        aria-describedby={undefined}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
      >
        <DialogHeader>
          <DialogTitle>{translate("library.skills.new.title")}</DialogTitle>
        </DialogHeader>
        <form
          noValidate
          data-testid="skill-new-form"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <div className="flex flex-col gap-4">
            <RadioGroup
              className="flex flex-col gap-1"
              aria-label={translate("library.skills.new.who")}
              name="skill-new-scope"
              value={chosen}
              onValueChange={(value) =>
                setWho(value === "organization" ? "organization" : "personal")}
            >
              <p className="text-sm font-medium">
                {translate("library.skills.new.who")}
              </p>
              <div className="flex flex-col">
                <Label className="flex items-center gap-2 text-sm font-normal pointer-coarse:min-h-11">
                  <RadioGroupItem
                    disabled={!admin || pending}
                    value="organization"
                  />
                  {translate("library.skill.scope.organization")}
                </Label>
                <p className="text-xs text-muted-foreground">
                  {admin
                    ? translate("library.skill.copy.organizationHint", {
                      organization: organizationName,
                    })
                    : translate("library.skill.copy.organizationOnlyAdmins")}
                </p>
              </div>
              <div className="flex flex-col">
                <Label className="flex items-center gap-2 text-sm font-normal pointer-coarse:min-h-11">
                  <RadioGroupItem disabled={pending} value="personal" />
                  {translate("library.skill.scope.personal")}
                </Label>
                <p className="text-xs text-muted-foreground">
                  {translate("library.skill.copy.personalHint")}
                </p>
              </div>
            </RadioGroup>
            <FormField
              label={translate("library.skill.name")}
              htmlFor="skill-new-name"
              required
              error={nameError}
            >
              <Input
                id="skill-new-name"
                name="name"
                type="text"
                autoComplete="off"
                className="pointer-coarse:h-11"
                value={name}
                aria-invalid={nameError !== undefined || undefined}
                aria-describedby={fieldDescription(
                  "skill-new-name",
                  nameError,
                  undefined,
                )}
                onChange={(event) => {
                  setName(clip(event.target.value, SKILL_NAME_LIMIT));
                  if (failure === "nameTaken" || failure === "rejected") {
                    setFailure(null);
                  }
                }}
              />
            </FormField>
            <p className="text-xs text-muted-foreground">
              {translate("library.skills.new.hint")}
            </p>
            {failureLine}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                className="pointer-coarse:h-11"
                disabled={pending}
                onClick={onClose}
              >
                {translate("core.actions.cancel")}
              </Button>
              <Button
                type="submit"
                className="pointer-coarse:h-11"
                disabled={pending}
              >
                {translate("library.skills.new.create")}
              </Button>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
