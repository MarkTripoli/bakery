---
name: bakery-list-research-questions
description: Writes the questions the research must answer about the code, without suggesting a change. Use it before researching a change.
---

# List the research questions

Writes the questions the research must answer about the code, without suggesting
a change.

## Inputs

Read `CONTEXT.md` in your step's context directory first. It lists every input
you were given and where each one is. You need:

- the task brief.

## Steps

1. Read the brief and note what the change is about.
2. Look through the code far enough to know which areas matter.
3. Write at most fifteen questions about how the code works today.
4. For each question, say which area of the code should answer it.
5. Remove any question that names a solution or describes the change.

## Done

Your final answer is the document itself, in Markdown, with nothing before or
after it. Number the questions.

## Stop and say so

- The brief does not say what is wanted.
