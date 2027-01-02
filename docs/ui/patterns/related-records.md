# Related records card (V3 console)

Adopted under
[autonomous development](../../../AGENTS.md#autonomous-development-until-the-owner-revokes-it)
for [#483](https://github.com/jakubknejzlik/workbase-sdk/issues/483). It follows
the related-record card of the generated console (a titled card that lists linked
records), built from the V3 panel, list row and button styles.

## Whole-page reference

Detail page, card placed after the record fields:

```text
Company detail                          <- page heading
┌ record panel ───────────────────────┐
│ Title                               │
│ Beta Example                        │
│ ┌ card ───────────────────────────┐ │
│ │ Company contacts       [Create] │ │
│ │─────────────────────────────────│ │
│ │ Member 01   Position    Email   │ │
│ │ Member 02   Position    Email   │ │
│ │ [Load more]                     │ │
│ └─────────────────────────────────┘ │
└─────────────────────────────────────┘
```

At 390 px the header and the row cells wrap; the page does not scroll sideways.
An empty card keeps the heading and the create button and shows "No records".

## Interaction flow

| State | Card |
| --- | --- |
| Loading | Heading and a loading status |
| Populated | Rows; the record name opens its detail page when allowed |
| More pages | **Load more** appends the next 25 rows |
| Empty | "No records" |
| Error | The shared error message inside the card |
| No read permission on the entity or reference field | No card |
| No create permission | No create button |

**Create** opens the create page with the reference filled in. The user can change
or clear it (unless the field is required), then save or cancel as on any form.
All actions are native buttons reached with Tab and activated with Enter or Space.
Saving and disabled states belong to the create form and **Load more**.
