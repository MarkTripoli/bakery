import type { MessageKey } from "@bakery/i18n";
import {
  checkSkillMd,
  joinAllowedTools,
  SKILL_MD_RULE_CODES,
  validSkillName,
  writeSkillMdField,
} from "@bakery/contracts/skill-md-rules";
import type { DraftProblem, Said } from "./skill-draft-state.ts";
import type { Words } from "./skills-state.ts";

const NAME_CODES: ReadonlySet<string> = new Set([
  "name_missing",
  "name_invalid",
  "name_too_long",
  "name_reserved",
  "name_folder",
]);
const DESCRIPTION_CODES: ReadonlySet<string> = new Set([
  "description_missing",
  "description_too_long",
]);
const SEVERITY_RANK = { error: 0, warning: 1, todo: 2 } as const;

export type ProblemField = "name" | "description";

export function problemField(problem: DraftProblem): ProblemField | null {
  if (NAME_CODES.has(problem.code)) return "name";
  return DESCRIPTION_CODES.has(problem.code) ? "description" : null;
}

export function liveProblems(
  entryPath: string,
  text: string,
  folder: string | null,
): readonly DraftProblem[] {
  return checkSkillMd(text, { fileName: entryPath, folder }).map((problem) => ({
    file: entryPath,
    line: problem.line,
    column: problem.column,
    severity: problem.severity,
    params: problem.params,
    code: problem.code,
    message: problem.message.replace(/^Column \d+: /, ""),
    missingPath: null,
  }));
}

export function licenceProblems(licence: string): readonly DraftProblem[] {
  return licence.trim() === "" ? [MISSING_LICENCE] : [];
}

const MISSING_LICENCE: DraftProblem = {
  file: null,
  line: null,
  column: null,
  severity: "error",
  params: {},
  code: "license",
  message: "Add a licence.",
  missingPath: null,
};

export function shownProblems(
  live: readonly DraftProblem[],
  checked: readonly DraftProblem[] | null,
  entryPath: string,
): readonly DraftProblem[] {
  const localCodes = new Set(
    live.filter((problem) => problem.file === null).map((problem) =>
      problem.code
    ),
  );
  const server = (checked ?? []).filter((problem) =>
    !(problem.file === entryPath && SKILL_MD_RULE_CODES.has(problem.code)) &&
    !(problem.file === null && localCodes.has(problem.code))
  );
  return [...live, ...server].map((problem, index) => ({ problem, index }))
    .sort((a, b) =>
      SEVERITY_RANK[a.problem.severity] - SEVERITY_RANK[b.problem.severity] ||
      a.index - b.index
    ).map(({ problem }) => problem);
}

function said(key: string, values: Words["values"] = {}): Words {
  return { key: key as MessageKey, values };
}

export function sentenceWords(problem: DraftProblem): Said {
  if (
    !(SKILL_MD_RULE_CODES.has(problem.code) ||
      problem.code === "reference_chain") ||
    problem.code === "front_matter_yaml"
  ) {
    return problem.message;
  }
  if (problem.code === "front_matter_too_long") return problem.message;
  const values = {
    ...problem.params,
    field: String(problem.params.field ?? ""),
  };
  return said("library.skills.editor.problems.code." + problem.code, values);
}

export function whereWords(problem: DraftProblem, file: string): Words {
  const field = problemField(problem);
  const line = problem.line ?? 1;
  if (field !== null) {
    return said("library.skills.editor.problems.where." + field, {
      file,
      line,
    });
  }
  return problem.column === null
    ? said("library.skills.editor.problems.where.line", { file, line })
    : said("library.skills.editor.problems.where.column", {
      file,
      line,
      column: problem.column,
    });
}

export type NextStep = {
  readonly words: Words;
  readonly problem: DraftProblem;
};

export type SkillStatus = {
  readonly tone: "danger" | "warning" | "success";
  readonly lead: Words;
  readonly next: NextStep | null;
};

function nextStep(problem: DraftProblem): NextStep {
  if (problem.severity === "todo") {
    return {
      problem,
      words: said("library.skills.editor.next.section", {
        section: String(problem.params.section ?? ""),
      }),
    };
  }
  if (problem.code === "license") {
    return { problem, words: said("library.skills.editor.next.licence") };
  }
  if (problem.code === "description_missing") {
    return { problem, words: said("library.skills.editor.next.description") };
  }
  if (NAME_CODES.has(problem.code)) {
    return { problem, words: said("library.skills.editor.next.name") };
  }
  return {
    problem,
    words: said("library.skills.editor.next.line", { line: problem.line ?? 1 }),
  };
}

export function skillStatus(problems: readonly DraftProblem[]): SkillStatus {
  const errors = problems.filter((problem) => problem.severity === "error");
  const warnings = problems.filter((problem) => problem.severity === "warning");
  const todo = problems.find((problem) => problem.severity === "todo");
  if (errors.length > 0) {
    return {
      tone: "danger",
      lead: said("library.skills.editor.status.fix", { count: errors.length }),
      next: nextStep(errors[0]),
    };
  }
  if (todo !== undefined) {
    return {
      tone: "warning",
      lead: said("library.skills.editor.status.left"),
      next: nextStep(todo),
    };
  }
  return warnings.length > 0
    ? {
      tone: "warning",
      lead: said("library.skills.editor.status.warnings", {
        count: warnings.length,
      }),
      next: null,
    }
    : {
      tone: "success",
      lead: said("library.skills.editor.status.ready"),
      next: null,
    };
}

export type Fix = {
  readonly label: Words;
  readonly change: (text: string) => string;
};

export function fixFor(problem: DraftProblem, skillName: string): Fix | null {
  const use = (name: string): Fix => ({
    label: said("library.skills.editor.fix.useName", { name }),
    change: (text) => writeSkillMdField(text, "name", name),
  });
  switch (problem.code) {
    case "front_matter_missing":
      return {
        label: said("library.skills.editor.fix.addFrontMatter"),
        change: (text) =>
          writeSkillMdField(text, "name", validSkillName(skillName) ?? ""),
      };
    case "name_missing": {
      const name = validSkillName(skillName);
      return name === null ? null : use(name);
    }
    case "name_invalid": {
      const suggestion = String(problem.params.suggestion ?? "");
      return suggestion === "" ? null : use(suggestion);
    }
    case "name_folder":
      return use(String(problem.params.folder ?? ""));
    case "allowed_tools_list":
      return {
        label: said("library.skills.editor.fix.joinTools"),
        change: joinAllowedTools,
      };
    default:
      return null;
  }
}
