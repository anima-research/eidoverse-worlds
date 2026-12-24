# UI Design Tokens & Menu Conventions

Every menu and HUD panel in `eidoverse-worlds` shares one token sheet in `client/index.html` (`:root`) and one row kit in `client/lib/edit/rows.js`. New panels should reuse these tokens and helpers rather than introducing local colours, font sizes, or spacing constants.

## 1. Core Tokens (`:root` in `client/index.html`)

| Group | Tokens | Purpose |
|---|---|---|
| **Spacing** | `--space-1` (4px), `--space-2` (8px), `--space-3` (12px), `--space-4` (16px) | Consistent gaps, card padding, section rhythm |
| **Radii** | `--r-sm` (4px), `--r-md` (6px), `--r` (10px), `--r-pill` (999px) | Controls, cards/edit frames, HUD windows, pills/switches |
| **Type scale** | `--fs-lg` (15px), `--fs` (14px), `--fs-sm` (12px), `--fs-xs` (11px) | Body copy, menu rows, captions/chips/readouts |
| **Weights** | `--fw-norm` (400), `--fw-med` (500), `--fw-semi` (600) | Labels (400), live values (500), headings/active tabs (600) |
| **Ink ladder** | `--val` (bright values), `--fg` (labels/text), `--dim` (hints/captions), `--icon` (idle glyphs) | Scannable contrast hierarchy |
| **Roles** | `--brand` (mint accent), `--attn` (amber attention / build active), `--err` (failures only) | Semantic colour budget |
| **Surfaces** | `--panel` (`--panel-rgb` / `--panel-a`), `--well`, `--surface-card`, `--surface-card-edge`, `--edge`, `--edge-hi` | Glass windows, inputs, grouped cards |

## 2. Play vs. Build: Siblings, Not Twins

Build mode stays colour-neutral so builders can judge lighting and materials accurately, while sharing Play's bones:

- **Surface colour:** Play's deep teal (`rgb(5 20 20)`) drained to ~5% chroma cool slate (`--e-bg0: #141818`, `--e-bg1: #1b2020`, `--e-bg2: #232929`, `--e-well: #101414`, `--e-line: #2c3434`) — mirrored verbatim in `client/lib/edit/theme.js` (`edit-theme-test.ts` enforces parity and ≥ 4.5:1 WCAG contrast).
- **Shared family resemblance:** Same `--font`, `--fs-sm`, `--r-md`, row grid, and mint accent (`--e-accent: #76d4b7`).
- **Mode signal:** Active filled `--attn` amber wrench in an amber exit-sign box + 2px `--attn` dock edge bar in Build mode (plain wrench with no box in Play mode; symmetric 1px hairlines set `∃` and the Build wrench apart as dock bookends).

## 3. Menu & Copy Conventions

- **One row grid (`.row.wide`):** Right-aligned labels (`--fg`) against stretched controls (`--val`), grouped inside `sectionCard(title, ...rows)` under `.sec-cap` headings.
- **Switches vs. checkboxes:** Use `toggleRow(...)` (pill switches) for live on/off preferences in Settings; reserve checkboxes for multi-select matrices (such as Roles permissions).
- **Godot-style Settings reset (`client/lib/ui/settings-reset.js`):** User Settings tabs only (never Manage world). Per-field `↺` in a reserved 20px right gutter (hidden when clean), right-click `Reset to default`, and bottom `Reset this tab` with an `Undo` toast.
- **Copy voice:** Sentence case, brief, factual, down-to-earth. Never show raw code identifiers (`editOthers`, `eidosim@1.0.0`, `panel sat`) as user labels. Keep panel descriptions to one short line and move detailed explanations behind `infoBadge(tip)` (`ⓘ`).
