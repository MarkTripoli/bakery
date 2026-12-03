import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { isUuid } from "@bakery/contracts/contracts";
import type { ApiFailure } from "../api/client.ts";
import { useBakeryApi } from "../api/context.tsx";
import { sandboxProvidersQueryOptions } from "../api/query.ts";
import { asyncKindForError, failureStatus } from "../app/async-state.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  type SandboxNotice,
  SandboxProviderScreen,
  type SandboxTest,
} from "../screens/SandboxProviderScreen.tsx";
import {
  addableChoices,
  BLANK_SANDBOX_DRAFT,
  choicesOf,
  createInput,
  draftIssues,
  draftOf,
  hasIssues,
  providersOf,
  sameDraft,
  type SandboxDraft,
  type SandboxIssues,
  serverIssues,
  testOutcome,
  updateInput,
} from "../screens/sandbox/sandbox-display.ts";
import { InstallationBreadcrumbs } from "../shell/SettingsShellSlots.tsx";

const LIST = "/installation/sandbox-providers";

export function sandboxNoticeOf(error: ApiFailure): SandboxNotice {
  const status = failureStatus(error);
  if (status === 412) return "conflict";
  if (error.kind === "problem" && status === 409) {
    const reason = error.problem.reason;
    if (reason === "provider_taken") return "taken";
    if (reason === "secrets_key_unavailable") return "noKey";
  }
  if (error.kind === "network") return "offline";
  return "failed";
}

const isSandboxRead = (query: { queryKey: readonly unknown[] }) =>
  JSON.stringify(query.queryKey).includes('"sandboxProviders.');

export function SandboxProviderPage() {
  const { providerId } = useParams({ strict: false }) as {
    providerId?: string;
  };
  const navigate = useNavigate();
  const { translate } = useI18n();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const read = useQuery(sandboxProvidersQueryOptions(api, scope));
  const providers = read.data === undefined ? [] : providersOf(read.data);
  const allChoices = read.data === undefined ? [] : choicesOf(read.data);
  const editing = providerId === undefined
    ? null
    : providers.find((provider) => provider.id === providerId) ?? null;
  const choices = editing === null
    ? addableChoices(allChoices, providers)
    : allChoices;

  const [draft, setDraft] = useState<SandboxDraft>(BLANK_SANDBOX_DRAFT);
  const [baseline, setBaseline] = useState<SandboxDraft>(BLANK_SANDBOX_DRAFT);
  const [issues, setIssues] = useState<SandboxIssues>({});
  const [notice, setNotice] = useState<SandboxNotice | null>(null);
  const [test, setTest] = useState<SandboxTest>(null);
  const [saving, setSaving] = useState(false);
  const loadedFor = useRef<string | null>(null);

  useEffect(() => {
    const key = providerId ?? "new";
    if (loadedFor.current === key) return;
    if (providerId !== undefined && editing === null) return;
    loadedFor.current = key;
    const next = editing === null ? BLANK_SANDBOX_DRAFT : draftOf(editing);
    setDraft(next);
    setBaseline(next);
    setIssues({});
    setNotice(null);
    setTest(null);
  });

  const refresh = () =>
    queryClient.invalidateQueries({ predicate: isSandboxRead });
  const leave = () => void navigate({ to: LIST });
  const dirty = !sameDraft(draft, baseline);

  const change = (next: SandboxDraft) => {
    setDraft(next);
    setTest(null);
    setIssues({});
    if (notice !== "conflict") setNotice(null);
  };
  const fail = (error: ApiFailure) => {
    if (
      error.kind === "problem" && error.problem.status === 422 &&
      error.problem.issues !== undefined
    ) {
      const found = serverIssues(error.problem.issues);
      if (hasIssues(found)) return setIssues(found);
    }
    setNotice(sandboxNoticeOf(error));
  };
  const save = async () => {
    if (saving) return;
    setNotice(null);
    const local = draftIssues(draft, editing, allChoices);
    if (hasIssues(local)) {
      setIssues(
        Object.fromEntries(
          Object.entries(local).map(([field, key]) => [field, translate(key)]),
        ),
      );
      return;
    }
    setIssues({});
    if (editing === null) {
      const input = createInput(draft, scope.organizationId ?? "");
      if (input === null) return;
      setSaving(true);
      const result = await api.sandboxProviders.create({
        input,
        idempotencyKey: crypto.randomUUID(),
      });
      setSaving(false);
      if (!result.ok) return fail(result.error);
      await refresh();
      loadedFor.current = null;
      void navigate({
        to: "/installation/sandbox-providers/$providerId",
        params: { providerId: result.data.id },
      });
      return;
    }
    const input = updateInput(draft, editing);
    if (input === null) return;
    setSaving(true);
    const result = await api.sandboxProviders.update({
      id: editing.id,
      input,
      version: editing.version,
      idempotencyKey: crypto.randomUUID(),
    });
    setSaving(false);
    if (!result.ok) return fail(result.error);
    await refresh();
    loadedFor.current = null;
  };
  const runTest = async () => {
    if (editing === null) return;
    setTest({ state: "testing" });
    const result = await api.sandboxProviders.test({
      id: editing.id,
      idempotencyKey: crypto.randomUUID(),
    });
    if (!result.ok) {
      setTest({ state: "failed", notice: sandboxNoticeOf(result.error) });
      return;
    }
    setTest({ state: "done", outcome: testOutcome(result.data) });
    void refresh();
  };

  const readState = providerId !== undefined && !isUuid(providerId)
    ? "notFound"
    : read.isPending
    ? "loading"
    : read.isError
    ? asyncKindForError(read.error) === "forbidden" ? "forbidden" : "error"
    : providerId !== undefined && editing === null
    ? "notFound"
    : providerId === undefined && allChoices.length === 0
    ? "nothingToAdd"
    : providerId === undefined && choices.length === 0
    ? "allAdded"
    : "ready";

  return (
    <InstallationBreadcrumbs
      leaf={providerId === undefined
        ? translate("installation.sandbox.add")
        : editing?.providerName}
      section="installation.sandbox.title"
      sectionHref={LIST}
    >
      <SandboxProviderScreen
        choices={choices}
        dirty={dirty}
        draft={draft}
        editing={editing}
        issues={issues}
        notice={notice}
        onBack={leave}
        onCancel={leave}
        onChange={change}
        onReload={() => {
          void refresh().then(() => {
            loadedFor.current = null;
            setNotice(null);
          });
        }}
        onRetry={() => void read.refetch()}
        onSave={() => void save()}
        onTest={() => void runTest()}
        saving={saving}
        state={readState}
        test={test}
      />
    </InstallationBreadcrumbs>
  );
}
