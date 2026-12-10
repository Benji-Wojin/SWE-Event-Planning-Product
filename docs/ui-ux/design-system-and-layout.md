# UI/UX Specification — Design System, Visual Language & Layout

> **Primary Stylesheets:** `legacy/styles.css`, `legacy/lovable-ui.css`, `app/globals.css`, `components/projects/projects-home.css`, `components/welcome.css`
> **Related Docs:** [Interactive Flows & FTUE Specification](interactive-flows-and-ftue.md) · [Lovable UI Reference](../lovable-ui.md)

---

## 1. Visual Philosophy & Aesthetic Direction

Weft targets **architectural SaaS restraint** (inspired by Linear, Vercel, and CleanMeter): calm neutral surfaces, crisp hairline borders, high information density without visual clutter, tabular numbers for every count/date/currency figure, and forest-emerald accents reserved strictly for primary actions, active states, and verified completion.

---

## 2. Color Tokens & Dual Theme System (Light & Dark)

Theme state is initialized **before first paint** via `legacy/theme.js` (`gather-theme` key in `localStorage`, defaulting to OS `prefers-color-scheme`) and synchronized across tabs and the `/project` iframe without rerendering React/workspace trees or losing form drafts.

### Workspace Tokens (`legacy/lovable-ui.css`)

| Semantic Token | Light Mode (`:root`) | Dark Mode (`:root[data-theme="dark"]`) | Usage |
| :--- | :--- | :--- | :--- |
| `--paper` | `#ffffff` | `#0c111d` | Main workspace canvas background |
| `--rail` | `#fafafa` | `#101521` | Left navigation sidebar background |
| `--white` | `#ffffff` | `#161b26` | Elevated cards, panels, modals, dropdown surfaces |
| `--warm` | `#f5f5f6` | `#1f242f` | Subtle recessed wells, secondary surfaces, table headers |
| `--line` | `#e4e6ea` | `#2d3340` | 1px structural borders & hairline dividers |
| `--ink` | `#0c111d` | `#f5f7fa` | Primary text & headings (WCAG AAA contrast) |
| `--muted` | `#555962` | `#9da3ae` | Secondary labels, timestamps, helper copy (WCAG AA+) |
| `--green` | `#077a47` | `#7ad6a3` | Primary interactive links, completion checkmarks, focus rings |
| `--green-soft` | `#e8f5ee` | `#152c24` | Soft completion badges, highlighted FTUE task row |
| `--warning` / `--warning-soft` | `#b45309` / `#fef5e7` | `#f5c16c` / `#312718` | Overdue warnings, date proposals, awaiting verification |
| `--danger` / `--danger-soft` | `#b42318` / `#fef0ee` | `#ffa99b` / `#3a2326` | Blocked tasks, destructive delete actions, error alerts |
| `--cta-bg` / `--cta-ink` | `#0c111d` / `#ffffff` | `#ffffff` / `#0c111d` | High-contrast primary buttons |

> **Important Token Distinction:** In the workspace stylesheets (`legacy/*`), `--muted` is a **text color** and `--white` is a **raised surface**. In Tailwind/shadcn (`app/globals.css`), `--muted` is a **background surface** and `--muted-foreground` is text. Keep these two token namespaces distinct when editing either shell.

---

## 3. Typography, Spacing & Surface Density

- **Font Family:** `Inter` (self-hosted at `/fonts/inter-latin.woff2` with `font-display: swap`), falling back to `-apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", system-ui, sans-serif`.
- **Type Scale:**
  - Page Heading (`h1`): `1.375rem`–`1.625rem`, weight `650`–`700`, tight tracking (`-0.025em`).
  - Section Title (`h2`): `1rem`–`1.125rem`, weight `600`, tracking `-0.015em`.
  - Body / Table Cells: `0.875rem`–`0.9375rem` (`14px`–`15px`), line-height `1.5`.
  - Metadata / Table Headers: `0.75rem` (`12px`), uppercase or subtle muted weight `600`.
  - **Numeric Alignment:** All KPI counts, task counters, dates, durations, and budget totals apply `font-variant-numeric: tabular-nums` so numbers align cleanly across rows and never jitter during refreshes.
- **Border Radii:** `10px`–`12px` for panels/cards/modals, `6px`–`8px` for buttons/inputs/pills, `999px` for status dots and count chips.
- **Motion:** Snappy, non-bouncy easing (`--ease-press: cubic-bezier(0.2, 0, 0, 1)`, `--ease-expo: cubic-bezier(0.16, 1, 0.3, 1)`), with `@media (prefers-reduced-motion: reduce)` disabling animations cleanly.

---

## 4. Workspace Shell Architecture (Desktop & Mobile)

### Desktop Layout (`> 800px`)
- **Fixed Left Sidebar (`236px` wide, `.sidebar`):** Fits cleanly above an `800px` laptop fold without vertical scrolling:
  1. **Header:** Brand mark (`weft`) + **`All projects`** top-level link (`/`).
  2. **Event Switcher Card:** Displays event initials badge, event name, and opens Event info modal.
  3. **Primary Navigation (`6` core views in `#mainNav`):** `Overview`, `Shared tasks` (with open count badge), `Timeline`, `Event info`, `Budget`, `People`.
  4. **Collapsible Secondary Navigation (`<details id="navMore">` — `More tools`):** Tucks lower-frequency tools out of sight while keeping them 1 click away (`Team updates`, `Private details`, `Suggestions`, `Wrap up`, `Email briefing`, `Project settings`). Auto-expands whenever the user navigates to one of those secondary views.
  5. **Pinned Sidebar Footer (`.sidebar-footer`):** Contains **`Notifications`** (`#notificationButton` with unread count badge), **`Feedback`** (`/feedback`), **`Dark mode`** toggle, and signed-in **Profile** pill. *(No user-facing 4-person demo link.)*
- **Main Content Area (`.main-content`, `margin-left: 236px`):**
  - **Compact Sticky Topbar (`.topbar`):** Context actions (`Account`, `More` menu with `Quick tour` and `Workspace info`).
  - **Centered Content Canvas (`.page-wrap`):** Max-width container hosting `#workspaceGuide` (direct organizer FTUE), `#workspaceHandoff` (invited teammate welcome), and `#viewRoot`.

### Responsive Breakpoints

| Breakpoint | Layout Adaptation |
| :--- | :--- |
| **`<= 1440px`** | Topbar collapses secondary tools into an expandable `.workspace-tools[data-tools-ready]` popover (`44px` touch targets on mobile). |
| **`<= 1020px`** | 2-column Overview workspace grid collapses to 1 column; 4-up stat strip wraps into a 2×2 grid. |
| **`<= 800px`** | Sidebar becomes a slide-over modal drawer (`role="dialog"`, `aria-modal="true"`, `min(272px, 86vw)`) with backdrop `.mobile-overlay`; `#mainContent` and `.workspace-skip-link` become `inert` while open; hamburger menu (`#mobileMenu`) appears in topbar. |
| **`<= 720px`** | High-density Shared tasks table transforms into stacked touch-friendly task cards; filter dropdowns arrange in a 2-column grid with `44px` min-height; Quick Add input switches to `1rem` (`16px`) to prevent iOS auto-zoom. |
| **`<= 600px`** | Task detail slide-over drawer expands to `100%` viewport width; modals, padding, and FTUE practice grids stack to single column (`min-width: 320px` floor guaranteed). |

---

## 5. Accessibility & Focus-Management Contracts

1. **Skip-to-Content Link (`.workspace-skip-link` & `.welcome-skip`):**
   - Visually clipped and non-interactive (`1px × 1px`, `clip-path: inset(50%)`, `opacity: 0`, `pointer-events: none`) at rest and on non-keyboard `:focus` so mobile iOS Safari overscroll, safe-area insets, and accidental taps never display a stray button.
   - Slides cleanly into view at `top: max(12px, env(safe-area-inset-top))` **only on keyboard `:focus-visible`** (`Tab`), jumping focus directly to the visible `<h1>` in `#viewRoot` with dynamic `scroll-margin-top` calculated from `.topbar`'s live height.
2. **Focus Preservation Across Live Refreshes:** Whenever the 20-second background poll or a save redraws `Shared tasks` or `Timeline`, `restoreFocus()` restores keyboard focus to the exact same control (`data-task-focus` + `data-id`) on the exact same task—falling back to the task title or view heading if the control changed meaning or left the list, never jumping to an unrelated task.
3. **Touch Target Minimums:** All primary mobile buttons, task checkboxes, FTUE actions, and filter controls enforce `min-height: 44px` (WCAG 2.5.5 / Apple HIG).
4. **Unsaved Draft Protection:** Navigating away or closing a modal with modified form fields triggers an explicit discard confirmation (`hasUnsavedFields()`), and background refreshes automatically defer redrawing open forms.
