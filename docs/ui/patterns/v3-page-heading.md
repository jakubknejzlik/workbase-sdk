# Pattern: Back next to the V3 page title

The owner asked on 2027-01-02 for an arrow next to the title in place of the
separate **Back** button above the panel.

## Interaction flow

1. A detail page, and any other page that is not a list, create or edit page of
   the same path, shows an arrow before its title. It opens the list.
2. The arrow is a native button of 40 × 40 px. Its accessible name and tooltip
   are "Back" ("Zpět"). Hover shows a border, keyboard focus the shared ring.
3. A long title wraps beside the arrow, which stays on the first line.
4. Loading, empty, error and permission-reduced pages keep the same heading.
5. Create and edit forms are unchanged: they keep **Back** and **Cancel** among
   the form actions, because these ask before unsaved changes are lost.

## Whole-page reference

```text
Desktop 1440 px                          Mobile 390 px
+--------+------------------------+      +----------------------+
| nav    | ←  Booking             |      | [Menu]               |
|        | +--------------------+ |      | ←  Booking           |
|        | | Title              | |      | +------------------+ |
|        | | Morning room       | |      | | Title            | |
|        | | ...         [Edit] | |      | | Morning room     | |
|        | +--------------------+ |      | +------------------+ |
+--------+------------------------+      +----------------------+
```

Czech changes the captions, not the layout.
