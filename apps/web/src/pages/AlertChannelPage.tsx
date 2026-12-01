import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { isUuid } from "@bakery/contracts/contracts";
import { useBakeryApi } from "../api/context.tsx";
import { alertChannelsQueryOptions } from "../api/query.ts";
import { asyncKindForError } from "../app/async-state.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import {
  AlertChannelScreen,
  type AlertChannelScreenProps,
  type ChannelDraft,
  type ChannelIssues,
  type IssuedSecret,
} from "../screens/AlertChannelScreen.tsx";
import { channelsOf } from "../screens/monitoring/alerts-display.ts";
import { InstallationBreadcrumbs } from "../shell/SettingsShellSlots.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { LeaveGuard } from "./repository-rules/leave-guard.tsx";
import { channelNoticeOf, refreshAlerts } from "./alerts-shared.ts";
import { issuesOf } from "./monitoring-shared.ts";

const LIST = "/installation/monitoring/alerts";
const BLANK: ChannelDraft = { name: "", address: "" };

export function AlertChannelPage() {
  const { channelId } = useParams({ strict: false }) as {
    channelId?: string;
  };
  const navigate = useNavigate();
  const { translate } = useI18n();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const read = useQuery(alertChannelsQueryOptions(api, scope));
  const channels = read.data === undefined ? [] : channelsOf(read.data);
  const editing = channelId === undefined
    ? null
    : channels.find((channel) => channel.id === channelId) ?? null;

  const [draft, setDraft] = useState<ChannelDraft>(BLANK);
  const [baseline, setBaseline] = useState<ChannelDraft>(BLANK);
  const [issues, setIssues] = useState<ChannelIssues | null>(null);
  const [notice, setNotice] = useState<AlertChannelScreenProps["notice"]>(null);
  const [test, setTest] = useState<AlertChannelScreenProps["test"]>(null);
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [issued, setIssued] = useState<IssuedSecret | null>(null);
  const [copied, setCopied] = useState(false);
  const [done, setDone] = useState(false);
  const loadedFor = useRef<string | null>(null);

  const load = () => {
    const next = editing === null
      ? BLANK
      : { name: editing.name, address: editing.address };
    setDraft(next);
    setBaseline(next);
    setIssues(null);
    setNotice(null);
    setTest(null);
  };
  useEffect(() => {
    const key = channelId ?? "new";
    if (loadedFor.current === key) return;
    if (channelId !== undefined && editing === null) return;
    loadedFor.current = key;
    load();
  });
  useEffect(() => {
    if (done) void navigate({ to: LIST, search: { tab: "channels" } });
  }, [done, navigate]);

  const dirty = draft.name !== baseline.name ||
    draft.address !== baseline.address;

  const change = (next: ChannelDraft) => {
    setDraft(next);
    setTest(null);
    setIssues(null);
    if (notice !== "conflict") setNotice(null);
  };
  const fail = (error: Parameters<typeof issuesOf>[0]) => {
    const found = issuesOf(error);
    if (found === null) {
      setNotice(channelNoticeOf(error));
      return;
    }
    setIssues({
      ...(found.name === undefined ? {} : { name: found.name }),
      ...(found.values.address === undefined
        ? {}
        : { address: found.values.address }),
    });
  };
  const save = async () => {
    if (saving) return;
    setSaving(true);
    setNotice(null);
    setIssues(null);
    const name = draft.name.trim();
    const address = draft.address.trim();
    if (editing === null) {
      const result = await api.alertChannels.create({
        input: { kind: "webhook", name, enabled: true, values: { address } },
        idempotencyKey: crypto.randomUUID(),
      });
      setSaving(false);
      if (!result.ok) return fail(result.error);
      await refreshAlerts(queryClient);
      setBaseline(draft);
      setIssued({
        name,
        secret: result.data.signingSecret,
        created: true,
      });
      return;
    }
    const result = await api.alertChannels.update({
      id: editing.id,
      input: {
        ...(name !== editing.name ? { name } : {}),
        ...(address !== editing.address ? { values: { address } } : {}),
      },
      version: editing.version,
      idempotencyKey: crypto.randomUUID(),
    });
    setSaving(false);
    if (!result.ok) return fail(result.error);
    await refreshAlerts(queryClient);
    setDone(true);
  };
  const sendTest = async () => {
    if (editing === null) return;
    setTest({ state: "sending" });
    const result = await api.alertChannels.test({
      id: editing.id,
      idempotencyKey: crypto.randomUUID(),
    });
    if (result.ok) {
      setTest({ state: "done", result: result.data });
      void refreshAlerts(queryClient);
      return;
    }
    setTest({ state: "failed", notice: channelNoticeOf(result.error) });
  };
  const toggle = async (enabled: boolean) => {
    if (editing === null) return;
    setBusy(true);
    const result = await api.alertChannels.update({
      id: editing.id,
      input: { enabled },
      version: editing.version,
      idempotencyKey: crypto.randomUUID(),
    });
    if (!result.ok) setNotice(channelNoticeOf(result.error));
    await refreshAlerts(queryClient);
    setBusy(false);
  };
  const remove = async () => {
    if (editing === null) return;
    setBusy(true);
    const result = await api.alertChannels.remove({
      id: editing.id,
      version: editing.version,
      idempotencyKey: crypto.randomUUID(),
    });
    setBusy(false);
    setRemoving(false);
    if (!result.ok) return setNotice(channelNoticeOf(result.error));
    await refreshAlerts(queryClient);
    setDone(true);
  };
  const rotate = async () => {
    if (editing === null) return;
    setBusy(true);
    const result = await api.alertChannels.rotateSecret({
      id: editing.id,
      version: editing.version,
      idempotencyKey: crypto.randomUUID(),
    });
    setBusy(false);
    setRotating(false);
    if (!result.ok) return setNotice(channelNoticeOf(result.error));
    setCopied(false);
    setIssued({
      name: editing.name,
      secret: result.data.signingSecret,
      created: false,
    });
    await refreshAlerts(queryClient);
  };
  const copy = async () => {
    if (issued === null) return;
    await navigator.clipboard.writeText(issued.secret);
    setCopied(true);
  };

  const readState = channelId !== undefined && !isUuid(channelId)
    ? "notFound"
    : read.isPending
    ? "loading"
    : read.isError
    ? asyncKindForError(read.error) === "forbidden" ? "notFound" : "error"
    : channelId !== undefined && editing === null
    ? "notFound"
    : "ready";

  return (
    <InstallationBreadcrumbs
      leaf={editing?.name ??
        translate("installation.monitoring.alerts.channels.add")}
      section="shell.navigation.monitoring"
      sectionHref={LIST}
    >
      <AlertChannelScreen
        copied={copied}
        dirty={dirty}
        draft={draft}
        editing={editing}
        issued={issued}
        issues={issues}
        notice={notice}
        onBack={() => void navigate({ to: LIST, search: { tab: "channels" } })}
        onCancel={() =>
          void navigate({ to: LIST, search: { tab: "channels" } })}
        onChange={change}
        onCopy={() => void copy()}
        onReload={() => {
          void refreshAlerts(queryClient).then(() => {
            loadedFor.current = null;
            setNotice(null);
          });
        }}
        onRemove={() => void remove()}
        onRemoveAsk={setRemoving}
        onRetry={() => void read.refetch()}
        onRotate={() => void rotate()}
        onRotateAsk={setRotating}
        onSave={() => void save()}
        onSecretDone={() => {
          if (issued?.created === true) setDone(true);
          else setIssued(null);
        }}
        onTest={() => void sendTest()}
        onToggle={(enabled) => void toggle(enabled)}
        removing={removing}
        rotating={rotating}
        saving={saving}
        state={readState}
        test={test}
        togglePending={busy}
      />
      <LeaveGuard
        copy={{
          title: "installation.monitoring.alerts.leave.title",
          body: "installation.monitoring.alerts.leave.body",
          stay: "installation.monitoring.alerts.leave.stay",
          confirm: "installation.monitoring.alerts.leave.confirm",
        }}
        count={dirty && !done && issued === null ? 1 : 0}
        discard={() => undefined}
        path="/installation/monitoring/alerts/@never"
      />
    </InstallationBreadcrumbs>
  );
}
