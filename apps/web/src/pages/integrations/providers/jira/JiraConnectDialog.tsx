import { useEffect, useId, useRef, useState } from "react";
import { EyeIcon, LoaderCircleIcon } from "lucide-react";
import { useI18n } from "../../../../i18n/I18nProvider.tsx";
import { fieldDescription, FormField } from "@/components/form-field";
import { HelpTip } from "@/components/help-tip";
import { Notice } from "@/components/page-layout";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { InlineLink } from "@/components/ui/inline-link";
import { Input } from "@/components/ui/input";
import {
  EMPTY_JIRA_VALUES,
  FAILURE_KEY,
  type JiraFailure,
  jiraFieldErrors,
  type JiraField,
  type JiraValues,
  siteHostOf,
} from "./model.ts";

const TOKEN_PAGE =
  "https://id.atlassian.com/manage-profile/security/api-tokens";

export type JiraConnectDialogProps = {
  readonly mode: "connect" | "replace";
  readonly initial?: Pick<JiraValues, "site" | "email">;
  readonly checking: boolean;
  readonly failure: JiraFailure | null;
  readonly onSubmit: (values: JiraValues) => void;
  readonly onClose: () => void;
};

export function JiraConnectDialog(
  { mode, initial, checking, failure, onSubmit, onClose }:
    JiraConnectDialogProps,
) {
  const { translate } = useI18n();
  const id = useId();
  const replacing = mode === "replace";
  const [values, setValues] = useState<JiraValues>({
    ...EMPTY_JIRA_VALUES,
    ...initial,
  });
  const [tried, setTried] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const notice = useRef<HTMLDivElement>(null);
  const formId = `${id}-form`;
  const errors = tried ? jiraFieldErrors(values, { siteFixed: replacing }) : {};
  const refused = new Set<JiraField>(failure?.fields ?? []);
  const set = (field: keyof JiraValues) => (value: string) =>
    setValues((current) => ({ ...current, [field]: value }));
  useEffect(() => {
    if (failure !== null) notice.current?.focus();
  }, [failure]);
  const invalid = (field: JiraField) =>
    errors[field] !== undefined || refused.has(field);
  const host = siteHostOf(values.site);
  const siteError = errors.site === undefined
    ? undefined
    : translate(errors.site);
  const siteHint = replacing
    ? translate("integrations.jira.replace.siteFixed")
    : translate("integrations.jira.site.hint");
  const emailError = errors.email === undefined
    ? undefined
    : translate(errors.email);
  const emailHint = translate("integrations.jira.email.hint");
  const tokenError = errors.token === undefined
    ? undefined
    : translate(errors.token);
  const tokenHint = (
    <>
      {translate("integrations.jira.token.hint")}{" "}
      <InlineLink href={TOKEN_PAGE} rel="noreferrer" target="_blank">
        {translate("integrations.jira.token.link")}
      </InlineLink>
    </>
  );
  return (
    <Dialog
      onOpenChange={(open) => !open && !checking && onClose()}
      open
    >
      <DialogContent
        aria-busy={checking || undefined}
        className="max-sm:h-dvh max-sm:max-w-full max-sm:rounded-none sm:max-w-lg"
      >
        <DialogHeader>
          <DialogTitle>
            {translate(
              replacing
                ? "integrations.jira.replace.title"
                : "integrations.jira.connect",
            )}
          </DialogTitle>
          <DialogDescription>
            {replacing
              ? translate("integrations.jira.dialog.replaceLead", {
                site: host,
              })
              : translate("integrations.jira.dialog.lead")}
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex min-w-0 flex-col gap-4"
          data-testid="jira-connect-form"
          id={formId}
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (checking) return;
            setTried(true);
            if (
              Object.keys(jiraFieldErrors(values, { siteFixed: replacing }))
                .length > 0
            ) return;
            onSubmit(values);
          }}
        >
          {failure === null ? null : (
            <Notice
              data-testid="jira-failure"
              ref={notice}
              role="alert"
              tabIndex={-1}
              tone="error"
            >
              {translate(FAILURE_KEY[failure.kind], { site: host })}
              {replacing && failure.kind !== "siteCannotChange"
                ? ` ${
                  translate("integrations.jira.failure.oldTokenStillInUse")
                }`
                : ""}
            </Notice>
          )}
          <FormField
            error={siteError}
            hint={siteHint}
            htmlFor={`${id}-site`}
            label={translate("integrations.jira.fields.site")}
            required
          >
            <Input
              aria-describedby={fieldDescription(
                `${id}-site`,
                siteError,
                siteHint,
              )}
              aria-invalid={!replacing && invalid("site") ? true : undefined}
              autoComplete="off"
              id={`${id}-site`}
              inputMode="url"
              name="site"
              onBlur={() =>
                !replacing && values.site.trim() !== "" &&
                setValues((current) => ({
                  ...current,
                  site: siteHostOf(current.site),
                }))}
              onChange={(event) => set("site")(event.target.value)}
              placeholder={translate("integrations.jira.site.placeholder")}
              readOnly={checking || replacing}
              required
              type="text"
              value={values.site}
            />
          </FormField>
          <FormField
            error={emailError}
            hint={emailHint}
            htmlFor={`${id}-email`}
            label={translate("integrations.jira.fields.email")}
            required
          >
            <Input
              aria-describedby={fieldDescription(
                `${id}-email`,
                emailError,
                emailHint,
              )}
              aria-invalid={invalid("email") ? true : undefined}
              autoComplete="off"
              id={`${id}-email`}
              inputMode="email"
              name="email"
              onChange={(event) => set("email")(event.target.value)}
              readOnly={checking}
              required
              type="email"
              value={values.email}
            />
          </FormField>
          <FormField
            error={tokenError}
            hint={tokenHint}
            htmlFor={`${id}-token`}
            label={
              <>
                {translate("integrations.jira.fields.api_token")}
                <span aria-hidden="true">*</span>
                <HelpTip label={translate("integrations.jira.token.helpLabel")}>
                  {translate("integrations.jira.token.help")}
                </HelpTip>
              </>
            }
          >
            <div className="flex min-w-0 items-center gap-2">
              <Input
                aria-describedby={fieldDescription(
                  `${id}-token`,
                  tokenError,
                  tokenHint,
                )}
                aria-invalid={invalid("token") ? true : undefined}
                autoComplete="new-password"
                id={`${id}-token`}
                name="api_token"
                onChange={(event) => set("token")(event.target.value)}
                readOnly={checking}
                required
                type={revealed ? "text" : "password"}
                value={values.token}
              />
              <Button
                aria-controls={`${id}-token`}
                aria-label={translate(
                  revealed
                    ? "integrations.jira.token.hide"
                    : "integrations.jira.token.show",
                )}
                aria-pressed={revealed}
                className="pointer-coarse:size-11"
                onClick={() => setRevealed((current) => !current)}
                size="icon"
                type="button"
                variant="ghost"
              >
                <EyeIcon aria-hidden="true" />
              </Button>
            </div>
          </FormField>
        </form>
        <DialogFooter>
          <Button
            className="pointer-coarse:h-11"
            onClick={onClose}
            type="button"
            variant="outline"
          >
            {translate("core.actions.cancel")}
          </Button>
          <Button
            aria-busy={checking || undefined}
            className="pointer-coarse:h-11"
            disabled={checking}
            form={formId}
            type="submit"
          >
            {checking
              ? <LoaderCircleIcon aria-hidden="true" className="animate-spin" />
              : null}
            {translate(
              checking
                ? "integrations.jira.dialog.checking"
                : replacing
                ? "integrations.jira.dialog.saveAction"
                : "integrations.jira.dialog.connectAction",
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
