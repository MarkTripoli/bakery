---
name: bakery-verify-the-build
description: Runs the checks the plan promises against the built change and records what passed and failed. Use it after a change is built and reviewed.
---

# Verify the build

Runs the checks the plan promises against the built change and records what
passed and failed.

## Inputs

Read `CONTEXT.md` in your step's context directory first. It lists every input
you were given and where each one is. You need:

- the task brief;
- the plan that was built.

## Steps

1. List every check the plan promises and every acceptance criterion in the
   brief.
2. Run each one against the built change.
3. Record the command or action, the expected result and what you observed.
4. Mark each as passed, failed or not run, and give the reason for anything not
   run.
5. Do not change the code.

## Done

Your final answer is the document itself, in Markdown, with nothing before or
after it. Start with one line saying whether the change passed.

## Stop and say so

- The built change cannot be checked out or run.
