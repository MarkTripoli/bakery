import { CheckIcon, MonitorIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Notice, PageFrame, PageTitle, Panel } from "@/components/page-layout";
import { ToneBadge } from "@/components/tone-badge";
import { cn } from "@/lib/utils";
import { ORGANIZATIONS_PATH } from "../app/auth-paths.ts";
import { RouterLink } from "../app/router-link.tsx";
import { useShellViewport } from "../app/responsive.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  isDisconnected,
  SecurityAsyncBoundary,
  type SecurityAsyncKind,
} from "./security-async.tsx";

export type AppearanceTheme = "light" | "dark" | "system";

export type AppearanceOption = {
  readonly value: string;
  readonly label: string;
};
export const APPEARANCE_FIELD_IDS = {
  language: "appearance-language",
  timeZone: "appearance-time-zone",
} as const;

export type AppearanceScreenProps = {
  readonly async: SecurityAsyncKind | null;
  readonly organizationName: string;
  readonly theme: AppearanceTheme;
  readonly resolvedTheme: "light" | "dark";
  readonly languageOptions: readonly AppearanceOption[];
  readonly language: string;
  readonly languageHint: string;
  readonly languageHintShort: string;
  readonly timeZoneOptions: readonly AppearanceOption[];
  readonly timeZone: string;
  readonly timeZoneHint: string;
  readonly timeZoneHintShort: string;
  readonly dirty: boolean;
  readonly pending: boolean;
  readonly saved: boolean;
  readonly saveFailed: boolean;
  readonly themeSaveFailed: boolean;
  readonly onTheme: (theme: AppearanceTheme) => void;
  readonly onLanguage: (value: string) => void;
  readonly onTimeZone: (value: string) => void;
  readonly onSave: () => void;
  readonly onCancel: () => void;
  readonly onRetry: () => void;
  readonly onReload: () => void;
  readonly onRefresh: () => void;
};

function ThemePane({ tone }: { readonly tone: "light" | "dark" }) {
  return (
    <span
      className={cn(
        "flex h-full flex-1 gap-1 p-1.5",
        tone === "dark" ? "bg-foreground" : "bg-background",
      )}
    >
      <span
        className={cn(
          "w-1/4 rounded-sm",
          tone === "dark" ? "bg-muted-foreground" : "bg-muted",
        )}
      />
      <span className="flex flex-1 flex-col gap-1">
        <span
          className={cn(
            "h-1.5 w-2/3 rounded-sm",
            tone === "dark" ? "bg-background" : "bg-foreground/70",
          )}
        />
        <span
          className={cn(
            "h-1 w-full rounded-sm",
            tone === "dark" ? "bg-muted-foreground" : "bg-muted",
          )}
        />
        <span
          className={cn(
            "h-1 w-5/6 rounded-sm",
            tone === "dark" ? "bg-muted-foreground" : "bg-muted",
          )}
        />
      </span>
    </span>
  );
}

const THEME_CHOICES = ["light", "dark", "system"] as const;

function ThemeChoice(
  { theme, checked, children }: {
    readonly theme: AppearanceTheme;
    readonly checked: boolean;
    readonly children: string;
  },
) {
  const itemId = `appearance-theme-${theme}`;
  return (
    <label
      htmlFor={itemId}
      data-slot="theme-choice"
      data-state={checked ? "selected" : "default"}
      data-variant={theme}
      className={cn(
        "flex min-h-11 min-w-0 flex-1 cursor-pointer flex-col gap-2 rounded-lg border p-2 text-sm transition-colors hover:bg-muted has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
        checked ? "border-primary ring-1 ring-primary" : null,
      )}
    >
      <span
        aria-hidden="true"
        className="flex h-16 overflow-hidden rounded-md border"
      >
        {theme === "system"
          ? (
            <>
              <ThemePane tone="light" />
              <ThemePane tone="dark" />
            </>
          )
          : <ThemePane tone={theme} />}
      </span>
      <span className="flex items-center gap-2">
        <RadioGroupItem
          className="focus-visible:ring-0"
          id={itemId}
          value={theme}
        />
        {children}
      </span>
    </label>
  );
}

export function AppearanceScreen(
  {
    async,
    dirty,
    language,
    languageHint,
    languageHintShort,
    languageOptions,
    onCancel,
    onLanguage,
    onRefresh,
    onReload,
    onRetry,
    onSave,
    onTheme,
    onTimeZone,
    organizationName,
    pending,
    resolvedTheme,
    saveFailed,
    saved,
    theme,
    themeSaveFailed,
    timeZone,
    timeZoneHint,
    timeZoneHintShort,
    timeZoneOptions,
  }: AppearanceScreenProps,
) {
  const { translate } = useI18n();
  const phone = useShellViewport() === "phone";
  const statusKey = theme === "system"
    ? resolvedTheme === "dark"
      ? "preferences.theme.status.systemDark"
      : "preferences.theme.status.systemLight"
    : theme === "dark"
    ? "preferences.theme.status.dark"
    : "preferences.theme.status.light";
  const themeNames = {
    light: translate("preferences.theme.light"),
    dark: translate("preferences.theme.dark"),
    system: translate("preferences.theme.system"),
  } as const;
  const hint = "m-0 text-xs text-muted-foreground";
  return (
    <PageFrame data-testid="appearance-settings" className="max-w-[760px]">
      <PageTitle
        subtitle={translate("preferences.description")}
        title={translate("preferences.title")}
      />
      <SecurityAsyncBoundary
        emptyAction={
          <RouterLink to={ORGANIZATIONS_PATH}>
            {translate("core.actions.switchOrganization")}
          </RouterLink>
        }
        emptyDescription={translate("preferences.empty.description")}
        emptyTitle={translate("preferences.empty.title")}
        framed
        kind={async}
        onRefresh={onRefresh}
        onReload={onReload}
        onRetry={onRetry}
      >
        <Panel title={translate("preferences.theme.heading")}>
          <p className={hint}>{translate("preferences.theme.description")}</p>
          <RadioGroup
            aria-label={translate("preferences.theme.groupLabel")}
            className="grid grid-cols-1 gap-3 sm:grid-cols-3"
            name="appearance-theme"
            onValueChange={(value) => {
              const choice = THEME_CHOICES.find((entry) => entry === value);
              if (choice) onTheme(choice);
            }}
            value={theme}
          >
            {THEME_CHOICES.map((choice) => (
              <ThemeChoice
                checked={theme === choice}
                key={choice}
                theme={choice}
              >
                {themeNames[choice]}
              </ThemeChoice>
            ))}
          </RadioGroup>
          <div className="flex items-center gap-2" role="status">
            <CheckIcon aria-hidden="true" className="size-4 text-success" />
            <ToneBadge tone="success">{translate(statusKey)}</ToneBadge>
          </div>
          {themeSaveFailed
            ? (
              <Notice tone="warning">
                {translate("preferences.theme.saveFailed")}
              </Notice>
            )
            : null}
          <div
            aria-hidden="true"
            className="flex flex-col gap-3 rounded-lg border bg-muted/40 p-4"
            data-slot="appearance-preview"
            inert
          >
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span className="font-medium">
                {translate("preferences.preview.label")}
              </span>
              <span>{translate("preferences.preview.caption")}</span>
            </div>
            <div className="flex flex-col gap-1 rounded-md border bg-card p-3">
              <span className="text-sm font-medium text-foreground">
                {translate("preferences.preview.title")}
              </span>
              <span className="text-xs text-muted-foreground">
                {translate("preferences.preview.meta")}
              </span>
              <span className="mt-2 flex items-center justify-between gap-2">
                <ToneBadge tone="warning">
                  {translate("preferences.preview.status")}
                </ToneBadge>
                <span className="text-xs font-medium text-primary">
                  {translate("preferences.preview.action")}
                </span>
              </span>
            </div>
          </div>
        </Panel>
        <Panel title={translate("preferences.workspace.heading")}>
          <p className="m-0 text-sm text-muted-foreground">
            {organizationName === ""
              ? translate("preferences.workspace.description.noOrganization")
              : translate("preferences.workspace.description", {
                organization: organizationName,
              })}
          </p>
          <div className="flex items-center gap-2">
            <MonitorIcon
              aria-hidden="true"
              className="size-4 text-muted-foreground"
            />
            <p className={hint}>{translate("preferences.motion")}</p>
          </div>
          <p className={hint}>{translate("preferences.autoSave")}</p>
        </Panel>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            onSave();
          }}
        >
          <Panel title={translate("preferences.region.heading")}>
            {phone ? null : (
              <p className={hint}>
                {translate("preferences.region.description")}
              </p>
            )}
            {saved
              ? <Notice tone="success">{translate("preferences.saved")}</Notice>
              : null}
            {saveFailed
              ? (
                <Notice tone="error">
                  {translate("preferences.saveError")}
                </Notice>
              )
              : null}
            <Combobox
              id={APPEARANCE_FIELD_IDS.language}
              label={translate("preferences.language.label")}
              name="language"
              onChange={(event) => onLanguage(event.currentTarget.value)}
              options={[...languageOptions]}
              value={language}
            />
            <p className={hint}>{phone ? languageHintShort : languageHint}</p>
            <Combobox
              id={APPEARANCE_FIELD_IDS.timeZone}
              label={translate("preferences.timeZone.label")}
              name="timeZone"
              onChange={(event) => onTimeZone(event.currentTarget.value)}
              options={[...timeZoneOptions]}
              value={timeZone}
            />
            <p className={hint}>{phone ? timeZoneHintShort : timeZoneHint}</p>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                aria-busy={pending || undefined}
                aria-disabled={!dirty || undefined}
                className="aria-disabled:opacity-50 pointer-coarse:h-11"
                data-state={pending
                  ? "loading"
                  : dirty
                  ? undefined
                  : "disabled"}
                disabled={isDisconnected(async)}
                type="submit"
              >
                {translate(
                  pending ? "auth.common.pendingAction" : "preferences.save",
                )}
              </Button>
              <Button
                className="pointer-coarse:h-11"
                disabled={!dirty || pending}
                onClick={onCancel}
                type="button"
                variant="ghost"
              >
                {translate("preferences.cancel")}
              </Button>
            </div>
          </Panel>
        </form>
      </SecurityAsyncBoundary>
    </PageFrame>
  );
}
