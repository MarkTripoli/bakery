import { highlightSpecialChars } from "@codemirror/view";
import { INVISIBLE_CHARACTER, markLabel } from "@/lib/code-diff";

export function codeMarks() {
  return highlightSpecialChars({
    specialChars: INVISIBLE_CHARACTER,
    render: (code, description) => {
      const mark = document.createElement("span");
      const label = markLabel(String.fromCodePoint(code));
      mark.className =
        "ui-invisible-mark whitespace-nowrap rounded-sm border border-border bg-amber-500/15 px-1 not-italic text-foreground";
      mark.dataset.mark = "";
      mark.textContent = label;
      mark.title = description ?? label;
      mark.setAttribute("aria-label", description ?? label);
      return mark;
    },
  });
}
