# Workflow builder mocks

Design for [#1917](https://github.com/MarkTripoli/bakery/issues/1917), with the
two steps from [#1916](https://github.com/MarkTripoli/bakery/issues/1916): Ask a
person and Start a workflow. They use the approved 2026-12-07 design system
(Tailwind, shadcn, the canvas frame of the workflow editor). The company and
people are invented. Nothing here talks to Bakery, and none of it is product
code.

## Open it

```sh
python3 -m http.server 8000 --directory docs/technical-design/workflow-builder-mocks/site
```

Add `?theme=light` to any screen for light.

| Screen                              | Route                       |
| ----------------------------------- | --------------------------- |
| Empty workflow: pick a trigger      | `index.html#/wf-empty`      |
| Template gallery                    | `index.html#/wf-templates`  |
| Canvas, branches, If settings       | `index.html#/wf-canvas`     |
| Step picker with search             | `index.html#/wf-picker`     |
| Ask a person settings               | `index.html#/wf-ask`        |
| Start a workflow settings           | `index.html#/wf-start`      |
| Live run, waiting for a person      | `index.html#/wf-run`        |
| Live run, stopped with a reason     | `index.html#/wf-run-failed` |

`source/Builder.tsx` is the screen source. It builds inside the approved design
build, next to its `components/bk` canvas parts.
