---
name: bakery-authoring
description: Write a Bakery skill an agent can follow without asking questions.
---

# Writing a Bakery skill

A skill is a short set of instructions an agent reads before it does one kind of
work. Write it so a new teammate could follow it with no one to ask.

## What to put in it

- **Purpose.** One sentence: what the work is and when to use this skill.
- **Inputs.** What the agent is given and what it must check is present.
- **Steps.** Numbered, in order, each one small enough to be done or not done.
- **Done.** How the agent knows it has finished, and what it hands back.
- **Stop and ask.** The cases where the agent must stop instead of guessing.

## The two front matter fields

Every SKILL.md starts with a block between two `---` lines. Two fields are
required.

- **name.** One to 64 characters: lowercase letters, numbers and hyphens, with
  no hyphen at the start, at the end or doubled, such as `release-notes`. Keep
  `anthropic` and `claude` out of it.
- **description.** One to 1,024 characters. Say what the skill does and when an
  agent should use it. Agents read only this to decide whether to open the
  skill.

Other standard fields are `license`, `compatibility`, `metadata` and
`allowed-tools`. Unknown fields are warned about, not blocked.

## How to write it

- Use plain words and short sentences. Name things the way the team does.
- Say what to do, not what to avoid. Give one example where a rule is easy to
  misread.
- Keep one skill to one job. Split a skill that has two purposes.
- Link other files in this skill by their path (for example `checklist.md`) so
  they travel with it. Do not link to places the agent cannot open.

## Before you publish

1. Fix every problem the editor lists. Warnings explain portability and do not
   block publishing.
2. Read it once as the agent would, from the first line, with nothing else open.
3. Publish. The version is fixed from then on; to change it, publish the next
   one.

This skill comes with Bakery and cannot be changed. Make a copy to adapt it.
