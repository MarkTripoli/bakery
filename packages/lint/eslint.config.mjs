import js from "@eslint/js";
import tsPlugin from "@typescript-eslint/eslint-plugin";
import tsParser from "@typescript-eslint/parser";
import plugin, {
  contractQualityRules,
  pluginName,
} from "./src/eslint-plugin.ts";

const sourceFiles = ["**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}"];

const noAwaitAfterTest = {
  meta: { type: "problem", schema: [] },
  create(context) {
    let importsNodeTest = false;
    let registered = false;
    const report = (node) => {
      if (!importsNodeTest || !registered) return;
      context.report({
        node,
        message:
          "The lane exits once the tests it knows of finish, so a test registered after this await never runs. Move the await above the first test.",
      });
    };
    const register = () => {
      registered = true;
    };
    return {
      'ImportDeclaration[source.value="node:test"]'() {
        importsNodeTest = true;
      },
      "CallExpression[callee.name=/^(test|nodeTest|it|describe)$/]": register,
      "CallExpression[callee.object.name=/^(test|nodeTest|it|describe)$/]":
        register,
      "AwaitExpression:not(:function AwaitExpression)": report,
      "ForOfStatement[await=true]:not(:function ForOfStatement)": report,
    };
  },
};

export default [
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/.generated/**",
      "apps/web/public/theme-bootstrap.js",
      "apps/desktop/web/foundations/**",
      "apps/desktop/web/fonts/**",
      "docs/technical-design/redesign-mocks/site/**",
      "docs/technical-design/workflow-builder-mocks/site/**",
      "docs/technical-design/workflow-builder-mocks/source/**",
    ],
  },
  {
    files: sourceFiles,
    languageOptions: {
      parser: tsParser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    linterOptions: {
      noInlineConfig: true,
      reportUnusedDisableDirectives: "off",
    },
    plugins: {
      [pluginName]: plugin,
      "@typescript-eslint": tsPlugin,
      "node-tests": { rules: { "no-await-after-test": noAwaitAfterTest } },
    },
    rules: {
      ...js.configs.recommended.rules,
      ...tsPlugin.configs["eslint-recommended"].overrides[0].rules,
      ...tsPlugin.configs.recommended.rules,
      "no-eval": ["error", { allowIndirect: true }],
      "no-var": "error",
      "prefer-const": "error",
      "require-await": "error",
      "no-undef": "off",
      "no-empty-pattern": ["error", { allowObjectPatternsAsParameters: true }],
      "no-useless-escape": "off",
      "no-unexpected-multiline": "off",
      "no-irregular-whitespace": [
        "error",
        { skipRegExps: true, skipStrings: true, skipTemplates: true },
      ],
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
          destructuredArrayIgnorePattern: "^_",
        },
      ],
      ...contractQualityRules,
      "node-tests/no-await-after-test": "error",
    },
  },
  {
    files: [
      "tests/**",
      "apps/*/tests/**",
      "packages/*/tests/**",
      "apps/**/*.test.*",
      "packages/**/*.test.*",
    ],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "CallExpression[callee.name=/^(assert|expect)$/][arguments.0.type='Literal'][arguments.0.value=true]",
          message:
            "This check can never fail. Assert the value the test is about, or delete the line.",
        },
      ],
    },
  },
  {
    files: ["apps/web/tests/**"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "CallExpression[callee.name=/^(assert|expect)$/][arguments.0.type='Literal'][arguments.0.value=true]",
          message:
            "This check can never fail. Assert the value the test is about, or delete the line.",
        },
        {
          selector: "CallExpression[callee.property.name='waitForTimeout']",
          message:
            "A fixed sleep passes whether the app is slow or broken. Wait for the event (web-first assertion, waitForResponse, expect.poll) or drive time with page.clock.",
        },
      ],
    },
  },
  {
    files: ["apps/desktop/src-tauri/src/probe.js"],
    rules: { "no-eval": "off" },
  },
  {
    files: [
      "apps/web/tests/helpers/page-health.ts",
      "tests/integration/notification-producers_test.ts",
      "tests/unit/mentions-state_test.ts",
      "tests/unit/web-task-timeline_test.ts",
    ],
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
  {
    files: [
      "apps/web/src/pages/projects/project-state.ts",
      "apps/worker/src/plugin-job-code.ts",
      "packages/contracts/src/library-packages.ts",
    ],
    rules: { "no-control-regex": "off" },
  },
  {
    files: [
      "tests/helpers/review-repair/decision-cases.ts",
      "tests/helpers/review-repair/independence-cases.ts",
      "tests/unit/implement-the-bounded-workflow-compiler-and-typed-expression-grammar_test.ts",
      "tests/unit/workflow-interpreter-state-boundary_test.ts",
    ],
    rules: { "no-sparse-arrays": "off" },
  },
  {
    files: ["tests/unit/bounded-telemetry-export_test.ts"],
    rules: { "require-await": "off" },
  },
];
