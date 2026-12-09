import { highlightSpecialChars } from "@codemirror/view";
import { INVISIBLE_CHARACTER, markLabel } from "./code-diff.ts";

export function codeMarks() {
  return highlightSpecialChars({
    specialChars: INVISIBLE_CHARACTER,
    render: (code, description) => {
      const mark = document.createElement("span");
      const label = markLabel(String.fromCodePoint(code));
      mark.className = "ui-invisible-mark";
      mark.dataset.mark = "";
      mark.textContent = label;
      mark.title = description ?? label;
      mark.setAttribute("aria-label", description ?? label);
      return mark;
    },
  });
}
