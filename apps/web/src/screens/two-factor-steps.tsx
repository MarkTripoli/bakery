import { Panel } from "@/components/page-layout";
import { StepItem, StepList } from "@/components/ui/step-list";
import { useI18n } from "../i18n/I18nProvider.tsx";

export type TwoFactorStep = 1 | 2 | 3;

const STEP_TITLES = {
  1: "auth.settings.twoFactor.steps.confirm",
  2: "auth.settings.twoFactor.steps.scan",
  3: "auth.settings.twoFactor.steps.save",
} as const;

export function TwoFactorSteps(
  { current }: { readonly current: TwoFactorStep },
) {
  const { translate } = useI18n();
  return (
    <Panel>
      <StepList label={translate("auth.settings.twoFactor.steps.label")}>
        {([1, 2, 3] as const).map((step) => {
          const status = step < current
            ? "done"
            : step === current
            ? "running"
            : "upcoming";
          return (
            <StepItem
              key={step}
              number={status === "running" ? step : undefined}
              status={status}
              statusLabel={translate(
                status === "done"
                  ? "auth.settings.twoFactor.steps.done"
                  : status === "running"
                  ? "auth.settings.twoFactor.steps.current"
                  : "auth.settings.twoFactor.steps.upcoming",
              )}
              title={translate(STEP_TITLES[step])}
            />
          );
        })}
      </StepList>
    </Panel>
  );
}
