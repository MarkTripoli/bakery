# License decision tree

Find which license fits how you use Bakery. This page is a guide, not legal
advice; the license texts decide.

```mermaid
flowchart TD
  A{"Do you only use the CLI, SDKs, contracts or i18n packages?"}
  A -- Yes --> P["Apache-2.0. Nothing to buy."]
  A -- No --> B{"Can your organization accept AGPL software?"}
  B -- No --> C["Commercial license."]
  B -- Yes --> D{"Do you change Bakery, or ship it to others?"}
  D -- No --> E["AGPL-3.0-only. Run it; nothing to buy."]
  D -- Yes --> F{"Will you share your source on AGPL terms with those users?"}
  F -- Yes --> G["AGPL-3.0-only. Nothing to buy."]
  F -- No --> C
```

The same tree in words:

1. If you only use the Apache-2.0 packages, follow Apache-2.0.
2. If your organization does not allow AGPL software, you need a commercial
   license.
3. If you run Bakery unmodified and do not pass it on, the AGPL is enough.
4. If you change Bakery and people use your version over a network, or you give
   copies to others, you must offer them the source under the AGPL.
5. If you will not do that, you need a commercial license.

For a commercial license, write to
[mark@trikesolutions.com](mailto:mark@trikesolutions.com).

Next: the [Licensing FAQ](faq.md).
