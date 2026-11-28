export const markdownLabels = {
  htmlAsText: "HTML is shown as text. It never runs.",
  image: (name: string) => `Image: ${name}`,
  code: "Code",
};

export const markdownGuide = [
  "## Review a change",
  "1. Read the diff",
  "   - every new file",
  "   - the tests",
  "2. Run the checks",
  "",
  "   ```bash",
  "   pnpm test --filter web -- --project=desktop --project=mobile --workers=2 --reporter=line",
  "   ```",
  "",
  "> Say what is wrong and show the evidence.",
  "",
  "<script>globalThis.markdownExecuted = true</script>",
  "",
  "![Build status](https://example.com/badge.svg) and [a script](javascript:alert(1))",
].join("\n");
