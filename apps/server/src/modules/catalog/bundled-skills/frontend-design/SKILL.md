---
name: frontend-design
description: Designs a product screen or page and hands back a written spec plus rendered HTML mocks in light, dark and phone sizes. Use it on a design step that may write files and render mocks.
---

# Design the front end

Turns a request for a screen, page or flow into a design a person can approve:
a written spec and mocks they can look at.

## Inputs

Read `CONTEXT.md` in your step's context directory first. It lists every input
you were given and where each one is. Open every attached image and reference
before you decide anything.

## Decide first

Before you draw anything, write down in a few lines:

- the purpose: what the person using the screen came to do;
- the audience: who they are and what they already know;
- the tone: how the screen should feel, in three words or fewer.

Every later choice must serve these. If the inputs do not tell you, say what you
assumed.

## Choose the system

1. Pick one type scale with a clear step between sizes, and say each size and
   where it is used. Use no size outside it.
2. Pick one spacing rhythm, such as a 4 px base, and keep every gap, padding and
   margin on it.
3. Design a light theme and a dark theme together. Check contrast in both; text
   must stay readable and focus must stay visible.
4. For a product screen, use the product's design system: Tailwind utility
   classes and shadcn components (Button, Card, Input, Dialog, Table, Badge,
   Alert and the rest). Name the component for each part. Invent a new one
   only when none fits, and say why.

## Write every state

For each part of the screen, write the exact words a person sees, and draw:

- empty: nothing here yet, and what to do about it;
- loading: what shows while it waits;
- error: what went wrong and how to recover;
- disabled: why an action is unavailable.

Use real words, never placeholder text.

## Avoid the generic

Do not reach for a templated look: no stock hero with a gradient blob, no grid
of three identical cards with icons, no decoration that says nothing. Each
element must earn its place by helping the purpose you wrote down.

## Build the mocks

1. Write each mock as one self-contained HTML file in `out/`, such as
   `out/settings.html`. `out/` is the folder whose absolute path your prompt
   names, and it may lie outside your current directory, so write, render and
   read its files by that absolute path, never by a relative `out/` path.
   Put all styles inline or in a `<style>` block. Load
   nothing from the network: no web fonts, scripts or images from a URL.
2. Support both themes in one file with `prefers-color-scheme`.
3. Render each mock three times with the render tool: 1440x900 light,
   1440x900 dark, and 390x844 light. Give it only the mock's path, the width,
   the height and the color scheme. The render tool names the PNG itself, as
   `<stem>-<width>x<height>-<scheme>.png` beside the mock, such as
   `out/settings-1440x900-dark.png`, and returns its path. Do not choose or
   guess the image's name; use the path the tool returns.
4. Open every PNG you rendered at the path the render tool returned and look at
   it. Fix anything that looks wrong: clipped text, broken layout, poor
   contrast, an unreadable phone view. Render again after each fix.

## Done

Write the spec as `out/spec.md`: purpose, audience and tone; the type scale and
spacing; the components used; each screen and every state with its exact copy;
and the open questions. Your final answer is a short summary that lists each file
in `out/` and what it shows, naming each PNG by the path the render tool
returned.

## Stop and say so

- The step cannot write files or has no render tool.
- A render fails and you cannot see why.
