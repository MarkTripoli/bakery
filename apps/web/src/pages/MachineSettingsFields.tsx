import type { Translator } from "@bakery/i18n";
import { fieldDescription, FormField } from "@/components/form-field";
import { Input } from "@/components/ui/input";
import { ADD_NAME_MAX, type AddAnswers, addProblems } from "./machine-add.ts";

export function MachineSettingsFields(
  { answers, nameRefusal, onChange, showProblems, translate }: {
    answers: AddAnswers;
    nameRefusal?: string | undefined;
    onChange: (next: AddAnswers) => void;
    showProblems: boolean;
    translate: Translator;
  },
) {
  const problems = showProblems ? addProblems(answers) : [];
  return (
    <div className="flex flex-col gap-4">
      <FormField
        label={translate("machines.wizard.name" as never)}
        htmlFor="machine-add-name"
        hint={translate("machines.add.nameHint" as never)}
        error={problems.includes("nameTooLong")
          ? translate("machines.wizard.nameTooLong" as never, {
            max: ADD_NAME_MAX,
          })
          : nameRefusal}
      >
        <Input
          id="machine-add-name"
          name="name"
          type="text"
          autoComplete="off"
          aria-invalid={problems.includes("nameTooLong") ||
            nameRefusal !== undefined}
          aria-describedby={fieldDescription(
            "machine-add-name",
            problems.includes("nameTooLong") || nameRefusal !== undefined,
            true,
          )}
          value={answers.name}
          onChange={(event) =>
            onChange({ ...answers, name: event.target.value })}
        />
      </FormField>
      <FormField
        label={translate("machines.add.slots" as never)}
        htmlFor="machine-add-slots"
        hint={translate("machines.add.slotsHint" as never)}
        error={problems.includes("slotsInvalid")
          ? translate("machines.wizard.slotsInvalid" as never)
          : undefined}
      >
        <Input
          id="machine-add-slots"
          name="slots"
          type="number"
          autoComplete="off"
          inputMode="numeric"
          min={1}
          max={100}
          aria-invalid={problems.includes("slotsInvalid")}
          aria-describedby={fieldDescription(
            "machine-add-slots",
            problems.includes("slotsInvalid"),
            true,
          )}
          value={answers.slots}
          onChange={(event) =>
            onChange({ ...answers, slots: event.target.value })}
        />
      </FormField>
    </div>
  );
}
