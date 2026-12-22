# Grouped form presentation token provenance

Development-only C5 supplement for #316. Shared SDK registry form presentation
uses existing `sections` and field `span` hints. No configuration or API additions.
The reference v0.5.10 HTML was read statically; it was never rendered or executed.
Source SHA256: `b5d87d4a00892edc0d9518729c6bc62902b818b0bfc6813926706e2ffb850427`.

| Token / rule | Value | Source | Method / scope |
|---|---|---|---|
| Field row and column gap | `18px` | reference v0.5.10 L266 | Authored `.workflow-grid` CSS; member create/edit rhythm. |
| Columns | `repeat(2, minmax(0, 1fr))` | reference v0.5.10 L266–268 | Two columns; `minmax(0, …)` prevents long content overflow. Existing half hints pair; full and unspecified hints span both columns. |
| Single-column breakpoint | viewport `680px` inclusive | reference v0.5.10 L284 | Member workflow rule. The onboarding wizard has a different `650px` breakpoint (reference v0.5.10 L1237, statically decoded wizard L3/L8); C5 uses the member form rule consistently. |
| Section separation | `18px`, mobile `14px` | reference v0.5.10 L247, L284 | Extra space before each subsequent section heading, in addition to the field grid gap. A flat heading cannot reproduce panel-to-panel distance exactly. |
| Heading divider / bottom padding | `1px solid #edf0f6`, `16px`; mobile `12px` | reference v0.5.10 L254, L284 | Reuses the workflow panel header's lower edge. Horizontal panel padding/borders and decorative step numbers are not added. |
| Heading typography | `20px/1.2`, `#000050`, weight `400`; mobile `18px` | reference v0.5.10 L262, L284, L292 | L292 overrides `strong` weight. Section labels keep their existing accessible group role. |
| Field label | `13px`, `#0b2457`, bottom margin `8px` | reference v0.5.10 L275 | Authored workflow label values. Line height `1.5` remains the SDK reading rhythm; no raster inference. Error color retains the SDK destructive token. |
| Help text | `11px`, `#7a869f`, top margin `7px`, line height `1.45` | reference v0.5.10 L30, L278 | Workflow overrides generic help size/color/margin; generic line height remains. Existing JSON Schema `description` is rendered as React text, never HTML. |
| Wrapping / placement | `min-width:0`, full `1 / -1` | reference v0.5.10 L30, L268 | Safe wrapping and explicit full span. Each section starts a new row. |

## Evidence and boundaries

Raster comparison targets: `member-edit-1440.jpg`, `member-edit-390.jpg`,
`onboarding-form-1440.jpg`, `onboarding-form-390.jpg`. Raster comparisons are
structural references, not claims of complete dialog/onboarding parity. The wizard
uses 12px labels, 21px field margins and its own page layout; these are not mixed
into the member workflow tokens above.

Fields remain keyed siblings under the same grid, as required by the existing
#162 lifecycle. Section headings never become field parents. Validation, write
projection, relation controls, MCP contracts and draft installation are unchanged.
Custom relation help describes the existing fieldset; the relation adapter keeps
ownership of its own control descriptions and errors.

The runtime evidence fixture reuses the authenticated detail-information Worker/D1
and neutral data. It supplies two sections and existing half/full hints. Because
entity configuration has no help option, the fixture adds standard JSON Schema
`description` to already-authorized write/update schema properties, solely to
exercise the built renderer. Command input schemas already support descriptions.
This does not introduce an entity help configuration option or change projection.

C7 collapsed groups, C8 primary actions, C9 lanes and C6 dialog chrome/scroll are
separate slices. No disclosure controls, workflow steps or consumer CSS are added.
