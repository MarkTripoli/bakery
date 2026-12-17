import {
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LoadingButton } from "@/components/loading-button";
import {
  ConfirmDialog,
  DataText,
  Notice,
  PageTitle,
  Panel,
} from "@/components/page-layout";
import { SelectField } from "@/components/select-field";
import { FormField, fieldDescription } from "@/components/form-field";
import { LoadFailedState, NothingHereState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { catalogActions } from "@bakery/contracts/contracts";
import type { MessageKey } from "@bakery/i18n";
import { useBakeryApi } from "../api/context.tsx";
import type { ApiFailure, OrganizationRoleItem } from "../api/client.ts";
import { protectedQueryKey } from "../app/query-scope.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useIdempotentIntent } from "../app/use-idempotent-intent.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  isResource,
  isVerb,
  PERMISSION_AREAS,
  RESOURCE_AREAS,
} from "./permission-areas.ts";
import { LoadingRows } from "../shell/loading-rows.tsx";
import { LoadingArea } from "../shell/offline-read.tsx";

type PermissionAreaId = (typeof PERMISSION_AREAS)[number] | "other";

const PERMISSION_AREA_GROUPS: ReadonlyArray<
  readonly [PermissionAreaId, readonly string[]]
> = (() => {
  const keys = [
    ...new Set(
      catalogActions.flatMap((action) =>
        action.permission === null ? [] : [action.permission]
      ),
    ),
  ].sort();
  const groups = new Map<PermissionAreaId, string[]>();
  for (const key of keys) {
    const resource = key.slice(0, key.indexOf(":"));
    const area: PermissionAreaId = isResource(resource)
      ? RESOURCE_AREAS[resource]
      : "other";
    groups.set(area, [...(groups.get(area) ?? []), key]);
  }
  return [...PERMISSION_AREAS, "other" as const].flatMap((area) => {
    const found = groups.get(area);
    return found ? [[area, found] as const] : [];
  });
})();

function AreaDisclosure(
  { area, defaultOpen, summary, children }: Readonly<{
    area: PermissionAreaId;
    defaultOpen: boolean;
    summary: ReactNode;
    children: ReactNode;
  }>,
) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <details
      data-testid={`permission-area-${area}`}
      data-state={open ? "open" : "closed"}
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className="rounded-md border"
    >
      <summary className="cursor-pointer px-3 py-2 text-sm font-medium">
        {summary}
      </summary>
      {children}
    </details>
  );
}

const KEY_PATTERN = /^[a-z][a-z0-9-]{1,39}$/;

type Editor =
  | { readonly mode: "create" }
  | { readonly mode: "edit"; readonly role: OrganizationRoleItem };

function failureMessage(error: ApiFailure): MessageKey {
  if (error.kind !== "problem") return "settings.roles.error.generic";
  switch (error.problem.code) {
    case "AUTH_FORBIDDEN":
      return "settings.roles.error.exceeds";
    case "STATE_CONFLICT":
    case "VERSION_CONFLICT":
      return "settings.roles.error.conflict";
    case "UNPROCESSABLE":
    case "MALFORMED_REQUEST":
      return "settings.roles.error.invalid";
    default:
      return "settings.roles.error.generic";
  }
}

export function CustomRolesPanel({ organizationId }: {
  readonly organizationId: string;
}) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const { translate } = useI18n();
  const scoped = { ...scope, organizationId };
  const rolesKey = protectedQueryKey(scoped, "organizationRoles.list", {});
  const roles = useQuery({
    queryKey: rolesKey,
    queryFn: async ({ signal }) => {
      const result = await api.organizationRoles.list({
        organizationId,
        signal,
      });
      if (!result.ok) throw result.error;
      return result.data;
    },
    retry: false,
  });
  const members = useQuery({
    queryKey: protectedQueryKey(scoped, "principals.list", {}),
    queryFn: async ({ signal }) => {
      const result = await api.principals.list({ organizationId, signal });
      if (!result.ok) throw result.error;
      return result.data;
    },
    retry: false,
  });
  const names = useMemo(
    () =>
      new Map(
        (members.data?.items ?? []).map((
          member,
        ) => [member.id, member.displayName]),
      ),
    [members.data],
  );

  const [editor, setEditor] = useState<Editor | null>(null);
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const [description, setDescription] = useState("");
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [assignTo, setAssignTo] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<
    { readonly tone: "error" | "success"; readonly key: MessageKey } | null
  >(null);
  const [invalid, setInvalid] = useState(false);
  const [permissionFocus, setPermissionFocus] = useState(0);
  const permissionsGroup = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (permissionFocus === 0) return;
    permissionsGroup.current?.querySelector<HTMLInputElement>(
      "[role=checkbox]",
    )?.focus();
  }, [permissionFocus]);
  const [deleting, setDeleting] = useState<OrganizationRoleItem | null>(null);
  const [editorKey, setEditorKey] = useState(0);
  useEffect(() => {
    if (editorKey === 0) return;
    document.getElementById("custom-role-name")?.focus();
  }, [editorKey]);
  const intent = useIdempotentIntent();

  const inFlight = useRef(false);
  const permissionsErrorId = useId();
  const permissionsLabelId = useId();
  const [busy, setBusy] = useState(false);
  const guard = async (run: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      await run();
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const refresh = () => queryClient.invalidateQueries({ queryKey: rolesKey });
  const report = (failure: ApiFailure) =>
    setNotice({ tone: "error", key: failureMessage(failure) });
  const done = (messageKey: MessageKey) => {
    setNotice({ tone: "success", key: messageKey });
    intent.reset();
    return refresh();
  };

  const open = (next: Editor) => {
    setEditorKey((current) => current + 1);
    setNotice(null);
    setInvalid(false);
    setEditor(next);
    if (next.mode === "edit") {
      setName(next.role.name);
      setKey(next.role.key);
      setDescription(next.role.description);
      setSelected(new Set(next.role.permissions));
    } else {
      setName("");
      setKey("");
      setDescription("");
      setSelected(new Set());
    }
  };

  const save = () =>
    guard(async () => {
      if (editor === null) return;
      const valid = name.trim() !== "" && selected.size > 0 &&
        (editor.mode === "edit" || KEY_PATTERN.test(key));
      setInvalid(!valid);
      if (!valid) {
        const onlyPermissions = name.trim() !== "" &&
          (editor.mode === "edit" || KEY_PATTERN.test(key));
        if (onlyPermissions) setPermissionFocus((count) => count + 1);
        return;
      }
      setNotice(null);
      const permissions = [...selected].sort();
      const result = editor.mode === "create"
        ? await api.organizationRoles.create({
          organizationId,
          input: {
            key,
            name: name.trim(),
            ...(description.trim() ? { description: description.trim() } : {}),
            permissions,
          },
          idempotencyKey: intent.keyFor(
            JSON.stringify([key, name, description, permissions]),
          ),
        })
        : await api.organizationRoles.update({
          organizationId,
          id: editor.role.id,
          version: editor.role.version,
          input: {
            name: name.trim(),
            description: description.trim(),
            permissions,
          },
          idempotencyKey: intent.keyFor(
            JSON.stringify([editor.role.id, name, description, permissions]),
          ),
        });
      if (!result.ok) return report(result.error);
      setEditor(null);
      await done("settings.roles.saved");
    });

  const remove = (role: OrganizationRoleItem) =>
    guard(async () => {
      setNotice(null);
      const result = await api.organizationRoles.delete({
        organizationId,
        id: role.id,
        version: role.version,
        idempotencyKey: intent.keyFor(`delete:${role.id}:${role.version}`),
      });
      setDeleting(null);
      if (!result.ok) return report(result.error);
      await done("settings.roles.deleted");
    });

  const assign = (role: OrganizationRoleItem) =>
    guard(async () => {
      const principalId = assignTo[role.id];
      if (!principalId) return;
      setNotice(null);
      const result = await api.organizationRoles.assign({
        organizationId,
        id: role.id,
        principalId,
        idempotencyKey: intent.keyFor(`assign:${role.id}:${principalId}`),
      });
      if (!result.ok) return report(result.error);
      setAssignTo((current) => ({ ...current, [role.id]: "" }));
      await done("settings.roles.assigned");
    });

  const unassign = (role: OrganizationRoleItem, principalId: string) =>
    guard(async () => {
      setNotice(null);
      const result = await api.organizationRoles.unassign({
        organizationId,
        id: role.id,
        principalId,
        idempotencyKey: intent.keyFor(`unassign:${role.id}:${principalId}`),
      });
      if (!result.ok) return report(result.error);
      await done("settings.roles.unassigned");
    });

  const items = roles.data?.items ?? [];
  const sentence = (permission: string): string => {
    const [resource = "", verb = ""] = permission.split(":");
    if (!isResource(resource) || !isVerb(verb)) return permission;
    return translate(`settings.roles.verb.${verb}`, {
      things: translate(`settings.roles.thing.${resource}`),
    });
  };
  const createButton = (
    <Button
      type="button"
      disabled={busy}
      onClick={() => open({ mode: "create" })}
    >
      {translate("settings.roles.create")}
    </Button>
  );

  const notices = notice
    ? (
      <Notice
        dismiss={{
          label: translate("core.actions.dismiss"),
          onDismiss: () => setNotice(null),
        }}
        tone={notice.tone}
      >
        {translate(notice.key)}
      </Notice>
    )
    : null;

  const keyHint = translate("settings.roles.field.keyHint");
  const nameError = invalid && name.trim() === ""
    ? translate("settings.roles.error.name")
    : undefined;
  const keyError = invalid && editor?.mode === "create" &&
      !KEY_PATTERN.test(key)
    ? translate("settings.roles.error.key")
    : undefined;

  return (
    <div className="flex min-w-0 flex-col gap-6" data-testid="custom-roles">
      <PageTitle
        bordered
        actions={roles.isSuccess && items.length > 0 && editor === null
          ? createButton
          : undefined}
        subtitle={translate("settings.roles.description")}
        title={translate("settings.roles.title")}
      />
      {notices}
      <p className="text-sm text-muted-foreground">
        {translate("settings.roles.note")}
      </p>
      {roles.isPending
        ? (
          <Panel>
            <LoadingArea>
              <LoadingRows
                label={translate("settings.roles.loading")}
                rows={3}
              />
            </LoadingArea>
          </Panel>
        )
        : roles.isError
        ? (
          <Panel>
            <LoadFailedState
              size="panel"
              action={{
                label: translate("settings.roles.retry"),
                onClick: () => void roles.refetch(),
              }}
              title={translate("settings.roles.loadError")}
            />
          </Panel>
        )
        : items.length === 0
        ? editor === null
          ? (
            <Panel data-testid="custom-roles-empty">
              <NothingHereState
                size="panel"
                description={translate("settings.roles.empty.description")}
                title={translate("settings.roles.empty.title")}
              />
              <div className="flex justify-center">{createButton}</div>
            </Panel>
          )
          : null
        : (
          <Panel>
            <ul
              aria-label={translate("settings.roles.list")}
              className="m-0 flex min-w-0 list-none flex-col divide-y p-0"
            >
              {items.map((role) => {
                const holders = role.memberIds;
                const candidates = [...names].filter(([id]) =>
                  !holders.includes(id)
                );
                const assignControl = candidates.length > 0
                  ? (
                    <div className="flex flex-col gap-2 md:flex-row md:items-end">
                      <SelectField
                        label={translate("settings.roles.assign.label", {
                          role: role.name,
                        })}
                        value={assignTo[role.id] ?? ""}
                        onChange={(event) =>
                          setAssignTo((current) => ({
                            ...current,
                            [role.id]: event.target.value,
                          }))}
                        options={[
                          {
                            value: "",
                            label: translate("settings.roles.assign.none"),
                          },
                          ...candidates.map(([id, label]) => ({
                            value: id,
                            label,
                          })),
                        ]}
                      />
                      <Button
                        type="button"
                        variant="outline"
                        disabled={busy || !assignTo[role.id]}
                        onClick={() => void assign(role)}
                      >
                        {translate("settings.roles.assign.action")}
                      </Button>
                    </div>
                  )
                  : null;
                return (
                  <li
                    key={role.id}
                    data-testid={`custom-role-${role.key}`}
                    className="flex min-w-0 flex-col gap-3 py-4 first:pt-0 last:pb-0"
                  >
                    <div className="flex min-w-0 flex-col gap-3 md:flex-row md:items-start md:justify-between">
                      <div className="flex min-w-0 flex-col gap-1 text-sm">
                        <span className="font-medium">{role.name}</span>
                        <DataText>{role.key}</DataText>
                        <span className="text-muted-foreground">
                          {translate("settings.roles.summary", {
                            permissions: role.permissions.length,
                            members: role.memberCount,
                          })}
                        </span>
                        {role.memberCount > 0
                          ? (
                            <span
                              className="text-xs text-muted-foreground"
                              id={`delete-blocked-${role.id}`}
                            >
                              {translate("settings.roles.delete.blocked", {
                                count: role.memberCount,
                              })}
                            </span>
                          )
                          : null}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          aria-label={translate("settings.roles.editRole", {
                            role: role.name,
                          })}
                          variant="outline"
                          disabled={busy}
                          onClick={() => open({ mode: "edit", role })}
                        >
                          {translate("settings.roles.editAction")}
                        </Button>
                        <Button
                          type="button"
                          aria-describedby={role.memberCount > 0
                            ? `delete-blocked-${role.id}`
                            : undefined}
                          variant="ghost"
                          className="text-destructive"
                          disabled={busy || role.memberCount > 0}
                          onClick={() =>
                            setDeleting(role)}
                        >
                          {translate("settings.roles.delete")}
                        </Button>
                      </div>
                    </div>
                    {holders.length > 0 || candidates.length > 0
                      ? (
                        <div className="flex min-w-0 flex-col gap-2">
                          <span className="text-sm font-medium">
                            {translate("settings.roles.members.label")}
                          </span>
                          {holders.length > 0
                            ? (
                              <dl
                                className="m-0 flex min-w-0 flex-col divide-y"
                                aria-label={translate(
                                  "settings.roles.holders",
                                  { role: role.name },
                                )}
                              >
                                {holders.map((id) => (
                                  <div
                                    key={id}
                                    className="flex min-w-0 items-center justify-between gap-3 py-2 text-sm"
                                  >
                                    <dt className="min-w-0 break-words">
                                      {names.get(id) ??
                                        translate(
                                          "settings.roles.unknownMember",
                                        )}
                                    </dt>
                                    <dd className="m-0">
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        className="text-destructive"
                                        disabled={busy}
                                        aria-label={translate(
                                          "settings.roles.unassign",
                                          { member: names.get(id) ?? id },
                                        )}
                                        onClick={() => void unassign(role, id)}
                                      >
                                        {translate(
                                          "settings.roles.unassignAction",
                                        )}
                                      </Button>
                                    </dd>
                                  </div>
                                ))}
                              </dl>
                            )
                            : null}
                          {assignControl}
                        </div>
                      )
                      : null}
                  </li>
                );
              })}
            </ul>
          </Panel>
        )}
      {editor === null ? null : (
        <Panel
          title={translate(
            editor.mode === "create"
              ? "settings.roles.create"
              : "settings.roles.edit",
          )}
        >
          <form
            aria-label={translate(
              editor.mode === "create"
                ? "settings.roles.create"
                : "settings.roles.edit",
            )}
            className="flex min-w-0 flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <FormField
              htmlFor="custom-role-name"
              label={translate("settings.roles.field.name")}
              error={nameError}
            >
              <Input
                id="custom-role-name"
                name="name"
                type="text"
                autoComplete="off"
                aria-describedby={fieldDescription(
                  "custom-role-name",
                  nameError,
                  undefined,
                )}
                aria-invalid={nameError ? true : undefined}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </FormField>
            <FormField
              htmlFor="custom-role-key"
              label={translate("settings.roles.field.key")}
              hint={keyHint}
              error={keyError}
            >
              <Input
                id="custom-role-key"
                name="key"
                type="text"
                autoComplete="off"
                aria-describedby={fieldDescription(
                  "custom-role-key",
                  keyError,
                  keyHint,
                )}
                aria-invalid={keyError ? true : undefined}
                readOnly={editor.mode === "edit"}
                value={key}
                onChange={(event) =>
                  setKey(event.target.value)}
              />
            </FormField>
            <FormField
              htmlFor="custom-role-description"
              label={translate("settings.roles.field.description")}
            >
              <Input
                id="custom-role-description"
                name="description"
                type="text"
                autoComplete="off"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
              />
            </FormField>
            <div
              aria-describedby={invalid && selected.size === 0
                ? permissionsErrorId
                : undefined}
              aria-labelledby={permissionsLabelId}
              className="flex min-w-0 flex-col gap-2"
              data-testid="custom-role-permissions"
              ref={permissionsGroup}
              role="group"
            >
              <span id={permissionsLabelId} className="text-sm font-medium">
                {translate("settings.roles.field.permissions")}
              </span>
              {invalid && selected.size === 0
                ? (
                  <p
                    id={permissionsErrorId}
                    role="alert"
                    className="text-xs text-destructive"
                  >
                    {translate("settings.roles.error.permissions")}
                  </p>
                )
                : null}
              {PERMISSION_AREA_GROUPS.map(([area, keys]) => {
                const chosen = keys.filter((key) => selected.has(key)).length;
                const needsChoice = invalid && selected.size === 0;
                return (
                  <AreaDisclosure
                    key={`${editorKey}-${area}-${needsChoice}`}
                    area={area}
                    defaultOpen={chosen > 0 || needsChoice}
                    summary={
                      <span>
                        {translate(`settings.roles.area.${area}`)} ·{" "}
                        {translate("settings.roles.area.chosen", {
                          chosen,
                          total: keys.length,
                        })}
                      </span>
                    }
                  >
                    <div
                      aria-label={translate(`settings.roles.area.${area}`)}
                      className="flex min-w-0 flex-col gap-2 border-t px-3 py-3"
                      role="group"
                    >
                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() =>
                            setSelected((current) =>
                              new Set([...current, ...keys])
                            )}
                        >
                          {translate("settings.roles.area.chooseAll")}
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() =>
                            setSelected((current) =>
                              new Set(
                                [...current].filter((key) =>
                                  !keys.includes(key)
                                ),
                              )
                            )}
                        >
                          {translate("settings.roles.area.clear")}
                        </Button>
                      </div>
                      {keys.map((permission) => (
                        <Label
                          key={permission}
                          className="flex items-start gap-3 text-sm font-normal"
                        >
                          <Checkbox
                            className="mt-0.5"
                            checked={selected.has(permission)}
                            onCheckedChange={(checked) =>
                              setSelected((current) => {
                                const next = new Set(current);
                                if (checked === true) next.add(permission);
                                else next.delete(permission);
                                return next;
                              })}
                          />
                          <span>
                            {sentence(permission)}{" "}
                            <DataText translate="no">{permission}</DataText>
                          </span>
                        </Label>
                      ))}
                    </div>
                  </AreaDisclosure>
                );
              })}
            </div>
            <div data-form-actions="" className="flex flex-wrap gap-2">
              <LoadingButton type="submit" loading={busy}>
                {translate("settings.roles.save")}
              </LoadingButton>
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={() => setEditor(null)}
              >
                {translate("settings.roles.cancel")}
              </Button>
            </div>
          </form>
        </Panel>
      )}
      <ConfirmDialog
        open={deleting !== null}
        busy={busy}
        onOpenChange={(next) => !next && setDeleting(null)}
        title={translate("settings.roles.delete.title", {
          role: deleting?.name ?? "",
        })}
        cancelAction={
          <Button
            type="button"
            variant="outline"
            onClick={() => setDeleting(null)}
          >
            {translate("settings.roles.cancel")}
          </Button>
        }
        confirmAction={
          <LoadingButton
            type="button"
            variant="destructive"
            loading={busy}
            onClick={() => deleting && void remove(deleting)}
          >
            {translate("settings.roles.delete.confirm")}
          </LoadingButton>
        }
      >
        <p>{translate("settings.roles.delete.body")}</p>
      </ConfirmDialog>
    </div>
  );
}
