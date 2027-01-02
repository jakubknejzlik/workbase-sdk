# V3 list filters and configured views

Approval: [autonomous development in AGENTS.md](../../../AGENTS.md#autonomous-development-until-the-owner-revokes-it).
Issue: [#502](https://github.com/jakubknejzlik/workbase-sdk/issues/502). Review of
each UI PR follows the [SDK UI definition of done](../sdk-ui-definition-of-done.md).

## Whole-page reference

The page of [List v2](list-v2.md): heading with the create button, then one card
with, from top to bottom, view buttons, the toolbar (search and **Filters**), the
open filter panel, the applied-filter chips, the table or stacked rows and the
footer. It reuses the views, panel, Apply/Cancel and chips of that pattern's
shared composition. Rows with nothing to show are absent: a list without
`filters` and `views` is unchanged.

## Interaction flow

1. The list opens in the default view, or **All**. The chosen view button is
   pressed (`aria-pressed`).
2. Choosing another view keeps filters and search, takes that view's sort and
   returns to page 1.
3. **Filters** opens the panel and focuses its first control. The button shows
   the number of applied filters.
4. **Apply** or Enter applies the draft, closes the panel and returns to page 1.
   **Cancel**, Escape or the button itself closes it without a change. An open
   reference picker takes Escape first.
5. Removing a chip or **Clear filters** applies at once and focuses **Filters**.
6. A result with no record shows **No records**; with applied filters it also
   offers **Clear filters**.

## States

- Loading: a `me` view first asks for the linked record, then for the rows.
- Error: the list's existing error message.
- Permission-reduced: unreadable filters and views are absent.
- Saving and disabled: filters write nothing; these states do not occur.
- 390 px: view buttons and chips wrap, filter controls stack in one column.
