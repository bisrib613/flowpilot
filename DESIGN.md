# Flowpilot Design Direction

Reading this as: multi-account desktop automation workspace for power operators, in a low-glare industrial slate language, dial ENERGY 1 / RHYTHM 2 / MOTION 1.

Dial: ENERGY 1 / RHYTHM 2 / MOTION 1

## Identity & Mood

Flowpilot is an operational desktop shell for managing isolated WebView2 sessions, Bulk Video pipelines, Motion Control jobs, and local MCP gateway endpoints. It is a utility instrument, not a marketing page. Surfaces stay muted and low-luminance so operators can run long sessions and view embedded third-party web apps without glare or competing chrome.

## Three Dials

- **ENERGY 1 (Calm)**: Low-saturation cool slate surfaces (`#cacdce` canvas, `#e1e3e3` sheet, `#eef0ef` raised controls) prevent eye fatigue across multi-hour sessions.
- **RHYTHM 2 (Balanced)**: Shared `228px` sidebar and `12px` sheet gutters anchor every view, while inner layouts adapt to each task: flat `56px` rows for Accounts, full-bleed viewport for active WebViews, two-column form plus live log for automation, and an auto-fill card grid for Prompt Library.
- **MOTION 1 (Hover & State Only)**: `140ms` color/background transitions on controls and smooth arrow scrolling in the profile switcher; zero entrance choreography or endless loops; disabled under `prefers-reduced-motion: reduce`.

## Liveliness Levers

- **One focal point per screen**: Filled steel-blue active tab (`--accent`) in Workspace and Accounts; single charcoal primary button (`--action`) in forms and headers.
- **Hierarchical contrast**: `22px/600` view title, `16px/600` section heading, `14px/400-600` body and controls, `12px/400-500` metadata.
- **Whitespace as structure**: `12px` outer sheet margin and `20px` sheet padding separate shell chrome from account rows and embedded service WebViews.
- **One deliberate accent**: Deep steel blue (`--accent: #2c5478`) is reserved for the active profile tab, interactive text actions, and `2px` `:focus-visible` rings.
- **Identity motif**: Inset slate sheet (`12px` radius, `1px` `--line` border) paired with `IBM Plex Sans` `tabular-nums` on all counts, ports, versions, and log timestamps.

## Palette & Contrast Tokens

Active palette: 2 core neutrals/charcoal (`--canvas`/`--surface`/`--raised` slate base + `--action: #35434b` charcoal) + 1 deliberate accent (`--accent: #2c5478`), plus semantic feedback tokens.

| Token | Hex | Contrast & Role |
| --- | --- | --- |
| `--canvas` | `#cacdce` | Outer window frame, sidebar, and workspace top bars |
| `--surface` | `#e1e3e3` | Inset management sheets, cards, menus, and modal dialogs |
| `--raised` | `#eef0ef` | Inputs, search field, log viewports, and secondary control fills |
| `--selected` | `#d1dbe4` | Resumable row highlight, active sidebar/settings state, and control hover |
| `--line` | `#b8bfc0` | Non-interactive card and sheet dividers |
| `--rule` | `#cbd0d0` | Subtle row separators and disabled bulk primary fill |
| `--control` | `#546166` | Interactive input, select, button, and idle-tab borders (`4.01:1` on canvas, `4.97:1` on surface) |
| `--text` | `#252c30` | Primary copy and headings (`8.87:1` on canvas, `11.00:1` on surface) |
| `--muted` | `#4e595f` | Secondary metadata and idle nav labels (`4.50:1` on canvas, `5.59:1` on surface) |
| `--accent` | `#2c5478` | Active profile fill, interactive links, and focus ring (`4.96:1` on canvas, `6.16:1` on surface) |
| `--action` | `#35434b` | Primary management/submit buttons with `#f4f6f6` label (`9.42:1`) |
| `--danger` | `#a72d4d` | Destructive actions and error alerts (`5.21:1` on surface, `6.72:1` with `#ffffff`) |

Prompt Library user-selected color markers (`default`, `blue`, `purple`, `green`, `orange`, `red`) apply only to the `4px` top border of a saved prompt card (`--tag-*`, all `>= 3.6:1` on `--surface`) so operators can visually group reusable prompts without altering card backgrounds.

## Typography & Scale

- **Primary UI font**: Bundled `IBM Plex Sans` (`400`, `500`, `600`) for legible dense UI labels and `tabular-nums` alignment.
- **Technical monospace**: `ui-monospace, 'Cascadia Mono', Consolas, monospace` at `11px-12px` strictly for JSON payloads, file paths, HTTP endpoints, bearer/OAuth tokens, and log timestamps.
- **Radius scale**: `--radius-xs: 4px` (service logos, log tags), `--radius-sm: 6px` (status pills, menu items), `--radius-md: 8px` (buttons, inputs, selects, tabs, sub-panels), `--radius-lg: 12px` (sheets, cards), `--radius-xl: 16px` (modal dialogs).
- **Elevation**: `--floating-shadow` (`0 10px 24px rgb(25 35 40 / 16%)`) is applied exclusively to floating overlays (`.dialog`, `.account-menu`, `.bookmark-context-menu`).

## One-Line Decision Log (R-31)

- **Color**: Muted slate surfaces reduce desktop glare while `#2c5478` accent (`4.96:1`) and `#546166` borders (`>= 4.01:1`) meet WCAG AA text and non-text contrast across every surface.
- **Layout**: Persistent left platform rail plus inset task sheet keeps service switching one click away without encroaching on native WebView bounds.
- **Typography**: `IBM Plex Sans` provides crisp distinction at `12px-14px` with `tabular-nums`, while system monospace isolates machine strings (JSON, paths, URLs, tokens, timestamps).
- **Spacing**: Shared `12px` outer sheet gutter and `16px-20px` internal card rhythm group related controls without dead scrolling whitespace.
- **Cards & Rows**: Accounts use flat `56px` rows for high-density scanning; cards are reserved for distinct multi-control functional groups in Settings, Motion Control, Bulk Video, and Prompt Library.
- **Icons**: Shell navigation uses uniform `18px` `1.6px`-stroke `currentColor` inline SVGs so icons track rest, hover, and active text states, while platform entries keep authentic brand marks.
- **Tap Targets**: Interactive buttons, selects, tabs, and checkbox rows maintain a `44px` minimum target height for reliable pointer and touch operation.
- **Shadow**: Drop shadows mark only true z-index overlays (dialogs and popup menus) so in-flow sheets and rows sit grounded on the canvas.
