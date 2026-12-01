import type { Translator } from "@bakery/i18n";
import * as UI from "@bakery/ui";
import { ADD_NAME_MAX, type AddAnswers, addProblems } from "./machine-add.ts";

export function MachineSettingsFields(
  { answers, nameRefused = false, onChange, showProblems, translate }: {
    answers: AddAnswers;
    nameRefused?: boolean;
    onChange: (next: AddAnswers) => void;
    showProblems: boolean;
    translate: Translator;
  },
) {
  const problems = showProblems ? addProblems(answers) : [];
  return (
    <UI.Stack gap="standard">
      <UI.Field
        label={translate("machines.wizard.name" as never)}
        htmlFor="machine-add-name"
        hint={translate("machines.add.nameHint" as never)}
        error={problems.includes("nameTooLong")
          ? translate("machines.wizard.nameTooLong" as never, {
            max: ADD_NAME_MAX,
          })
          : nameRefused
          ? translate("machines.wizard.nameBlank" as never)
          : undefined}
      >
        <UI.TextInput
          id="machine-add-name"
          name="name"
          type="text"
          autoComplete="off"
          invalid={problems.includes("nameTooLong") || nameRefused}
          value={answers.name}
          onChange={(name) => onChange({ ...answers, name })}
        />
      </UI.Field>
      <UI.Field
        label={translate("machines.wizard.slots" as never)}
        htmlFor="machine-add-slots"
        hint={translate("machines.wizard.slotsHint" as never)}
        error={problems.includes("slotsInvalid")
          ? translate("machines.wizard.slotsInvalid" as never)
          : undefined}
        required
      >
        <UI.TextInput
          id="machine-add-slots"
          name="slots"
          type="number"
          autoComplete="off"
          inputMode="numeric"
          min={1}
          max={100}
          invalid={problems.includes("slotsInvalid")}
          value={answers.slots}
          onChange={(slots) => onChange({ ...answers, slots })}
        />
      </UI.Field>
      <UI.Text variant="muted">
        {translate("machines.add.finds" as never)}
      </UI.Text>
    </UI.Stack>
  );
}
