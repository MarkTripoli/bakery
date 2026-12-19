export const fields = {
  issue: [
    "Description",
    "Execution classification",
    "Dependencies",
    "Checklist",
    "Technical details",
    "Acceptance criteria",
    "Design and UX",
    "Verification and closure",
    "Sources",
  ],
  epic: [
    "Description",
    "Child issues",
    "Acceptance criteria",
    "Dependencies",
    "Sources",
  ],
  pr: [
    "Ticket",
    "Task",
    "Walkthrough",
    "Purpose",
    "Risk",
    "Special things to note",
    "Change outline",
    "Decisions",
    "Evidence",
    "Verification",
  ],
} as const;

export type Kind = keyof typeof fields;
const key = (text: string) =>
  text.trim().toLowerCase().replace(/:$/, "").replace(/\s+@\s+\S+$/, "");
export const VERIFICATION_ITEMS = [
  "backend verified",
  "ui verified",
  "implementation clean",
  "tests cover",
] as const;

const HEAD_LINE = /^\*{0,2}Head:\*{0,2}[ \t]*`?[0-9a-f]{7,40}`?[ \t]*$/i;
const known = new Set(Object.values(fields).flat().map(key));

export function parseDescription(body: string) {
  const sections = new Map<string, string[]>();
  const views = new Set<string>();
  const errors: string[] = [];
  let current = "";
  let fence = "";
  let fenceContent: string[] = [];
  let comment = false;
  let rawEnd: RegExp | null = null;
  for (const raw of body.replace(/\r\n?/g, "\n").split("\n")) {
    if (rawEnd) {
      sections.get(current)?.push(raw);
      if (rawEnd.test(raw)) rawEnd = null;
      continue;
    }
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(raw);
    if (fence) {
      sections.get(current)?.push(raw);
      if (
        marker && marker[1][0] === fence[0] &&
        marker[1].length >= fence.length && !marker[2].trim()
      ) {
        if (!unfinished(fenceContent.join("\n"), true)) views.add(current);
        fence = "";
      } else fenceContent.push(raw);
      continue;
    }
    if (!comment && marker) {
      fence = marker[1];
      fenceContent = [];
      sections.get(current)?.push(raw);
      continue;
    }
    if (!comment) {
      const rawTag = /^ {0,3}<(pre|script|style|textarea)(?:\s|>|$)/i.exec(raw);
      const end = rawTag
        ? new RegExp("</" + rawTag[1] + ">", "i")
        : /^ {0,3}<\?/.test(raw)
        ? /\?>/
        : /^ {0,3}<!\[CDATA\[/.test(raw)
        ? /\]\]>/
        : /^ {0,3}<![A-Z]/.test(raw)
        ? />/
        : /^ {0,3}<\/?[A-Za-z][\w-]*(?:\s|\/?>)/.test(raw)
        ? /^\s*$/
        : null;
      if (end) {
        sections.get(current)?.push(raw);
        if (!end.test(raw)) rawEnd = end;
        continue;
      }
    }
    let line = "";
    for (let offset = 0; offset < raw.length;) {
      if (comment) {
        const end = raw.indexOf("-->", offset);
        if (end < 0) break;
        comment = false;
        offset = end + 3;
      } else if (raw.startsWith("<!--", offset)) {
        comment = true;
        offset += 4;
      } else if (raw[offset] === "`") {
        const delimiter = /^`+/.exec(raw.slice(offset))![0];
        const end = raw.indexOf(delimiter, offset + delimiter.length);
        const next = end < 0
          ? offset + delimiter.length
          : end + delimiter.length;
        line += raw.slice(offset, next);
        offset = next;
      } else line += raw[offset++];
    }
    const metadata =
      /^Ticket:[ \t]*(.*?)\s*\|\s*Task:[ \t]*(.*?)\s*\|\s*Walkthrough:[ \t]*(.*?)\s*$/i
        .exec(line);
    if (metadata) {
      for (
        const [name, value] of [
          ["Ticket", metadata[1]],
          ["Task", metadata[2]],
          ["Walkthrough", metadata[3]],
        ]
      ) {
        const field = key(name);
        if (sections.has(field)) errors.push("Duplicate section: " + field);
        if (!sections.has(field)) sections.set(field, []);
        sections.get(field)!.push(value);
      }
      current = "walkthrough";
      continue;
    }
    if (current === "walkthrough" && HEAD_LINE.test(line)) continue;
    const heading = /^ {0,3}#{2,3}[ \t]+(.+?)[ \t]*#*[ \t]*$/.exec(line);
    const inline = /^\*\*([^*\n]+?):\*\*[ \t]*(.*)$/.exec(line) ??
      /^(Ticket|Task|Walkthrough):[ \t]*(.*)$/i.exec(line);
    if (heading || (inline && known.has(key(inline[1])))) {
      current = key((heading ?? inline)![1]);
      if (sections.has(current) && known.has(current)) {
        errors.push("Duplicate section: " + current);
      }
      if (!sections.has(current)) sections.set(current, []);
      if (inline) sections.get(current)!.push(inline[2]);
    } else {
      sections.get(current)?.push(line);
    }
  }
  if (fence) errors.push("Close the unfinished Markdown code fence.");
  return {
    sections: new Map(
      [...sections].map(([name, lines]) => [name, lines.join("\n").trim()]),
    ),
    errors,
    views,
  };
}

const WALKTHROUGH_VALUE = /^(?:not requested|https:\/\/\S+)$/i;
const QUOTED_STRAY_TEXT_MAX_CHARACTERS = 120;

function walkthroughErrors(walkthrough: string): string[] {
  const [value = "", ...after] = walkthrough.trim().split("\n");
  const stray = after.map((line) => line.trim()).filter((line) => line !== "")
    .join(" ");
  if (WALKTHROUGH_VALUE.test(value.trim()) && stray === "") return [];
  if (!WALKTHROUGH_VALUE.test(value.trim()) || stray === "") {
    return ["Walkthrough must be a URL or explicitly say not requested."];
  }
  const quoted = stray.length > QUOTED_STRAY_TEXT_MAX_CHARACTERS
    ? `${stray.slice(0, QUOTED_STRAY_TEXT_MAX_CHARACTERS)}…`
    : stray;
  return [
    `Walkthrough must be a URL or explicitly say not requested, but it also took the text under the Ticket line: "${quoted}". Put nothing between the "Ticket: … | Walkthrough: …" line and "## Purpose"; move that text into Purpose, with any "Closes #<issue>" line at its end.`,
  ];
}

function unfinished(text: string, literal = false): boolean {
  const plain = (literal ? text : text.replace(/<[^>]*>/g, ""))
    .replace(/[*_`]/g, "").trim();
  return !/[\p{L}\p{N}]/u.test(plain) ||
    /^(?:no response|todo|tbd|fixme|n\/a|not applicable|none|[-.]+)[.! ]*$/i
      .test(plain) ||
    (!literal && /^\{[\s\S]*\}$/.test(plain)) ||
    /^\{\s*(?:Focused diff|Shallow file|Pseudocode,|Use the|Describe |Insert |Replace )[^\n]*\}$/i
      .test(plain) ||
    /^(?:[-*]\s+)?(?:TODO|TBD|FIXME)(?:\s*[:—-].*)?$/im.test(plain) ||
    /^(?:[-*]\s+)?(?:replace|insert|describe|fill in)\s+(?:this|here|the .+ here)\b/i
      .test(plain);
}

function bulletsOf(text: string): string[] {
  return text.match(/^[-*] .+/gm) ?? [];
}

export function withoutFences(text: string): string {
  return text.replace(
    /^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[ \t]*$/gm,
    "",
  );
}

export function prose(text: string): string {
  return text
    .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[ \t]*$/gm, "")
    .replace(/^\s*\|.*$/gm, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/<[^>]*>/g, "");
}

function openingWords(text: string): string {
  return prose(text).replace(/^\s*[-*]\s+/, "").trim().split(/\s+/)
    .slice(0, 8).join(" ");
}

export const ROUTINE_CHECK_WORDS = [
  "fmt",
  "lint",
  "typecheck",
  "type-check",
  "types",
  "deno check",
  "tsc",
] as const;

export function routineCheckPattern(
  words: readonly string[] = ROUTINE_CHECK_WORDS,
): RegExp {
  return new RegExp(
    `(?<![\\w/.-])(?:${words.join("|")})(?![\\w/.-])`,
    "i",
  );
}

export const ROUTINE_CHECK = routineCheckPattern();

export function wordCount(text: string): number {
  return (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’._/-]*/gu) ?? []).length;
}

function outlineViews(text: string): { views: number; lines: number } {
  let views = 0;
  let lines = 0;
  for (
    const block of text.matchAll(
      /^ {0,3}(`{3,}|~{3,})[^\n]*\n([\s\S]*?)^ {0,3}\1[ \t]*$/gm,
    )
  ) {
    const body = block[2].split("\n").filter((line) => line.trim());
    if (body.length) views += 1;
    lines += body.length;
  }
  return { views, lines };
}

export function relatedIssue(body: string): number | null {
  const sections = parseDescription(body).sections;
  const value = sections.get("ticket") ?? sections.get("related issue") ?? "";
  const match =
    /(?:(?:closes|fixes|resolves|refs)\s+)?#([1-9]\d*)\b|github\.com\/[\w.-]+\/[\w.-]+\/issues\/([1-9]\d*)/i
      .exec(value);
  if (!match) return null;
  const number = Number(match[1] ?? match[2]);
  return Number.isSafeInteger(number) ? number : null;
}

export const isPendingVerification = (message: string): boolean =>
  message.startsWith("Verification pending:");

export function staleVerification(body: string, head: string): string[] {
  const lines = (parseDescription(body).sections.get("verification") ?? "")
    .split("\n").filter((line) => /^[-*] /.test(line));
  const now = head.toLowerCase();
  const messages: string[] = [];
  for (const item of VERIFICATION_ITEMS) {
    const line = lines.find((l) =>
      new RegExp(`^[-*] \\[[xX]\\]\\s*${item}\\b`, "i").test(l)
    );
    if (line === undefined) continue;
    const sha = /@\s*([0-9a-f]{7,40})\b/i.exec(line)?.[1]?.toLowerCase();
    if (sha === undefined || !now.startsWith(sha)) {
      messages.push(
        `Verification pending: "${item}" is ticked ${
          sha === undefined ? "with no commit" : "at " + sha.slice(0, 8)
        }, not at the current head ${now.slice(0, 8)}; confirm it again.`,
      );
    }
  }
  return messages;
}

export function splitMessages(
  messages: readonly string[],
): { errors: string[]; pending: string[] } {
  return {
    errors: messages.filter((message) => !isPendingVerification(message)),
    pending: messages.filter(isPendingVerification),
  };
}

export function validateDescription(kind: Kind, body: string): string[] {
  if (typeof body !== "string" || body.length > 65536) {
    return ["Description must be text no longer than 65,536 characters."];
  }
  const { sections, errors, views } = parseDescription(body);
  const order = [...sections.keys()];
  let previous = -1;
  for (const name of fields[kind]) {
    const field = key(name);
    const value = sections.get(field) ?? "";
    const allowedNone =
      (field === "dependencies" || field === "special things to note" ||
        field === "decisions" || field === "evidence") &&
      /^(?:-\s*)?None[.!]?$/i.test(value);
    if (!allowedNone && unfinished(value)) {
      errors.push("Complete section: " + name);
    }
    const position = order.indexOf(field);
    if (position >= 0 && position < previous) {
      errors.push("Use template section order at: " + name);
    }
    previous = Math.max(previous, position);
  }
  if (kind === "issue") {
    const classification = sections.get("execution classification")?.split(
      "\n",
    )[0].trim();
    if (!classification || !/^(AFK|HITL)$/.test(classification)) {
      errors.push("Execution classification must be AFK or HITL.");
    }
    const checklist = sections.get("checklist") ?? "";
    const items = [...checklist.matchAll(/^[-*] \[[ xX]\] (.+)$/gm)];
    if (!items.length || items.some((item) => unfinished(item[1]))) {
      errors.push("Checklist needs concrete Markdown checkbox deliverables.");
    }
    if (
      !/\bgiven\b[\s\S]+\bwhen\b[\s\S]+\bthen\b/i.test(
        sections.get("acceptance criteria") ?? "",
      )
    ) {
      errors.push(
        "Acceptance criteria need observable Given/When/Then scenarios.",
      );
    }
  }
  if (kind !== "pr") {
    const deps = sections.get("dependencies") ?? "";
    if (
      !/^None\b/i.test(deps) &&
      !/(?:#[1-9]\d*|https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/[1-9]\d*)/
        .test(deps)
    ) {
      errors.push(
        "Dependencies must reference prerequisite issues or explicitly say None.",
      );
    }
  } else {
    const ticket = sections.get("ticket") ?? "";
    if (
      !/(?:#[1-9]\d*\b|github\.com\/[\w.-]+\/[\w.-]+\/issues\/[1-9]\d*)/i
        .test(ticket)
    ) {
      errors.push("Ticket must link one owning GitHub issue.");
    }
    if (unfinished(sections.get("task") ?? "")) {
      errors.push("Task must identify the work item or task record.");
    }
    errors.push(...walkthroughErrors(sections.get("walkthrough") ?? ""));
    if (!relatedIssue(body)) {
      errors.push("Ticket must name one owning work item as #number.");
    }
    const notes = sections.get("special things to note") ?? "";
    const bullets = notes.match(/^[-*] .+/gm) ?? [];
    if (bullets.length < 1 || bullets.length > 4) {
      errors.push(
        "Special things to note needs one to four bullets (or - None.).",
      );
    }
    const risk = sections.get("risk") ?? "";
    if (!/^Level:\s*(Low|Medium|High)\s*$/im.test(risk.split("\n")[0] ?? "")) {
      errors.push("Risk must start with Level: Low, Medium or High.");
    }
    const riskBullets = bulletsOf(risk);
    if (riskBullets.length < 1 || riskBullets.length > 3) {
      errors.push("Risk needs one to three bullets.");
    }
    const decisions = sections.get("decisions") ?? "";
    const decisionBullets = bulletsOf(decisions);
    if (
      !/^(?:-\s*)?None[.!]?$/i.test(decisions) &&
      (decisionBullets.length < 1 || decisionBullets.length > 3)
    ) {
      errors.push("Decisions needs one to three bullets (or - None.).");
    }
    const evidence = sections.get("evidence") ?? "";
    const routineCheck = ROUTINE_CHECK
      .exec(
        prose(evidence) + " " +
          evidence.split("\n").filter((l) => /^\s*\|/.test(l)).join(" "),
      );
    if (routineCheck) {
      errors.push(
        `Evidence: drop routine checks (fmt, lint, typecheck); CI shows them. Show UI evidence and new tests. Found "${
          routineCheck[0]
        }".`,
      );
    }
    const items = (evidence.match(/^[-*] .+/gm) ?? []).length +
      evidence.split("\n").filter((line) =>
        /^\s*\|/.test(line) && !/^\s*\|[\s|:-]*\|?\s*$/.test(line)
      ).length;
    if (items > 9) {
      errors.push("Evidence: at most eight items.");
    }
    const verification = sections.get("verification") ?? "";
    const required = VERIFICATION_ITEMS;
    const lines = verification.split("\n").filter((line) =>
      /^[-*] /.test(line)
    );
    for (const item of required) {
      const label = new RegExp(`^[-*] \\[.\\]\\s*${item}\\b`, "i");
      const matches = lines.filter((l) => label.test(l));
      if (matches.length === 0) {
        errors.push(`Verification: missing the "${item}" item.`);
        continue;
      }
      if (matches.length > 1) {
        errors.push(
          `Verification: "${item}" appears on ${matches.length} lines; keep exactly one.`,
        );
        continue;
      }
      const line = matches[0];
      const ticked = /^[-*] \[[xX]\]/.test(line);
      const na = /\bN\/A:\s*\S/.test(line);
      if (ticked && na) {
        errors.push(
          `Verification: "${item}" is both ticked and marked N/A; keep one.`,
        );
      } else if (
        na &&
        /\bN\/A:[^\n]*\b(?:not yet|pending|in progress|awaiting|waiting|to be (?:reviewed|run|done)|tbd|todo|later)\b/i
          .test(line)
      ) {
        errors.push(
          `Verification pending: "${item}" says N/A but means not done yet; N/A is only for items that don't apply.`,
        );
      } else if (!ticked && !na) {
        errors.push(
          `Verification pending: "${item}" is not ticked or marked N/A: <reason>.`,
        );
      } else if (ticked) {
        const claim = line.replace(/^[-*] \[[xX]\]\s*/, "")
          .replace(new RegExp(`^${item}\\b`, "i"), "")
          .replace(/^\s*\([^)]*\)/, "")
          .replace(/^\s*@\s*[0-9a-f]{7,40}\b/i, "")
          .replace(/^[\s:,-]*/, "")
          .trim();
        if (!/\S/.test(claim)) {
          errors.push(
            `Verification: "${item}" is ticked with no claim; say what was verified.`,
          );
        }
      }
    }
    const limits: [string, number, number][] = [
      ["purpose", 40, 0],
      ["risk", 0, 25],
      ["special things to note", 0, 25],
      ["change outline", 40, 0],
      ["decisions", 0, 30],
      ["evidence", 60, 0],
    ];
    for (const [name, words, perBullet] of limits) {
      const value = sections.get(name) ?? "";
      const sectionWords = wordCount(prose(value));
      if (words && sectionWords > words) {
        errors.push(
          `Too long: ${name} prose must be at most ${words} words; it has ${sectionWords}.`,
        );
      }
      if (!perBullet) continue;
      bulletsOf(value).forEach((bullet, index) => {
        const bulletWords = wordCount(prose(bullet));
        if (bulletWords <= perBullet) return;
        errors.push(
          `Too long: each ${name} bullet must be at most ${perBullet} words; bullet ${
            index + 1
          } has ${bulletWords}: "${openingWords(bullet)}…".`,
        );
      });
    }
    const outlineView = outlineViews(sections.get("change outline") ?? "");
    if (outlineView.lines > 80) {
      errors.push(
        `Too long: change outline views must be at most 80 lines in all (${outlineView.lines}).`,
      );
    }
    if (outlineView.views > 3) {
      errors.push(
        `Too many views: change outline takes at most three (${outlineView.views}).`,
      );
    }
    const images = (body.match(/!\[[^\]]*\]\([^)]*\)/g) ?? []).length;
    if (images > 4) {
      errors.push(
        "Too many screenshots: at most four; link the rest as one folder.",
      );
    }
    const total = [...sections].filter(([name]) =>
      !["ticket", "task", "walkthrough", "verification"].includes(name)
    ).reduce((sum, [, value]) => sum + wordCount(prose(value)), 0);
    if (total > 300) {
      errors.push(
        `Too long: ${total} words of prose; the whole description must be at most 300.`,
      );
    }
    const outline = sections.get("change outline") ?? "";
    const hasView = views.has("change outline");
    const explained = /^No structural change:\s+\S.{15,}$/im.test(outline);
    if (!hasView && !explained) {
      errors.push(
        "Change outline needs a focused show-me code/diagram view or a concrete No structural change: explanation.",
      );
    }
  }
  return [...new Set(errors)];
}

export function validateReview(body: string): string[] {
  const errors: string[] = [];
  const text = body.replace(/\r\n?/g, "\n").replace(/<!--[\s\S]*?-->/g, "")
    .trim();
  if (
    !/^\*{0,2}Verdict:\*{0,2}\s*(Approve|Changes requested|Blocked)\b/im.test(
      text.split("\n")[0] ?? "",
    )
  ) {
    errors.push(
      "First line must be Verdict: Approve, Changes requested or Blocked.",
    );
  }
  if (!/^\*{0,2}Head:\*{0,2}\s*`?[0-9a-f]{7,40}`?/im.test(text)) {
    errors.push("Name the head commit reviewed: Head: <sha>.");
  }
  const findings = withoutFences(text).match(/^[-*] .+/gm) ?? [];
  if (findings.length > 5) {
    errors.push("At most five findings; merge or drop the minor ones.");
  }
  for (const finding of findings) {
    if (!/^[-*] \*{0,2}\[?(High|Medium|Low)\]?\*{0,2}/i.test(finding)) {
      errors.push(
        "Start each finding with its severity: [High], [Medium] or [Low].",
      );
      break;
    }
  }
  if (findings.some((finding) => wordCount(prose(finding)) > 25)) {
    errors.push("Too long: each finding must be at most 25 words.");
  }
  const total = wordCount(prose(text));
  if (total > 150) {
    errors.push(
      `Too long: ${total} words of prose; a verdict must be at most 150.`,
    );
  }
  return [...new Set(errors)];
}
