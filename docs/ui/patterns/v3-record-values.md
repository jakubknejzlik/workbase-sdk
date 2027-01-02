# Pattern: values and inputs on V3 record pages

Chosen under
[autonomous development](../../../AGENTS.md#autonomous-development-until-the-owner-revokes-it).
Formats and input behaviour are described in the
[V3 console UI README](../../../packages/plugins/console/ui/README.md#stored-values-and-form-inputs).
The pattern uses native browser controls inside the existing V3 form and detail.

## Interaction flow

1. **Detail and list** show formatted text. An empty value is blank. Long text
   keeps its line breaks in the detail; list rows stay compact.
2. **Form opens** with the saved values. Saving without a change sends nothing.
3. **Date and time** are typed segment by segment or picked in the browser's
   picker. “×” after the input clears an optional value and returns focus to it.
4. **Checkbox** toggles with click or Space. An unset optional value is
   indeterminate; “×” returns a set one to unset.
5. **Long text** is a four-row area that can be resized vertically. Enter adds a
   line and does not submit.
6. **Saving** disables Save, Back and Cancel. **Error** keeps the draft, shows
   the form message and the message under the field, including for a partly
   typed date. **Modified** forms ask before they are left.
7. **Permission-reduced** users see the formatted read value instead of an input.

## Whole-page reference

The shell, page title and panel are unchanged. Labels sit above their controls,
the panel is at most 820 px wide, and controls fill it.

```text
Desktop 1440 px                          Mobile 390 px
+--------+------------------------+      +----------------------+
| nav    | Edit booking           |      | [Menu]               |
|        | +--------------------+ |      | Edit booking         |
|        | | Title              | |      | +------------------+ |
|        | | [................] | |      | | Starts           | |
|        | | Starts             | |      | | [date, time ][×] | |
|        | | [date, time    ][×]| |      | | Seats            | |
|        | | Seats              | |      | | [..............] | |
|        | | [................] | |      | | Paid             | |
|        | | Paid               | |      | | [x] [×]          | |
|        | | [x] [×]            | |      | | Notes            | |
|        | | Notes              | |      | | [              ] | |
|        | | [                ] | |      | | [              ] | |
|        | | [                ] | |      | |------------------| |
|        | |--------------------| |      | | [Save] [Back]    | |
|        | | [Save][Back][Cancel] |      | | [Cancel]         | |
|        | +--------------------+ |      | +------------------+ |
+--------+------------------------+      +----------------------+
```

The detail page has the same frame with text in place of the controls. Czech
changes the captions and the formats (`1. 7. 2026 12:00`, `1 234,5`, Ano/Ne),
not the layout. The order of date segments follows the browser's own locale.
