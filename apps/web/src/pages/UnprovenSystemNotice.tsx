import type { Translator } from "@bakery/i18n";
import {
  hasSetupSteps,
  isSupportedSystem,
  processorLabel,
} from "./machine-systems.ts";

export function isUnprovenWithSteps(os: string, architecture: string): boolean {
  return hasSetupSteps(os) && !isSupportedSystem(os, architecture);
}

export function UnprovenSystemNotice(
  { os, architecture, translate }: {
    os: string;
    architecture: string;
    translate: Translator;
  },
) {
  return (
    <p
      className="text-sm text-foreground"
      id="machine-unproven-system"
      role="status"
    >
      {translate("machines.wizard.unproven" as never, {
        system: translate(`machines.os.${os}` as never),
        processor: processorLabel(os, architecture),
      })}
    </p>
  );
}
