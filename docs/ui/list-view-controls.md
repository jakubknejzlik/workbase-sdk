# List View control — local D3 variant B candidate

The list-v2 toolbar has one **Zobrazení / View** button. Its single dialog
popover contains Saved views followed directly by Columns. Export remains an
independent toolbar dropdown after View. Legacy lists and settings Columns keep
their standalone controls. No application configuration or package API changes.

Only open state, the trigger and dismissal focus belong to the shared wrapper.
Saved views retain their namespace-keyed controller and sibling confirmation
dialog. Columns retain their keyed rows and move-focus refs. The separate
`workbase:saved-views:v1:…` and `workbase:list-prefs:v1:…` persistence is unchanged.
Selecting a candidate does not apply it; **Použít / Apply** remains explicit.
Column changes persist immediately; cancelling a naming dialog or a candidate
selection does not save it or undo prior explicit column changes.

## Keyboard sequence

Enter or Space on View opens one focus layer. Tab follows DOM order:

1. Saved-view candidates, in catalogue order.
2. Save new; Rename and Delete when an applied view exists.
3. Close, then Apply (skipped when disabled).
4. Each column's visibility checkbox, then its enabled Up and Down buttons.
   Fixed primary/Actions rows contribute no focusable controls; hidden columns
   still have a slot and controls.
5. Compact checkbox, then Reset.

Tab wraps from Reset to the first available control. Shift+Tab traverses the
same sequence in reverse and wraps. An empty catalogue starts at Save new;
without verified personal views it starts at the first editable column.
Moving a column keeps focus on its same DOM row: the activated direction when
still enabled, otherwise the row's other enabled direction.

Escape, Close, Apply and Reset return focus to View. Save/Rename/Delete close
the popover and open its sibling confirmation dialog; confirm, cancel and
Escape there return focus to View. Clicking outside into Search or Export
preserves that destination. Changing user, instance, organization or entity
resets the wrapper and saved-view controller. Logout closes it and invalidates
captured saved-view handlers; Columns remain usable where available.

## Browser acceptance — OPEN

Offline jsdom tests cannot approve painted geometry, touch interaction, scroll,
real focus/exit animation timing, or focus visibility. The separate browser run
must verify both CS and EN on the exact candidate commit:

- Required: 390×844 mobile and 1280×900 desktop, DPR 1, 100% zoom.
- Additional short viewport: 390×540 and 1280×540. Responsive boundaries:
  767×900 and 768×900; wide desktop 1440×900. Repeat the required matrix at
  200% zoom and inspect focus visibility and scrolling.
- Use empty and populated catalogues, an applied view with unsaved changes,
  long view/column names, many columns, hidden columns and fixed Actions.
- Record toolbar/button/panel rectangles, document and panel scroll widths,
  clipping, viewport collision, panel scroll and access to both footers. Capture
  closed/open/dirty/naming/delete and bottom-of-panel screenshots. The wrapper
  has one viewport height cap and scroll; composed Columns adds no second cap.
- Exercise mouse/touch open, choose, Apply, cancel and Reset; Enter and Space
  open/activate; complete Tab and Shift+Tab traversal and wrapping. Verify
  Escape and confirmation return focus to View; subsequent Tab reaches Export
  when it is the next available toolbar action. Repeat rapid close/reopen and
  confirmation transitions with real exit animations.
- Reorder by pointer and keyboard through hidden slots and both boundaries;
  verify the identical row remains mounted and focused, query/URL unchanged.
- Switch user, organization, instance and entity with an open panel and an open
  naming dialog. Ensure closure, fresh catalogue/candidate/default columns and
  no late writes from captured handlers. Logout must also close both UI states.
- Snapshot both storage namespaces before candidate selection/naming and after
  cancel/Escape: no set/remove or list navigation. Separately verify column
  toggle/move/compact/reset touches only list-prefs; save/update/rename/delete
  touches only saved-views. Apply retains column preferences.
- Export must stay a separate menu with CSV/XLSX, selection, visible ordered
  columns, full ID, current query, permissions, errors and scope cancellation.
  Clicking Export from View must not return focus to View.
- Verify standalone settings Columns, embedded lists, calendar/no-columns and
  no verified user scope maintain their independent availability rules.

The existing counted e2e specs are frozen in this candidate. Their old Saved
views/Columns selectors and two-trigger layout assumptions require a separately
reviewed migration before those cases can validate variant B. Do not treat
results from the concurrently running C3 browser baseline as candidate evidence.
