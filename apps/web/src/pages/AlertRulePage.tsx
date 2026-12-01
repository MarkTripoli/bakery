import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "@tanstack/react-router";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useBakeryApi } from "../api/context.tsx";
import { alertRulesQueryOptions, alertsQueryOptions } from "../api/query.ts";
import { asyncKindForError, failureStatus } from "../app/async-state.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import {
  AlertRuleScreen,
  type AlertRuleScreenProps,
} from "../screens/AlertRuleScreen.tsx";
import {
  eventsOf,
  firingOf,
  isRuleKind,
  limitOf,
  limitProblem,
  rulesOf,
  ruleUpdate,
  secondsFor,
} from "../screens/monitoring/alerts-display.ts";
import { ruleName } from "../screens/monitoring/alerts-words.ts";
import { InstallationBreadcrumbs } from "../shell/SettingsShellSlots.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { LeaveGuard } from "./repository-rules/leave-guard.tsx";
import { refreshAlerts } from "./alerts-shared.ts";

const LIST = "/installation/monitoring/alerts";

export function AlertRulePage() {
  const { rule: ruleParam } = useParams({ strict: false }) as {
    rule?: string;
  };
  const navigate = useNavigate();
  const { translate } = useI18n();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const read = useQuery(alertRulesQueryOptions(api, scope));
  const history = useInfiniteQuery(alertsQueryOptions(api, scope));
  const rules = read.data === undefined ? [] : rulesOf(read.data);
  const rule = rules.find((row) => row.rule === ruleParam) ?? null;
  const pages = history.data?.pages ?? [];
  const events = pages.flatMap(eventsOf);
  const firing = pages.flatMap(firingOf).find((row) => row.rule === ruleParam);

  const [entered, setEntered] = useState("");
  const [baseline, setBaseline] = useState("");
  const [notice, setNotice] = useState<AlertRuleScreenProps["notice"]>(null);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const loadedFor = useRef<string | null>(null);

  useEffect(() => {
    if (rule === null || loadedFor.current === `${rule.rule}:${rule.version}`) {
      return;
    }
    loadedFor.current = `${rule.rule}:${rule.version}`;
    const limit = limitOf(rule);
    const next = limit === null ? "" : String(limit);
    setEntered(next);
    setBaseline(next);
  });
  useEffect(() => {
    if (done) void navigate({ to: LIST });
  }, [done, navigate]);

  const dirty = entered !== baseline;
  const invalid = rule !== null && rule.unit !== null && dirty &&
    limitProblem(rule, entered);

  const save = async () => {
    if (rule === null || saving || invalid) return;
    setSaving(true);
    setNotice(null);
    const input = ruleUpdate(rule, { threshold: secondsFor(rule, entered) });
    if (input === null) {
      setSaving(false);
      return;
    }
    const result = await api.alertRules.update({
      input,
      version: rule.version,
      idempotencyKey: crypto.randomUUID(),
    });
    setSaving(false);
    if (!result.ok) {
      setNotice(failureStatus(result.error) === 412 ? "conflict" : "failed");
      return;
    }
    await refreshAlerts(queryClient);
    setDone(true);
  };
  const toggle = async (enabled: boolean) => {
    if (rule === null) return;
    setBusy(true);
    setNotice(null);
    const input = ruleUpdate(rule, { enabled });
    if (input === null) {
      setBusy(false);
      return;
    }
    const result = await api.alertRules.update({
      input,
      version: rule.version,
      idempotencyKey: crypto.randomUUID(),
    });
    if (!result.ok) {
      setNotice(failureStatus(result.error) === 412 ? "conflict" : "failed");
    }
    await refreshAlerts(queryClient);
    setBusy(false);
  };

  const state = !isRuleKind(ruleParam) && rule === null && !read.isPending
    ? "notFound"
    : read.isPending
    ? "loading"
    : read.isError
    ? asyncKindForError(read.error) === "forbidden" ? "notFound" : "error"
    : rule === null
    ? "notFound"
    : "ready";

  return (
    <InstallationBreadcrumbs
      leaf={rule === null
        ? undefined
        : ruleName(rule.rule, rule.label, translate)}
      section="shell.navigation.monitoring"
      sectionHref={LIST}
    >
      <AlertRuleScreen
        dirty={dirty}
        entered={entered}
        invalid={invalid}
        lastFirings={events
          .filter((event) => event.kind === "fired" && event.rule === ruleParam)
          .slice(0, 5)}
        notice={notice}
        onBack={() => void navigate({ to: LIST })}
        onCancel={() => void navigate({ to: LIST })}
        onChange={(value) => {
          setEntered(value);
          if (notice !== "conflict") setNotice(null);
        }}
        onReload={() => {
          void refreshAlerts(queryClient).then(() => {
            loadedFor.current = null;
            setNotice(null);
          });
        }}
        onRetry={() => void read.refetch()}
        onSave={() => void save()}
        onSeeAll={() => void navigate({ to: LIST, search: { tab: "history" } })}
        onToggle={(enabled) => void toggle(enabled)}
        reading={firing?.text ?? null}
        rule={rule}
        saving={saving}
        state={state}
        togglePending={busy}
      />
      <LeaveGuard
        copy={{
          title: "installation.monitoring.alerts.leave.title",
          body: "installation.monitoring.alerts.leave.body",
          stay: "installation.monitoring.alerts.leave.stay",
          confirm: "installation.monitoring.alerts.leave.confirm",
        }}
        count={dirty && !done ? 1 : 0}
        discard={() => undefined}
        path="/installation/monitoring/alerts/@never"
      />
    </InstallationBreadcrumbs>
  );
}
