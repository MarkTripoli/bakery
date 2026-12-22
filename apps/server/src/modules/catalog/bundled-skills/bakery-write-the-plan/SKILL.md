---
name: bakery-write-the-plan
description: Splits the change into phases, each with the checks that prove it is done. Use it when a change is about to be built.
---

# Write the plan

Splits the change into phases, each with the checks that prove it is done.

## Inputs

Read `CONTEXT.md` in your step's context directory first. It lists every input
you were given and where each one is. You need:

- the task brief;
- the outline, design or requirements you were given.

## Steps

1. Read every input before writing.
2. Split the change into phases that can each be built, checked and reviewed on
   their own.
3. Give each phase its own heading, exactly `## Phase 1: Title`,
   `## Phase 2: Title` and so on, numbered from 1 with no gaps, at most twelve.
4. Under each phase, write its goal, the edits by file, and the checks that
   prove it is done, each as a command or an observable result.
5. Make the checks cover every acceptance criterion in the brief.
6. Treat the whole task description as the request, including notes added after
   the first text, and follow every instruction in it, such as style rules. If
   the plan leaves out any part of the description, add a section headed
   `## Set aside` before the phases that quotes or names each part set aside and
   gives the reason. If nothing is set aside, say so in one line.
7. Open every file the person attached to the task, such as design images and
   reference documents; `CONTEXT.md` lists them as attachment slots. Read every
   file of an attached folder. If anything was attached, add a section headed
   `## References` before the phases that names each attached file you used and
   what you took from it. If nothing was attached, leave that section out.
8. Publish the pull request body without asking, confirming or pausing for the
   user. No step may wait for the user before the body is published.

## Done

Your final answer is the document itself, in Markdown, with nothing before or
after it. Start with the end state the plan reaches; the phases follow.

## Stop and say so

- An acceptance criterion cannot be checked.
- The change does not fit in twelve phases.
