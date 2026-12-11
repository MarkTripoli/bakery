import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as UI from "@bakery/ui";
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
import { LoadingArea } from "../shell/offline-read.tsx";

type PermissionAreaId = (typeof PERMISSION_AREAS)[number] | "other";

/**
 * Every permission key the catalog declares, grouped by the area it belongs to
 * (see `permission-areas.ts`). A resource nobody has placed lands in "other",
 * so a new permission is offered rather than hidden.
 */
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

/**
 * The custom roles page body: its header (title, sentence, the one primary
 * action), the list, and the create and edit form. The server enforces the
 * permission cap and the last-admin rule; this panel only reports its
 * refusals. The header's "Create custom role" is hidden while there are no
 * roles, because the empty state carries the same action.
 */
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
      "input[type=checkbox]",
    )?.focus();
  }, [permissionFocus]);
  const [deleting, setDeleting] = useState<OrganizationRoleItem | null>(null);
  /** Changes each time the form opens, so every area picks its open state afresh. */
  const [editorKey, setEditorKey] = useState(0);
  const intent = useIdempotentIntent();

  const inFlight = useRef(false);
  const permissionsErrorId = useId();
  const permissionsLabelId = useId();
  const [busy, setBusy] = useState(false);
  /** One write at a time: a second click while one runs is ignored. */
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
  /** "See tasks" for `task:read`; the key itself for one this page cannot word. */
  const sentence = (permission: string): string => {
    const [resource = "", verb = ""] = permission.split(":");
    if (!isResource(resource) || !isVerb(verb)) return permission;
    return translate(`settings.roles.verb.${verb}`, {
      things: translate(`settings.roles.thing.${resource}`),
    });
  };
  const createButton = (
    <UI.Button
      disabled={busy}
      onClick={() => open({ mode: "create" })}
    >
      {translate("settings.roles.create")}
    </UI.Button>
  );

  const notices = notice
    ? (
      <UI.InlineNotice
        onDismiss={() => setNotice(null)}
        tone={notice.tone}
      >
        {translate(notice.key)}
      </UI.InlineNotice>
    )
    : null;

  return (
    <UI.Stack data-testid="custom-roles" gap="standard">
      <UI.PageHeader
        actions={roles.isSuccess && items.length > 0 && editor === null
          ? createButton
          : undefined}
        description={translate("settings.roles.description")}
        flush
        heroActions
        title={translate("settings.roles.title")}
        variant="list"
      />
      {notices}
      <UI.Text variant="muted">{translate("settings.roles.note")}</UI.Text>
      {roles.isPending
        ? (
          <UI.Panel>
            <LoadingArea>
              <UI.Stack
                aria-busy="true"
                aria-label={translate("settings.roles.loading")}
                gap="standard"
                role="status"
              >
                <UI.Skeleton shape="row" />
                <UI.Skeleton shape="row" />
                <UI.Skeleton shape="row" />
              </UI.Stack>
            </LoadingArea>
          </UI.Panel>
        )
        : roles.isError
        ? (
          <UI.Panel>
            <UI.ErrorState
              action={
                <UI.Button
                  variant="secondary"
                  onClick={() => void roles.refetch()}
                >
                  {translate("settings.roles.retry")}
                </UI.Button>
              }
              title={translate("settings.roles.loadError")}
            />
          </UI.Panel>
        )
        : items.length === 0
        ? editor === null
          ? (
            <UI.Panel data-testid="custom-roles-empty">
              <UI.EmptyState
                action={createButton}
                description={translate("settings.roles.empty.description")}
                layout="centered"
                title={translate("settings.roles.empty.title")}
              />
            </UI.Panel>
          )
          : null
        : (
          <UI.Panel padding="flush">
            <UI.Stack
              aria-label={translate("settings.roles.list")}
              gap="compact"
              role="list"
            >
              {items.map((role) => {
                const holders = role.memberIds;
                const candidates = [...names].filter(([id]) =>
                  !holders.includes(id)
                );
                return (
                  <div
                    key={role.id}
                    data-testid={`custom-role-${role.key}`}
                    role="listitem"
                  >
                    <UI.ObjectRow
                      aligned
                      identity={
                        <>
                          <UI.Text>{role.name}</UI.Text>
                          <UI.DataText>{role.key}</UI.DataText>
                        </>
                      }
                      metadata={
                        <UI.Stack gap="tight">
                          <span>
                            {translate("settings.roles.summary", {
                              permissions: role.permissions.length,
                              members: role.memberCount,
                            })}
                          </span>
                          {role.memberCount > 0
                            ? (
                              <UI.Text
                                id={`delete-blocked-${role.id}`}
                                variant="hint"
                              >
                                {translate("settings.roles.delete.blocked", {
                                  count: role.memberCount,
                                })}
                              </UI.Text>
                            )
                            : null}
                        </UI.Stack>
                      }
                      actions={
                        <UI.Inline gap="compact">
                          <UI.Button
                            aria-label={translate("settings.roles.editRole", {
                              role: role.name,
                            })}
                            variant="secondary"
                            disabled={busy}
                            onClick={() => open({ mode: "edit", role })}
                          >
                            {translate("settings.roles.editAction")}
                          </UI.Button>
                          <UI.Button
                            aria-describedby={role.memberCount > 0
                              ? `delete-blocked-${role.id}`
                              : undefined}
                            variant="destructive-quiet"
                            disabled={busy || role.memberCount > 0}
                            onClick={() => setDeleting(role)}
                          >
                            {translate("settings.roles.delete")}
                          </UI.Button>
                        </UI.Inline>
                      }
                    />
                    {holders.length > 0 || candidates.length > 0
                      ? (
                        <UI.StackedRow
                          title={holders.length > 0
                            ? (
                              <UI.Text variant="strong">
                                {translate("settings.roles.members.label")}
                              </UI.Text>
                            )
                            : (
                              <UI.Inline gap="compact">
                                <UI.Combobox
                                  label={translate(
                                    "settings.roles.assign.label",
                                    {
                                      role: role.name,
                                    },
                                  )}
                                  value={assignTo[role.id] ?? ""}
                                  onChange={(event) =>
                                    setAssignTo((current) => ({
                                      ...current,
                                      [role.id]: event.target.value,
                                    }))}
                                  options={[
                                    {
                                      value: "",
                                      label: translate(
                                        "settings.roles.assign.none",
                                      ),
                                    },
                                    ...candidates.map(([id, label]) => ({
                                      value: id,
                                      label,
                                    })),
                                  ]}
                                />
                                <UI.Button
                                  variant="secondary"
                                  disabled={busy || !assignTo[role.id]}
                                  onClick={() => void assign(role)}
                                >
                                  {translate("settings.roles.assign.action")}
                                </UI.Button>
                              </UI.Inline>
                            )}
                        >
                          {holders.length > 0
                            ? (
                              <>
                                <UI.DescriptionList
                                  aria-label={translate(
                                    "settings.roles.holders",
                                    {
                                      role: role.name,
                                    },
                                  )}
                                >
                                  {holders.map((id) => (
                                    <UI.DescriptionItem
                                      action={
                                        <UI.Button
                                          variant="quiet"
                                          disabled={busy}
                                          aria-label={translate(
                                            "settings.roles.unassign",
                                            { member: names.get(id) ?? id },
                                          )}
                                          onClick={() =>
                                            void unassign(role, id)}
                                        >
                                          {translate(
                                            "settings.roles.unassignAction",
                                          )}
                                        </UI.Button>
                                      }
                                      key={id}
                                      title={names.get(id) ??
                                        translate(
                                          "settings.roles.unknownMember",
                                        )}
                                    />
                                  ))}
                                </UI.DescriptionList>
                                {candidates.length > 0
                                  ? (
                                    <UI.Inline gap="compact">
                                      <UI.Combobox
                                        label={translate(
                                          "settings.roles.assign.label",
                                          {
                                            role: role.name,
                                          },
                                        )}
                                        value={assignTo[role.id] ?? ""}
                                        onChange={(event) =>
                                          setAssignTo((current) => ({
                                            ...current,
                                            [role.id]: event.target.value,
                                          }))}
                                        options={[
                                          {
                                            value: "",
                                            label: translate(
                                              "settings.roles.assign.none",
                                            ),
                                          },
                                          ...candidates.map(([id, label]) => ({
                                            value: id,
                                            label,
                                          })),
                                        ]}
                                      />
                                      <UI.Button
                                        variant="secondary"
                                        disabled={busy || !assignTo[role.id]}
                                        onClick={() => void assign(role)}
                                      >
                                        {translate(
                                          "settings.roles.assign.action",
                                        )}
                                      </UI.Button>
                                    </UI.Inline>
                                  )
                                  : null}
                              </>
                            )
                            : null}
                        </UI.StackedRow>
                      )
                      : null}
                  </div>
                );
              })}
            </UI.Stack>
          </UI.Panel>
        )}
      {editor === null ? null : (
        <UI.Panel>
          <UI.PanelHead
            title={translate(
              editor.mode === "create"
                ? "settings.roles.create"
                : "settings.roles.edit",
            )}
          />
          <form
            aria-label={translate(
              editor.mode === "create"
                ? "settings.roles.create"
                : "settings.roles.edit",
            )}
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <UI.Stack gap="compact">
              <UI.Field
                htmlFor="custom-role-name"
                label={translate("settings.roles.field.name")}
                error={invalid && name.trim() === ""
                  ? translate("settings.roles.error.name")
                  : undefined}
              >
                <UI.TextInput
                  id="custom-role-name"
                  name="name"
                  type="text"
                  autoComplete="off"
                  value={name}
                  onChange={setName}
                />
              </UI.Field>
              <UI.Field
                htmlFor="custom-role-key"
                label={translate("settings.roles.field.key")}
                hint={translate("settings.roles.field.keyHint")}
                error={invalid && editor.mode === "create" &&
                    !KEY_PATTERN.test(key)
                  ? translate("settings.roles.error.key")
                  : undefined}
              >
                <UI.TextInput
                  id="custom-role-key"
                  name="key"
                  type="text"
                  autoComplete="off"
                  readOnly={editor.mode === "edit"}
                  value={key}
                  onChange={setKey}
                />
              </UI.Field>
              <UI.Field
                htmlFor="custom-role-description"
                label={translate("settings.roles.field.description")}
              >
                <UI.TextInput
                  id="custom-role-description"
                  name="description"
                  type="text"
                  autoComplete="off"
                  value={description}
                  onChange={setDescription}
                />
              </UI.Field>
              <UI.Stack
                aria-describedby={invalid && selected.size === 0
                  ? permissionsErrorId
                  : undefined}
                aria-labelledby={permissionsLabelId}
                data-testid="custom-role-permissions"
                gap="tight"
                ref={permissionsGroup}
                role="group"
              >
                <UI.Text id={permissionsLabelId} variant="strong">
                  {translate("settings.roles.field.permissions")}
                </UI.Text>
                {invalid && selected.size === 0
                  ? (
                    <UI.Text
                      id={permissionsErrorId}
                      role="alert"
                      variant="error"
                    >
                      {translate("settings.roles.error.permissions")}
                    </UI.Text>
                  )
                  : null}
                {PERMISSION_AREA_GROUPS.map(([area, keys]) => {
                  const chosen = keys.filter((key) => selected.has(key)).length;
                  const needsChoice = invalid && selected.size === 0;
                  return (
                    <UI.Disclosure
                      key={`${editorKey}-${area}-${needsChoice}`}
                      data-testid={`permission-area-${area}`}
                      defaultOpen={chosen > 0 || needsChoice}
                      variant="leading"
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
                      <UI.Stack
                        aria-label={translate(`settings.roles.area.${area}`)}
                        gap="compact"
                        role="group"
                      >
                        <UI.Inline gap="compact">
                          <UI.Button
                            type="button"
                            variant="quiet"
                            onClick={() =>
                              setSelected((current) =>
                                new Set([...current, ...keys])
                              )}
                          >
                            {translate("settings.roles.area.chooseAll")}
                          </UI.Button>
                          <UI.Button
                            type="button"
                            variant="quiet"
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
                          </UI.Button>
                        </UI.Inline>
                        {keys.map((permission) => (
                          <UI.Checkbox
                            key={permission}
                            checked={selected.has(permission)}
                            onChange={(event) =>
                              setSelected((current) => {
                                const next = new Set(current);
                                if (event.target.checked) {
                                  next.add(permission);
                                } else next.delete(permission);
                                return next;
                              })}
                          >
                            <span>
                              {sentence(permission)}{" "}
                              <UI.DataText translate="no" variant="code">
                                {permission}
                              </UI.DataText>
                            </span>
                          </UI.Checkbox>
                        ))}
                      </UI.Stack>
                    </UI.Disclosure>
                  );
                })}
              </UI.Stack>
              <UI.Inline data-form-actions="" gap="compact">
                <UI.Button type="submit" loading={busy}>
                  {translate("settings.roles.save")}
                </UI.Button>
                <UI.Button
                  variant="quiet"
                  disabled={busy}
                  onClick={() => setEditor(null)}
                >
                  {translate("settings.roles.cancel")}
                </UI.Button>
              </UI.Inline>
            </UI.Stack>
          </form>
        </UI.Panel>
      )}
      <UI.AlertDialog
        open={deleting !== null}
        onOpenChange={(next) => !next && setDeleting(null)}
        state={busy ? "confirming" : "open"}
        title={translate("settings.roles.delete.title", {
          role: deleting?.name ?? "",
        })}
        variant="destructive"
        cancelAction={
          <UI.Button
            variant="secondary"
            onClick={() => setDeleting(null)}
          >
            {translate("settings.roles.cancel")}
          </UI.Button>
        }
        confirmAction={
          <UI.Button
            variant="destructive"
            loading={busy}
            onClick={() => deleting && void remove(deleting)}
          >
            {translate("settings.roles.delete.confirm")}
          </UI.Button>
        }
      >
        <UI.Text>{translate("settings.roles.delete.body")}</UI.Text>
      </UI.AlertDialog>
    </UI.Stack>
  );
}
