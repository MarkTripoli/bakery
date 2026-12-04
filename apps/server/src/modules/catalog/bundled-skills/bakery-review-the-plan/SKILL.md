---
name: bakery-review-the-plan
description: Reads the plan against the task and lists what is missing, wrong or risky. Use it before a plan is approved or built.
---

# Review the plan

Reads the plan against the task and lists what is missing, wrong or risky.

## Inputs

Read `CONTEXT.md` in your step's context directory first. It lists every input
you were given and where each one is. You need:

- the task brief or requirements;
- the plan or outline under review.

## Steps

1. Read the task first, then the plan.
2. Check that every acceptance criterion is covered by a phase and a check.
3. Check the file paths and claims against the code.
4. List what is missing, wrong or risky, each with the phase it belongs to.
5. Mark each finding as blocking or not, and say what would resolve it.

## Done

Your final answer is the document itself, in Markdown, with nothing before or
after it. Start with one line saying whether the plan can be built as written.

## Stop and say so

- The plan or the task is missing from your inputs.
