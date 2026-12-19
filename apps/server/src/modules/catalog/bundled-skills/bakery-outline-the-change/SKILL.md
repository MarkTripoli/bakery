---
name: bakery-outline-the-change
description: Lists the files and parts the change touches, in the order to build them. Use it when a change needs an agreed shape before it is built.
---

# Outline the change

Lists the files and parts the change touches, in the order to build them.

## Inputs

Read `CONTEXT.md` in your step's context directory first. It lists every input
you were given and where each one is. You need:

- the task brief;
- the research or the approved design.

## Steps

1. List the files and parts the change touches.
2. Group them into phases that can each be built and checked on their own.
   Every phase must change at least one file. Never write a phase that only
   verifies, runs checks, or reviews; the checks run after every phase.
3. Order the phases so each one builds on the ones before it.
4. Give each phase its own heading, exactly `## Phase 1: Title`,
   `## Phase 2: Title` and so on, numbered from 1 with no gaps, at most twelve.
5. Under each phase, list its files and how someone can tell it is done.

## Done

Your final answer is the document itself, in Markdown, with nothing before or
after it. The first line is a title; the phases follow.

## Stop and say so

- The change does not fit in twelve phases.
- The inputs disagree with the code.
