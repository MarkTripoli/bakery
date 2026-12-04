# Bakery v1 interface target

The owner approved this design on 2026-12-04. The v1 redesign
([#1366](https://github.com/MarkTripoli/bakery/issues/1366)) rebuilds the whole
interface to look and behave like it. It is a static mockup with an invented
company (Northwind Labs). Nothing in it talks to Bakery, and none of it is
product code.

| Light                                                         | Dark                                                        | Phone                                                  |
| ------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------ |
| ![Task waiting for approval, light](stills/desktop-light.png) | ![Task waiting for approval, dark](stills/desktop-dark.png) | ![Task waiting for approval, phone](stills/mobile.png) |

## Open it

```sh
python3 -m http.server 8000 --directory docs/technical-design/redesign-mocks/site
```

`http://localhost:8000/` opens the task screen. `app/map.html` lists every
screen. `approved.html` is the one screen the owner approved; where another page
disagrees with it, `approved.html` wins.

| Area                | Pages in `site/app/`                          |
| ------------------- | --------------------------------------------- |
| Daily work          | `inbox`, `tasks`, `new`, `coordination`       |
| Intake and delivery | `issues`, `delivery`, `files`                 |
| Setup               | `projects`, `machines`, `library`, `workflow` |
| Admin               | `settings`, `installation`, `auth`            |

Add `?theme=dark` for dark. Most list pages also take
`?state=empty|loading|error|denied`.

## Design rules

- One main action on each screen.
- Details on demand: side panels stay closed, timeline steps take one line, long
  messages fold.
- Flat surfaces. No all-caps labels, counters or walls of chips.
- Status color sits on a small icon or dot, not on whole blocks.
- Every list screen has clear empty, loading, error and no-access versions.
- Light and dark are equally calm.
- At 390 px a bottom tab bar replaces the sidebar: Inbox, Tasks, New, Search,
  More.
- `Ctrl+K` or `Cmd+K` opens the command menu.

## Tokens

Colors, radii and spacing are CSS custom properties in
`site/app/assets/app.css`; shared parts are in `site/app/assets/kit.css`. The
type is Inter and JetBrains Mono. The mockup loads them from Google Fonts; the
product must ship its own copies.

## How to use it

- Take look, layout, hierarchy and interaction patterns from here.
- Take behavior, permissions, data and wording rules from the product and its
  contracts. Where they disagree, keep the behavior and design it in this style.
- The mockup adds no features. A control with no product feature behind it is
  not new v1 scope.
- It does not show a rules editor, issue auto-start settings, custom roles or
  single sign-on, and uploads and live updates are faked. Design those in the
  same style.
