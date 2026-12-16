import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { DataText, Notice } from "@/components/page-layout";
import { HelpTip } from "@/components/help-tip";
import {
  type AvailablePlugin,
  capabilitiesOf,
  capabilityDifference,
  type PluginCapability,
  type PluginScope,
  type PluginStateCopy,
  type PluginVersion,
} from "../../app/plugins.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import type { ChangeFailure } from "./use-plugin-changes.ts";

export function useCapabilityWords() {
  const { locale, translate } = useI18n();
  const name = (capability: PluginCapability) =>
    translate(`settings.plugins.permission.${capability}`);
  const list = (capabilities: readonly PluginCapability[]) =>
    new Intl.ListFormat(locale, { style: "long", type: "conjunction" })
      .format(capabilities.map(name));
  return { name, list };
}

export function CapabilityList(
  { capabilities, label }: {
    readonly capabilities: readonly PluginCapability[];
    readonly label: string;
  },
) {
  const { name } = useCapabilityWords();
  return (
    <div className="flex min-w-0 flex-col gap-2" role="list" aria-label={label}>
      {capabilities.map((capability) => (
        <div key={capability} role="listitem">
          <p className="text-sm">{name(capability)}</p>
        </div>
      ))}
    </div>
  );
}

function FailureNotice(
  { failure, what, failed }: {
    readonly failure: ChangeFailure;
    readonly what: string;
    readonly failed?: string;
  },
) {
  const { translate } = useI18n();
  return (
    <Notice tone="error" role="alert">
      {failure === "offline"
        ? translate("settings.plugins.offline")
        : failure === "conflict"
        ? translate("settings.plugins.conflict")
        : failed ?? translate("settings.plugins.changeFailed", { what })}
    </Notice>
  );
}

export function InstallDialog(
  {
    plugin,
    version,
    organizationName,
    mayOrganization,
    pending,
    failure,
    onCancel,
    onInstall,
  }: {
    readonly plugin: AvailablePlugin;
    readonly version: PluginVersion | undefined;
    readonly organizationName: string;
    readonly mayOrganization: boolean;
    readonly pending: boolean;
    readonly failure: ChangeFailure | null;
    readonly onCancel: () => void;
    readonly onInstall: (scope: PluginScope) => void;
  },
) {
  const { locale, timeZone, translate } = useI18n();
  const [scope, setScope] = useState<PluginScope>(
    mayOrganization ? "organization" : "personal",
  );
  const capabilities = version === undefined ? [] : capabilitiesOf(version);
  const when = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeZone,
  }).format(new Date(plugin.publishedAt));
  const digest = version?.bundleDigest ?? "";
  return (
    <Dialog open onOpenChange={(next) => !next && !pending && onCancel()}>
      <DialogContent
        aria-busy={pending || undefined}
        data-state-detail={pending ? "submitting" : "open"}
        className="sm:max-w-lg"
      >
        <DialogHeader>
          <DialogTitle>
            {translate("settings.plugins.install.title", { name: plugin.name })}
          </DialogTitle>
        </DialogHeader>
        <div className="flex min-w-0 flex-col gap-4">
          <p className="text-sm">
            {translate("settings.plugins.install.version", {
              version: plugin.versionName,
            })}
          </p>
          <p className="text-xs text-muted-foreground">
            {translate("settings.plugins.install.published", { when })}
          </p>
          {digest === "" ? null : (
            <div className="flex min-w-0 flex-col">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-xs text-muted-foreground">
                  {translate("settings.plugins.install.fingerprint")}
                </p>
                <HelpTip
                  label={translate("settings.plugins.install.fingerprint")}
                >
                  {translate("settings.plugins.install.fingerprintHelp")}
                </HelpTip>
              </div>
              <DataText>{digest.slice(0, 19)}</DataText>
            </div>
          )}
          <div className="flex min-w-0 flex-col gap-2">
            <h3 className="text-sm font-semibold">
              {translate("settings.plugins.install.forWho")}
            </h3>
            <RadioGroup
              className="flex min-w-0 flex-col gap-3"
              aria-label={translate("settings.plugins.install.forWho")}
              name="plugin-scope"
              value={scope}
              onValueChange={(next) =>
                setScope(next === "organization" ? "organization" : "personal")}
            >
              <div className="flex items-start gap-2">
                <RadioGroupItem
                  id="plugin-scope-organization"
                  value="organization"
                  disabled={!mayOrganization || pending}
                  aria-describedby="plugin-scope-organization-hint"
                  className="mt-0.5"
                />
                <div className="flex min-w-0 flex-col gap-0.5">
                  <Label htmlFor="plugin-scope-organization">
                    {translate("settings.plugins.install.organization")}
                  </Label>
                  <p
                    id="plugin-scope-organization-hint"
                    className="text-sm text-muted-foreground"
                  >
                    {mayOrganization
                      ? translate("settings.plugins.install.organizationHint", {
                        organization: organizationName,
                      })
                      : translate("settings.plugins.install.adminOnly")}
                  </p>
                </div>
              </div>
              <div className="flex items-start gap-2">
                <RadioGroupItem
                  id="plugin-scope-personal"
                  value="personal"
                  disabled={pending}
                  aria-describedby="plugin-scope-personal-hint"
                  className="mt-0.5"
                />
                <div className="flex min-w-0 flex-col gap-0.5">
                  <Label htmlFor="plugin-scope-personal">
                    {translate("settings.plugins.install.personal")}
                  </Label>
                  <p
                    id="plugin-scope-personal-hint"
                    className="text-sm text-muted-foreground"
                  >
                    {translate("settings.plugins.install.personalHint")}
                  </p>
                </div>
              </div>
            </RadioGroup>
          </div>
          <div className="flex min-w-0 flex-col gap-2">
            <h3 className="text-sm font-semibold">
              {translate("settings.plugins.install.willDo")}
            </h3>
            {capabilities.length === 0
              ? (
                <p className="text-sm">
                  {translate("settings.plugins.install.asksNothing")}
                </p>
              )
              : (
                <>
                  <CapabilityList
                    capabilities={capabilities}
                    label={translate("settings.plugins.install.willDo")}
                  />
                  <Notice tone="information">
                    {translate("settings.plugins.install.allAtOnce", {
                      count: capabilities.length,
                    })}
                  </Notice>
                </>
              )}
          </div>
          {failure === null ? null : (
            <FailureNotice
              failure={failure}
              what={translate("settings.plugins.action.install")}
            />
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              className="pointer-coarse:h-11"
              disabled={pending}
              onClick={onCancel}
            >
              {translate("core.actions.cancel")}
            </Button>
            <Button
              className="pointer-coarse:h-11"
              disabled={pending || version === undefined}
              onClick={() => onInstall(scope)}
            >
              {capabilities.length === 0
                ? translate("settings.plugins.install.confirmNothing")
                : translate("settings.plugins.install.confirm")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function AddedPermissions(
  { version, added }: {
    readonly version: string;
    readonly added: readonly PluginCapability[];
  },
) {
  const { translate } = useI18n();
  const { name } = useCapabilityWords();
  return (
    <>
      <p className="text-sm font-medium">
        {translate("settings.plugins.update.added.label", { version })}
      </p>
      <div className="flex min-w-0 flex-col gap-2" role="list">
        {added.map((capability) => (
          <p key={capability} role="listitem" className="text-sm">
            {name(capability)}
          </p>
        ))}
      </div>
    </>
  );
}

export function VersionChangeDialog(
  { kind, name, from, to, pending, failure, onCancel, onConfirm, onShowOrigin }:
    {
      readonly kind: "update" | "goBack";
      readonly name: string;
      readonly from: PluginVersion | undefined;
      readonly to: PluginVersion;
      readonly pending: boolean;
      readonly failure: ChangeFailure | null;
      readonly onCancel: () => void;
      readonly onConfirm: (
        approval: readonly PluginCapability[] | undefined,
      ) => void;
      readonly onShowOrigin?: () => void;
    },
) {
  const { locale, timeZone, translate } = useI18n();
  const words = useCapabilityWords();
  const difference = capabilityDifference(
    from === undefined ? [] : capabilitiesOf(from),
    capabilitiesOf(to),
  );
  const changes = difference.added.length > 0 || difference.removed.length > 0;
  const when = to.publishedAt === null ? "" : new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeZone,
  }).format(new Date(to.publishedAt));
  const fromName = from?.versionName ?? "";
  const title = kind === "update"
    ? translate("settings.plugins.update.title", { name })
    : translate("settings.plugins.goBack.title", { version: to.versionName });
  const confirmLabel = kind === "update"
    ? difference.added.length > 0
      ? translate("settings.plugins.update.added.confirm", {
        version: to.versionName,
        count: difference.added.length,
      })
      : translate("settings.plugins.update.confirm", {
        version: to.versionName,
      })
    : difference.added.length > 0
    ? translate("settings.plugins.goBack.allow", {
      version: to.versionName,
      count: difference.added.length,
    })
    : translate("settings.plugins.versions.goBack");
  return (
    <Dialog open onOpenChange={(next) => !next && !pending && onCancel()}>
      <DialogContent
        aria-busy={pending || undefined}
        data-state-detail={pending ? "submitting" : "open"}
        className="sm:max-w-lg"
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <div className="flex min-w-0 flex-col gap-4">
          <p className="text-sm">
            {translate("settings.plugins.update.fromTo", {
              from: fromName,
              to: to.versionName,
            })}
          </p>
          {when === "" ? null : (
            <p className="text-xs text-muted-foreground">
              {translate("settings.plugins.update.published", { when })}
            </p>
          )}
          {onShowOrigin === undefined
            ? null
            : (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  className="pointer-coarse:h-11"
                  onClick={onShowOrigin}
                >
                  {translate("settings.plugins.update.origin", {
                    version: to.versionName,
                  })}
                </Button>
              </div>
            )}
          {changes
            ? (
              <div className="flex min-w-0 flex-col gap-4">
                {difference.added.length === 0
                  ? null
                  : (
                    <div className="flex min-w-0 flex-col gap-2">
                      <AddedPermissions
                        version={to.versionName}
                        added={difference.added}
                      />
                      <p className="text-xs text-muted-foreground">
                        {translate("settings.plugins.update.added.caption", {
                          kept: capabilitiesOf(to).length -
                            difference.added.length,
                          version: to.versionName,
                        })}
                      </p>
                    </div>
                  )}
                {difference.removed.length === 0
                  ? null
                  : (
                    <p className="text-sm">
                      {translate("settings.plugins.update.noLonger", {
                        list: words.list(difference.removed),
                      })}
                    </p>
                  )}
              </div>
            )
            : null}
          {kind === "update" && failure === "failed"
            ? null
            : (
              <p className="text-sm text-muted-foreground">
                {kind === "update"
                  ? translate("settings.plugins.update.check", {
                    from: fromName,
                  })
                  : translate("settings.plugins.goBack.body", {
                    name,
                    version: to.versionName,
                    current: fromName,
                  })}
              </p>
            )}
          {failure === "changed"
            ? (
              <Notice tone="warning" role="alert">
                {translate("settings.plugins.update.added.changed", {
                  version: to.versionName,
                })}
              </Notice>
            )
            : failure === null
            ? null
            : kind === "update" && failure === "failed"
            ? (
              <Notice tone="error" role="alert">
                <p className="text-sm">
                  {translate("settings.plugins.update.failed.title", {
                    next: to.versionName,
                  })}
                </p>
                <p className="text-sm">
                  {fromName === ""
                    ? translate("settings.plugins.update.failed.bodyUnknown", {
                      next: to.versionName,
                    })
                    : translate("settings.plugins.update.failed.body", {
                      version: fromName,
                      next: to.versionName,
                    })}
                </p>
              </Notice>
            )
            : kind === "goBack" && failure === "failed"
            ? (
              <Notice tone="error" role="alert">
                {translate("settings.plugins.goBack.refused", {
                  version: to.versionName,
                  current: fromName,
                })}
              </Notice>
            )
            : <FailureNotice failure={failure} what={title} />}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              className="pointer-coarse:h-11"
              disabled={pending}
              onClick={onCancel}
            >
              {kind === "update"
                ? translate("settings.plugins.update.notNow")
                : translate("core.actions.cancel")}
            </Button>
            <Button
              className="pointer-coarse:h-11"
              disabled={pending}
              onClick={() => onConfirm(
                difference.added.length > 0 ? difference.added : undefined,
              )}
            >
              {failure === "failed" && kind === "update"
                ? translate("settings.plugins.update.retry")
                : confirmLabel}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function RestoreDialog(
  {
    name,
    to,
    from,
    copy,
    added,
    pending,
    failure,
    onCancel,
    onConfirm,
  }: {
    readonly name: string;
    readonly to: PluginVersion;
    readonly from: PluginVersion | undefined;
    readonly copy: PluginStateCopy;
    readonly added: readonly PluginCapability[];
    readonly pending: boolean;
    readonly failure: ChangeFailure | null;
    readonly onCancel: () => void;
    readonly onConfirm: (
      approval: readonly PluginCapability[] | undefined,
    ) => void;
  },
) {
  const { locale, timeZone, translate } = useI18n();
  const when = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  }).format(new Date(copy.takenAt));
  const current = from?.versionName ?? "";
  const known = current !== "";
  return (
    <Dialog open onOpenChange={(next) => !next && !pending && onCancel()}>
      <DialogContent
        role="alertdialog"
        aria-busy={pending || undefined}
        data-state-detail={pending ? "confirming" : "open"}
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle>
            {translate("settings.plugins.restore.title", {
              version: to.versionName,
            })}
          </DialogTitle>
        </DialogHeader>
        <div className="flex min-w-0 flex-col gap-4">
          <div className="flex min-w-0 flex-col gap-2">
            <p className="text-sm">
              {known
                ? translate("settings.plugins.restore.body", {
                  version: to.versionName,
                  name,
                  current,
                })
                : translate("settings.plugins.restore.bodyUnknown", {
                  version: to.versionName,
                  name,
                })}
            </p>
            <p className="text-sm">
              {translate("settings.plugins.restore.data", {
                when,
                count: copy.itemCount,
              })}
            </p>
            <p className="text-sm">
              {known
                ? translate("settings.plugins.restore.removed", { current })
                : translate("settings.plugins.restore.removedUnknown")}
            </p>
          </div>
          {added.length === 0
            ? null
            : (
              <div className="flex min-w-0 flex-col gap-2">
                <AddedPermissions version={to.versionName} added={added} />
              </div>
            )}
          <p className="text-xs text-muted-foreground">
            {known
              ? translate("settings.plugins.restore.caption", { current })
              : translate("settings.plugins.restore.captionUnknown", { name })}
          </p>
          {failure === "noCopy"
            ? (
              <Notice tone="warning" role="alert">
                {translate("settings.plugins.restore.noCopy", {
                  version: to.versionName,
                  name,
                })}
              </Notice>
            )
            : failure === "changed"
            ? (
              <Notice tone="warning" role="alert">
                {translate("settings.plugins.update.added.changed", {
                  version: to.versionName,
                })}
              </Notice>
            )
            : failure === null
            ? null
            : (
              <FailureNotice
                failure={failure}
                what={translate("settings.plugins.restore.confirm")}
              />
            )}
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            className="pointer-coarse:h-11"
            disabled={pending}
            onClick={onCancel}
          >
            {translate("core.actions.cancel")}
          </Button>
          <Button
            variant="destructive"
            className="pointer-coarse:h-11"
            disabled={pending || failure === "noCopy"}
            onClick={() => onConfirm(added.length > 0 ? added : undefined)}
          >
            {added.length > 0
              ? translate("settings.plugins.restore.confirmAllow", {
                version: to.versionName,
                count: added.length,
              })
              : translate("settings.plugins.restore.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function TurnOffDialog(
  { name, count, pending, failure, onCancel, onConfirm }: {
    readonly name: string;
    readonly count: number | null;
    readonly pending: boolean;
    readonly failure: ChangeFailure | null;
    readonly onCancel: () => void;
    readonly onConfirm: () => void;
  },
) {
  const { translate } = useI18n();
  return (
    <Dialog open onOpenChange={(next) => !next && !pending && onCancel()}>
      <DialogContent
        role="alertdialog"
        aria-busy={pending || undefined}
        data-state-detail={pending ? "confirming" : "open"}
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle>
            {translate("settings.plugins.turnOff.title", { name })}
          </DialogTitle>
        </DialogHeader>
        <div className="flex min-w-0 flex-col gap-2">
          <p className="text-sm">
            {count === null
              ? translate("settings.plugins.turnOff.bodyUnknown")
              : translate("settings.plugins.turnOff.body", { count })}
          </p>
          {failure === null ? null : (
            <FailureNotice
              failure={failure}
              what={translate("settings.plugins.turnOff.action")}
            />
          )}
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            className="pointer-coarse:h-11"
            disabled={pending}
            onClick={onCancel}
          >
            {translate("core.actions.cancel")}
          </Button>
          <Button
            className="pointer-coarse:h-11"
            disabled={pending}
            onClick={onConfirm}
          >
            {translate("settings.plugins.turnOff.action")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function RemoveDialog(
  { name, who, pending, failure, onCancel, onConfirm }: {
    readonly name: string;
    readonly who: string;
    readonly pending: boolean;
    readonly failure: ChangeFailure | null;
    readonly onCancel: () => void;
    readonly onConfirm: () => void;
  },
) {
  const { translate } = useI18n();
  return (
    <Dialog open onOpenChange={(next) => !next && !pending && onCancel()}>
      <DialogContent
        role="alertdialog"
        aria-busy={pending || undefined}
        data-state-detail={pending ? "confirming" : "open"}
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle>
            {translate("settings.plugins.remove.title", { name })}
          </DialogTitle>
        </DialogHeader>
        <div className="flex min-w-0 flex-col gap-4">
          <p className="text-sm">
            {translate("settings.plugins.remove.body", { who })}
          </p>
          {failure === null ? null : (
            <FailureNotice
              failure={failure}
              what={translate("settings.plugins.remove.action")}
              failed={translate("settings.plugins.remove.failed")}
            />
          )}
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            className="pointer-coarse:h-11"
            disabled={pending}
            onClick={onCancel}
          >
            {translate("core.actions.cancel")}
          </Button>
          <Button
            variant="destructive"
            className="pointer-coarse:h-11"
            disabled={pending}
            onClick={onConfirm}
          >
            {translate("settings.plugins.remove.action")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
