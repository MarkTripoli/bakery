import { useEffect, useId, useRef, useState } from "react";
import * as UI from "@bakery/ui";
import { useI18n } from "../../../../i18n/I18nProvider.tsx";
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
  const notice = useRef<HTMLDivElement>(null);
  const formId = `${id}-form`;
  const errors = tried ? jiraFieldErrors(values, { siteFixed: replacing }) : {};
  const refused = new Set<JiraField>(failure?.fields ?? []);
  const set = (field: keyof JiraValues) => (value: string) =>
    setValues((current) => ({ ...current, [field]: value }));
  useEffect(() => {
    if (failure !== null) notice.current?.focus();
  }, [failure]);
  const state = (field: JiraField) =>
    errors[field] !== undefined || refused.has(field) ? "invalid" : "default";
  const host = siteHostOf(values.site);
  return (
    <UI.Dialog
      onOpenChange={(open) => !open && !checking && onClose()}
      open
      state={checking ? "submitting" : failure ? "error" : "open"}
      title={translate(
        replacing
          ? "integrations.jira.replace.title"
          : "integrations.jira.connect",
      )}
      variant="form"
      footer={
        <>
          <UI.Button onClick={onClose} type="button" variant="secondary">
            {translate("core.actions.cancel")}
          </UI.Button>
          <UI.Button
            disabled={checking}
            form={formId}
            loading={checking}
            type="submit"
            variant="primary"
          >
            {translate(
              checking
                ? "integrations.jira.dialog.checking"
                : replacing
                ? "integrations.jira.dialog.saveAction"
                : "integrations.jira.dialog.connectAction",
            )}
          </UI.Button>
        </>
      }
      fullOnPhone
    >
      <form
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
        <UI.Stack gap="standard">
          <UI.Text variant="muted">
            {translate(
              replacing
                ? "integrations.jira.dialog.replaceLead"
                : "integrations.jira.dialog.lead",
              { site: host },
            )}
          </UI.Text>
          {failure === null ? null : (
            <UI.InlineNotice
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
            </UI.InlineNotice>
          )}
          <UI.Field
            error={errors.site === undefined
              ? undefined
              : translate(errors.site)}
            hint={replacing
              ? translate("integrations.jira.replace.siteFixed")
              : translate("integrations.jira.site.hint")}
            htmlFor={`${id}-site`}
            label={translate("integrations.jira.fields.site")}
            required
            state={replacing ? "readonly" : state("site")}
          >
            <UI.TextInput
              autoComplete="off"
              id={`${id}-site`}
              inputMode="url"
              invalid={state("site") === "invalid"}
              name="site"
              onBlur={() => !replacing && values.site.trim() !== "" &&
                setValues((current) => ({
                  ...current,
                  site: siteHostOf(current.site),
                }))}
              onChange={set("site")}
              placeholder={translate("integrations.jira.site.placeholder")}
              readOnly={checking || replacing}
              required
              type="text"
              value={values.site}
            />
          </UI.Field>
          <UI.Field
            error={errors.email === undefined
              ? undefined
              : translate(errors.email)}
            hint={translate("integrations.jira.email.hint")}
            htmlFor={`${id}-email`}
            label={translate("integrations.jira.fields.email")}
            required
            state={state("email")}
          >
            <UI.TextInput
              autoComplete="off"
              id={`${id}-email`}
              inputMode="email"
              invalid={state("email") === "invalid"}
              name="email"
              onChange={set("email")}
              readOnly={checking}
              required
              type="email"
              value={values.email}
            />
          </UI.Field>
          <UI.Field
            error={errors.token === undefined
              ? undefined
              : translate(errors.token)}
            hint={
              <>
                {translate("integrations.jira.token.hint")}{" "}
                <UI.Link
                  href={TOKEN_PAGE}
                  rel="noreferrer"
                  target="_blank"
                  variant="sentence"
                >
                  {translate("integrations.jira.token.link")}
                </UI.Link>
              </>
            }
            htmlFor={`${id}-token`}
            label={
              <>
                {translate("integrations.jira.fields.api_token")}
                <span aria-hidden="true">*</span>
                <UI.HelpTip
                  label={translate("integrations.jira.token.helpLabel")}
                >
                  {translate("integrations.jira.token.help")}
                </UI.HelpTip>
              </>
            }
            state={state("token")}
          >
            <UI.PasswordInput
              autoComplete="new-password"
              id={`${id}-token`}
              invalid={state("token") === "invalid"}
              name="api_token"
              onChange={set("token")}
              readOnly={checking}
              required
              revealLabels={{
                hide: translate("integrations.jira.token.hide"),
                show: translate("integrations.jira.token.show"),
              }}
              value={values.token}
            />
          </UI.Field>
        </UI.Stack>
      </form>
    </UI.Dialog>
  );
}
