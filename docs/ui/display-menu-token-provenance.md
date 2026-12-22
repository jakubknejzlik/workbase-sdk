# Display menu token provenance

Development-only supplement for #315, prepared separately for integration after #382/#378.
Tokens are declared only on `[data-list-display]` in
`packages/frontend-console/src/styles.css`; SDK global primary/accent are unchanged.

## Per-token mapping

The archived #378 `docs/ui/v3-token-provenance.md` uses an annotated CSS token
sheet (not a Markdown table). This supplement preserves its per-token source
mapping and adds the requested raster crop/method columns for later integration.
Coordinates are native pixels, `(left, top, right, bottom)`, exclusive right/bottom.
No reference HTML was rendered.

| Token | Value | Source file + SHA256 | Crop / source lines | Method and sampled values |
|---|---|---|---|---|
| `--wb-display-menu-check` | `#0e7667` | Desktop JPG D; mobile JPG M below | D `(656,511,661,524)`; M `(38,628,43,641)` | Pillow RGB decode; retain `60 < G < 160` and `R < 60` to exclude white check/fringes. 49 pixels each. Medians D `(14,117,103)`, M `(13,119,103)`; pooled `(13.5,118,103)`; half-up rounding `(14,118,103)`. Aliases only checkbox `--primary`; foreground retains existing background alias. |
| `--wb-display-menu-divider` | `#eaeaea` | D; M | D `(676,430,820,431)`; M `(64,547,220,548)` | RGB median of straight separator strips; both uniformly `(234,234,234)`. Replaces `neutral-200` `(229,229,229)` on column top/row/footer dividers. |
| `--wb-display-menu-button-border` | `#d9e3ee` | HTML H below; historical D; M | H1708 addonStyle, earlier `.ux052-pass-colrow button` rule; historical D `(888,444,898,445)`, `(888,473,898,474)`; M `(271,561,281,562)`, `(271,590,281,591)` | Authored `border:1px solid #d9e3ee`; the later H1708 geometry-only rule does not override border colour. Authored source supersedes the R4 raster approximation. Historical R4 value `#e0e1e6`: straight top/bottom edges of second-row enabled down arrow, excluding corners; 20 pixels per width. Medians D `(225,225,227.5)`, M `(222,225,230)`; pooled `(224,225,229.5)`; half-up `(224,225,230)`. Historical RGB distance to each width median improved from baseline `(227,227,237)`: D 9.91 to 2.69; M 8.83 to 2.00. JPEG representative, not original CSS reconstruction. |
| `--wb-display-menu-hover` | `#f0f5ff` | HTML H below | Physical line 1047, statically decoded `T.passDocBase64`, inner line 297; addonStyle physical line 1708 | Authored CSS, not a raster sample: `.popover button:hover,.popover label:hover{background:#f0f5ff}` overrides inner line 4 `#f3f3f8`. Applies to menu labels and enabled Button controls; checkbox fill is excluded because reference checkboxes are native inputs. No whole-row hover. |

D: desktop private reference capture (not in repo),
SHA256 `f476a946b68f5909223d6811effd88d35a6c61633d17190aa07514d7981d0ccd`.

M: mobile private reference capture (not in repo),
SHA256 `0599bd74ef951f52ae0b6925ffe73f49c77613aa864229d3342e75434a56ff25`.

H: private reference HTML (not in repo),
SHA256 `b5d87d4a00892edc0d9518729c6bc62902b818b0bfc6813926706e2ffb850427`.

## Scope and unchanged roles

Heading `font-normal` follows H:292 and iframe injection H:1312
(`strong,b` weight 400, latter `!important`). H:291–292 and H:1312
use Alata/Arial/sans-serif and `font-synthesis:none`; existing SDK family and
synthesis remain. H:1707 creates the heading and reset button; H:1708 adds
column-row borders and button geometry but no dedicated row hover or reset rule.
H:1047 decoded inner lines 4 and 296 supply generic menu padding; removing the
SDK reset Button's extra horizontal padding aligns it with its heading.

Outer popover edge retains the SDK border. Native left-edge strips D
`(630,340,631,430)` and M `(13,458,14,548)` have different JPEG/background
composition; one pooled replacement would not improve both widths. No new
outer-edge token is introduced. Detailed raw samples, before/after raster values,
static excerpts and commands live in a local evidence directory (not in repo).
