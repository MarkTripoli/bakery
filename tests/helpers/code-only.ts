const REGEX_PRECEDERS = new Set("(,=:[!&|?{};+-*%<>~^");
const REGEX_AFTER_WORD =
  /(?:^|[^\w$.])(?:return|typeof|case|of|in|void|delete|throw|yield|await|else|do)\s*$/;
function blanked(text: string): string {
  return text.replace(/[^\n]/g, " ");
}

export function codeOnly(source: string): string {
  const out: string[] = [];
  const resumeAt: number[] = [];
  let braces = 0;
  let inTemplate = false;
  let previous = "";
  let index = 0;
  const emit = (text: string) => out.push(text);
  while (index < source.length) {
    const character = source[index]!;
    const next = source[index + 1];
    if (inTemplate) {
      if (character === "\\") {
        emit(blanked(source.slice(index, index + 2)));
        index += 2;
      } else if (character === "`") {
        emit(" ");
        inTemplate = false;
        previous = '"';
        index += 1;
      } else if (character === "$" && next === "{") {
        emit("  ");
        resumeAt.push(braces);
        inTemplate = false;
        previous = "{";
        index += 2;
      } else {
        emit(blanked(character));
        index += 1;
      }
      continue;
    }
    if (character === "/" && next === "/") {
      const end = source.indexOf("\n", index);
      const stop = end === -1 ? source.length : end;
      emit(blanked(source.slice(index, stop)));
      index = stop;
      continue;
    }
    if (character === "/" && next === "*") {
      const end = source.indexOf("*/", index + 2);
      const stop = end === -1 ? source.length : end + 2;
      emit(blanked(source.slice(index, stop)));
      index = stop;
      continue;
    }
    if (character === '"' || character === "'") {
      let stop = index + 1;
      while (
        stop < source.length && source[stop] !== character &&
        source[stop] !== "\n"
      ) stop += source[stop] === "\\" ? 2 : 1;
      emit(blanked(source.slice(index, stop + 1)));
      index = stop + 1;
      previous = '"';
      continue;
    }
    if (character === "`") {
      emit(" ");
      inTemplate = true;
      index += 1;
      continue;
    }
    if (character === "/") {
      const tail = out.slice(-24).join("");
      const startsRegex = previous === "" || REGEX_PRECEDERS.has(previous) ||
        REGEX_AFTER_WORD.test(tail);
      if (startsRegex) {
        let stop = index + 1;
        let inClass = false;
        while (stop < source.length && source[stop] !== "\n") {
          const current = source[stop];
          if (current === "\\") stop += 1;
          else if (current === "[") inClass = true;
          else if (current === "]") inClass = false;
          else if (current === "/" && !inClass) break;
          stop += 1;
        }
        if (source[stop] === "/") {
          emit(blanked(source.slice(index, stop + 1)));
          index = stop + 1;
          previous = '"';
          continue;
        }
      }
    }
    if (character === "{") braces += 1;
    if (character === "}") {
      if (resumeAt.length > 0 && resumeAt.at(-1) === braces) {
        resumeAt.pop();
        inTemplate = true;
        emit(" ");
        index += 1;
        continue;
      }
      braces -= 1;
    }
    emit(character);
    if (!/\s/.test(character)) previous = character;
    index += 1;
  }
  return out.join("");
}
