import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { fieldDescription, FormField } from "@/components/form-field";
import { Notice, PageFrame, PageTitle, Panel } from "@/components/page-layout";
import { ToneBadge } from "@/components/tone-badge";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  isDisconnected,
  SecurityAsyncBoundary,
  type SecurityAsyncKind,
} from "./security-async.tsx";
import { PersonAvatar } from "./settings-kit/person-avatar.tsx";

export type ProfileField =
  | "name"
  | "firstName"
  | "lastName"
  | "title"
  | "image";
export type ProfileDraft = Readonly<Record<ProfileField, string>>;
export const PROFILE_FIELD_IDS: Readonly<Record<ProfileField, string>> = {
  name: "profile-name",
  firstName: "profile-first-name",
  lastName: "profile-last-name",
  title: "profile-title",
  image: "profile-image",
};

export type ProfileScreenProps = {
  readonly async: SecurityAsyncKind | null;
  readonly displayName: string;
  readonly email: string;
  readonly image: string;
  readonly emailVerified: boolean;
  readonly draft: ProfileDraft;
  readonly errors: Readonly<Partial<Record<ProfileField, string>>>;
  readonly saved: boolean;
  readonly saveFailed: boolean;
  readonly dirty: boolean;
  readonly pending: boolean;
  readonly onChange: (field: ProfileField, value: string) => void;
  readonly onSave: () => void;
  readonly onRetry: () => void;
  readonly onReload: () => void;
  readonly onRefresh: () => void;
};

function OptionalLabel(
  { label, note }: { readonly label: ReactNode; readonly note: ReactNode },
) {
  return (
    <>
      {label}
      <span className="font-normal text-muted-foreground">{note}</span>
    </>
  );
}

export function ProfileScreen(
  {
    async,
    dirty,
    displayName,
    draft,
    email,
    emailVerified,
    image,
    errors,
    onChange,
    onRefresh,
    onReload,
    onRetry,
    onSave,
    pending,
    saved,
    saveFailed,
  }: ProfileScreenProps,
) {
  const { translate } = useI18n();
  const field = (
    name: ProfileField,
    options: {
      readonly autoComplete: string;
      readonly placeholder?: string;
      readonly inputMode?: "text" | "url";
      readonly required?: boolean;
      readonly hint?: ReactNode;
    },
  ) => (
    <Input
      className="pointer-coarse:h-11"
      aria-describedby={fieldDescription(
        PROFILE_FIELD_IDS[name],
        errors[name],
        options.hint,
      )}
      aria-invalid={Boolean(errors[name]) || undefined}
      autoComplete={options.autoComplete}
      disabled={false}
      id={PROFILE_FIELD_IDS[name]}
      inputMode={options.inputMode}
      name={name}
      onChange={(event) => onChange(name, event.currentTarget.value)}
      placeholder={options.placeholder}
      required={options.required}
      type="text"
      value={draft[name]}
    />
  );
  const nameHint = translate("profile.nameHint");
  const photoHint = translate("profile.photoHint");
  return (
    <PageFrame data-testid="profile-settings" className="max-w-[760px]">
      <PageTitle
        subtitle={translate("profile.description")}
        title={translate("profile.title")}
      />
      <SecurityAsyncBoundary
        emptyDescription={translate("profile.empty.description")}
        emptyTitle={translate("profile.empty.title")}
        framed
        kind={async}
        onRefresh={onRefresh}
        onReload={onReload}
        onRetry={onRetry}
      >
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            onSave();
          }}
        >
          <Panel>
            <div className="flex min-w-0 items-center gap-4">
              <PersonAvatar
                name={displayName}
                size="large"
                src={image === "" ? undefined : image}
              />
              <div className="flex min-w-0 flex-col gap-1">
                <span className="text-base font-medium break-words text-foreground">
                  {displayName}
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className="text-sm break-all text-muted-foreground"
                    data-testid="profile-email"
                  >
                    {email}
                  </span>
                  {emailVerified
                    ? (
                      <ToneBadge tone="success">
                        {translate("profile.emailVerified")}
                      </ToneBadge>
                    )
                    : null}
                </div>
              </div>
            </div>
            {saved
              ? <Notice tone="success">{translate("profile.saved")}</Notice>
              : null}
            {saveFailed
              ? <Notice tone="error">{translate("profile.saveError")}</Notice>
              : null}
            <FormField
              error={errors.name}
              hint={nameHint}
              htmlFor={PROFILE_FIELD_IDS.name}
              label={translate("profile.displayName")}
            >
              {field("name", {
                autoComplete: "name",
                hint: nameHint,
                required: true,
              })}
            </FormField>
            <FormField
              error={errors.title}
              htmlFor={PROFILE_FIELD_IDS.title}
              label={
                <OptionalLabel
                  label={translate("profile.jobTitle")}
                  note={translate("profile.optional")}
                />
              }
            >
              {field("title", {
                autoComplete: "organization-title",
                placeholder: translate("profile.jobTitlePlaceholder"),
              })}
            </FormField>
            <FormField
              error={errors.image}
              hint={photoHint}
              htmlFor={PROFILE_FIELD_IDS.image}
              label={
                <OptionalLabel
                  label={translate("profile.photoUrl")}
                  note={translate("profile.optional")}
                />
              }
            >
              {field("image", {
                autoComplete: "photo",
                hint: photoHint,
                inputMode: "url",
                placeholder: translate("profile.photoPlaceholder"),
              })}
            </FormField>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                aria-busy={pending || undefined}
                aria-disabled={!dirty || undefined}
                className="aria-disabled:bg-primary/50 pointer-coarse:h-11"
                data-state={pending ? "loading" : undefined}
                disabled={isDisconnected(async)}
                type="submit"
              >
                {translate(
                  pending ? "auth.common.pendingAction" : "profile.save",
                )}
              </Button>
            </div>
          </Panel>
        </form>
      </SecurityAsyncBoundary>
    </PageFrame>
  );
}
