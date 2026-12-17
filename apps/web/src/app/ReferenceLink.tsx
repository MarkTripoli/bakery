import { Reference, type ReferenceProps } from "../components/reference.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";

const KIND_WORD = {
  commit: "core.reference.kind.commit",
  release: "core.reference.kind.release",
  pullRequest: "core.reference.kind.pullRequest",
  issue: "core.reference.kind.issue",
  task: "core.reference.kind.task",
  run: "core.reference.kind.run",
  machine: "core.reference.kind.machine",
  person: "core.reference.kind.person",
} as const;

export function ReferenceLink(
  props: Omit<ReferenceProps, "labels">,
) {
  const { translate } = useI18n();
  return (
    <Reference
      {...props}
      labels={{
        kind: translate(KIND_WORD[props.kind]),
        copy: translate("core.reference.copy"),
        copied: translate("core.reference.copied"),
        copyFailed: translate("core.reference.copyFailed"),
        close: translate("core.reference.close"),
        opensNewTab: translate("core.reference.opensNewTab"),
        ...(props.external === true
          ? { destination: translate("core.reference.opensOutside") }
          : {}),
      }}
    />
  );
}
