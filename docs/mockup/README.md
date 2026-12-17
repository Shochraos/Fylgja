# Finance Tracker UI mockup

`index.html` is a static picture of the planned frontend. It is the reference for building the real one with TanStack Start, React, Tailwind CSS v4 and shadcn/ui. It contains no data handling. Every name, bank, balance and transaction in it is made up.

Open `index.html` in a browser. The file is self-contained: its CSS is compiled and inlined, so it needs no build step, no other file from this folder and no network connection. Only the IBM Plex Sans font loads from Google Fonts. Without a connection the page falls back to the system sans-serif and looks slightly different.

This file is the written handoff. The mockup also has a "Mockup reference" entry at the bottom of the left sidebar. It shows the loading, empty and error states and the tokens as rendered samples. It is not a product screen.

## How to read the markup

| Attribute | Meaning |
| --- | --- |
| `data-component="X"` | The shadcn/ui component or sub-component this element stands for. |
| `data-variant`, `data-size`, `data-state`, `data-side`, `data-orientation`, `data-type`, `data-align`, `data-collapsible`, `data-slot`, `data-highlighted`, `data-invalid`, `data-max-length` | The props or state of that component, with the names shadcn and Radix use. For example `data-state` is `active`/`inactive` on tabs, `on`/`off` on toggle items, `indeterminate` on the select-all checkbox. |
| `data-custom="X"` | An app-specific component to build from shadcn primitives. See [Custom components](#custom-components). |
| `data-icon="x"` | The lucide icon. In the app, import the PascalCase name from `lucide-react`. |
| `data-chart="X"` | The Recharts chart type behind a `ChartContainer`. |
| `data-route="/path"` | The TanStack Router route a view stands for. |
| `data-switch="group=value"` and `data-panel="group=value"` | A control and the content it reveals. The groups: `view` is routing, `chart` is `Tabs`, `settings` is `Tabs` whose tabs are routes, `horizon` and `txfilter` are a `ToggleGroup`, `month` is the grid of `ForecastMonthTile` buttons. The last three have no panel in the mockup; only the selected state moves. |
| `data-series`, `data-marker`, `data-category` | Names of the series, markers and categories inside a chart SVG. Use them as Recharts `dataKey`s. |
| `data-sync-state`, `data-state-example` | Which status or state a block demonstrates. |
| `data-mockup-only` | Scaffolding that must not be ported: the compiled CSS block, the icon sprite, the backdrop, the reference view and its sidebar link, and the two scripts. |
| `data-scheme="x"` | The colour scheme. On `<html>` it selects the scheme for the page; on a `SchemePreview` or a menu swatch it shows that scheme's colours locally. |
| `data-action`, `data-dialog`, `data-cycle*`, `data-also-switch`, `data-scheme-choice`, `data-mockup-collapse`, and the `data-view`, `data-sidebar-state`, `data-mobile-nav`, `data-page-panel*` attributes on `body` | Hooks for the demo script and its CSS. Do not port them. `data-mockup-collapse="hide"` marks what the collapsed sidebar hides; shadcn does that with `group-data-[collapsible=icon]:hidden`. |

`index.html` has two style blocks. The first, of type `text/tailwindcss`, is the readable source. Browsers ignore it. The second, marked `data-mockup-only="compiled-css"`, is that source compiled by Tailwind 4.3.5 and minified on one line. It is what styles the page. It is generated, so read and port the first block only.

The source block has three parts, marked by comments:

1. Design tokens: shared ones in `:root` and `.dark`, one pair of blocks per colour scheme, and `@theme inline`. See [Colour schemes](#colour-schemes) for how to port them.
2. Base layer. Copy it too.
3. A `components` layer keyed on `data-component`. It only draws the components in this file. Leave it behind, install the shadcn components, and apply the changes listed under [Component inventory](#component-inventory).

Utility classes on the elements are page composition: layout, spacing, type and colour tokens. Port them as written. They use theme tokens and the Tailwind scale only, with no arbitrary values, no raw palette colours and no inline styles.

## Routes and shell

| Route | View in the mockup | Right panel |
| --- | --- | --- |
| `/` | Dashboard | Trend, net worth and section options |
| `/categories` | Categories | Category manager and chart options |
| `/forecast` | Forecast | Horizon, spending basis, assumptions, planned events |
| `/settings/profile`, `/settings/site`, `/settings/banks` | Settings, one tab each. `/settings` redirects to `/settings/profile`. | none |

The shell is the same on every route and belongs in the root layout:

```
SidebarProvider
├─ Sidebar side="left" collapsible="icon"     navigation between views
└─ SidebarInset
   ├─ header (sticky, 56px)                   SidebarTrigger, page title (h1), sync menu,
   │                                          theme toggle, scheme menu, page-panel toggle, user menu
   └─ row
      ├─ main (container "main")              the route's content, max width 72rem
      └─ PagePanel (320px)                    the route's settings, if it has any
```

- The left sidebar holds the three views, a sync summary, Settings and nothing else. The user menu is in the header, top right, with Profile, Site settings, Banks and sync, and Sign out. Each of the first three opens the matching Settings tab.
- Settings uses `Tabs` for the look, but each tab is a link to its route and the active tab follows the URL, so the user menu can open a tab directly. This is a proposal; plain client-side tabs under `/settings` would also work.
- The right panel is a slot that each route fills. Routes without settings (Settings itself) render no panel, and the header toggle disappears.
- `main` is a named container (`@container/main`). Content inside it responds to the width of `main`, because the two sidebars change that width independently of the viewport. Keep the `@…/main:` variants. Replacing them with viewport variants breaks the layout whenever a sidebar opens or closes.

## Responsive behaviour

Viewport breakpoints (Tailwind defaults) control the shell only. Two more things follow the viewport on purpose: inputs use 16px text below `md` so iOS does not zoom, and dialog footers stack below `sm`.

| Viewport | Left sidebar | Right panel | Header |
| --- | --- | --- | --- |
| below 768px (`md`) | Hidden. The trigger opens it as a `Sheet` from the left, 288px wide, over a dimmed page. This is what shadcn's `Sidebar` does on mobile. | Hidden. The sliders button opens it as a `Sheet` from the right, 320px wide. | Sync menu hidden. The sync summary is in the sidebar. |
| 768px to 1023px | Icon rail, 56px, labels hidden, `title` tooltips. The sync summary becomes one warning icon that opens the sync menu. | `Sheet` from the right. | Full |
| 1024px to 1279px (`lg`) | Expanded, 256px. The trigger collapses it to the rail. | `Sheet` from the right. | Full |
| 1280px and up (`xl`) | Expanded, 256px | Docked, 320px, sticky under the header, own scroll. The sliders button hides and shows it. | Full |

Container breakpoints on `main` control the content:

| Width of `main` | What changes |
| --- | --- |
| below 36rem (`@xl`) | Single column everywhere. Stat lists are 2 columns. Month tiles are 2 per row. Filter toggle group spans the full width. |
| below 42rem (`@max-2xl`) | Space savers: the day ruler labels only days 1, 5, 10, …; the chart's "Low" and "Salary" labels, the tab icons and the percentages in small treemap tiles are hidden; the account switcher spans the full width and its counter is for screen readers only. |
| `@xl` 36rem | Stat lists become 4 columns. Month tiles 3 per row. Settings fields sit in 2 columns. |
| `@2xl` 42rem | The transactions table shows its Date and Category columns. Below this width the date moves into the description line and the category picker sits under it. Charts get taller. Donut and legend sit side by side. |
| `@3xl` 48rem | Dashboard uses a 5-column grid: net worth and "Coming up" on the left (2 columns), banks and accounts on the right (3 columns), recent transactions full width below. Month tiles 4 per row. Calendar day cells show event names instead of dots, and the projected balance of each day. Forecast x axis shows month abbreviations instead of initials. |
| `@5xl` 64rem | Headline number and stat list share one row. Calendar chips show amounts and the agenda list under the calendar is hidden. Month tiles 6 per row. |

Touch: with `pointer: coarse`, buttons, inputs, tabs, toggle items, menu items and sidebar items grow to a 44px target. Checkboxes, radios and switches keep their size and get a larger hit area. shadcn's defaults are 32 to 36px, so add this to the components.

## Screens

### Dashboard (`/`)

Top to bottom:

1. `MonthTrend`. The signature element of the product. A `MonthPager` (previous, month name that opens a `MonthPicker` popover, next; next is disabled in the current month), a legend, the cash balance today with four stats, then the `BalanceTrendChart` and a `DayRuler`.
   - The chart is a stepped area (`type="stepAfter"`), because an account balance changes in steps, one per booking day. Solid line up to today, dashed projection to the month end, dotted line for the same days of the previous month, weekend columns shaded, a marker at today, the projected low and the next income.
   - The `DayRuler` is the x axis: one cell per day of the month, aligned with the chart columns, weekends tinted, today highlighted. When `main` is narrower than 42rem only days 1, 5, 10, … are labelled.
   - The y axis starts at zero. Do not truncate it. The point of the chart is how empty the account is getting.
2. `NetWorthCard`. Net worth, change since the last month end, a 12-month `NetWorthHistoryChart`, an `AllocationBar` (assets only) and the `NetWorthBreakdown`: cash, savings, investments (with paid-in amount and gain) and credit cards.
3. `AccountsCard`. One `BankGroup` per bank with its sync status, subtotal and accounts. Each account is an `Item`: type icon, name, type and masked number, balance, and one secondary figure. The three groups show three sync states: synced, approval needed (with an inline `Alert` and the primary action), and manual balances.
4. `UpcomingCard` and `RecentTransactionsCard`. Short lists that link to Forecast and Categories.

### Categories (`/categories`)

1. `SpendingCharts`. A period `Select` and `Tabs` with four views of the same data:
   - Share: `CategoryDonutChart` with the total in the centre and a legend with share and amount.
   - Ranking: `CategoryRankingChart`, horizontal bars, largest first, with the change against the same days of the previous month.
   - Over time: `CategoryTimelineChart`, stacked columns for six months.
   - Map: `CategoryTreemap`, tile area proportional to the amount. In the mockup it is a 12 by 6 CSS grid placed by hand. In the app use Recharts `Treemap` or compute the layout.
2. `TransactionsCard`.
   - `AccountSwitcher`: a `ButtonGroup` of previous, current account, next. The arrows cycle through "All accounts" and each account, wrapping at the ends. The middle button opens a grouped `Select` with the same options. A counter ("2 of 8") shows the position.
   - `TransactionFilters`: search (`InputGroup`) and a single-select `ToggleGroup` (All, No category, Pending) with counts.
   - `BulkActionBar`: appears when at least one row is selected. "Set category" opens the same `CategoryCombobox`.
   - `Table`: checkbox, date (sortable), description (payee, then a meta line), category, amount. Each row's category cell is a `CategoryPicker`. Clicking it opens the `CategoryCombobox` (`Popover` + `Command`): type to filter, pick to assign, and when the text matches nothing, offer "Create". Uncategorized rows show a dashed "Add category" picker.
   - Pending entries carry an outline `Badge` and stay visually distinct from booked ones.
   - Footer: range text and `Pagination`.
3. Right panel, `CategoryManager`. Categories work like labels:
   - Create: colour swatch button (opens `ColorSwatchGroup`), name input, Add.
   - List: one `CategoryRow` per category with colour dot, name, count and amount this month, and a `DropdownMenu` (Rename, Change colour, Delete).
   - Edit: the row turns into an inline form with name and colour. One row ("Leisure") is shown in this state.
   - Delete: `AlertDialog`. The transactions go back to Uncategorized.
   - Built-in categories (Uncategorized, Transfer) are listed apart, with a lock instead of a menu.
   - A category colour is one of the ten `--category-N` tokens, never a free colour, so charts stay legible in both themes.


### Forecast (`/forecast`)

1. `ForecastSummary`. Projected net worth at the horizon, change against today, four stats, and the `NetWorthForecastChart`: six months of actual net worth as a solid line, the forecast as a dashed line with a "likely range" band that widens over time, a marker at today, and a dot for each planned event. The horizon `ToggleGroup` (3, 6, 12, 24, 36 months) and the slider in the panel control the same value.
2. `ForecastMonthGrid`. One `ForecastMonthTile` per forecast month: month, a small stepped line of the cash balance in that month, net worth at the month end, the change, and the lowest cash balance. A month whose low falls under the warning threshold shows it with a warning icon. A flag marks months with a planned event. Selecting a tile sets the month of the calendar below.
3. `ForecastCalendar`. A Monday-first month grid. Each `ForecastDay` shows the day, from `@3xl` the projected cash balance at the end of that day, and its scheduled payments as chips: income, recurring payment, transfer to an own account, planned event. The day with the lowest balance is tinted and marked with an icon. Below `@5xl` an agenda list (`ForecastAgenda`) repeats the events with amounts, because the chips are too narrow for them. Below `@3xl` the chips become dots.
4. Right panel: horizon, spending basis (last month, 3-month average, 12-month average), assumptions (income, investment return, cash warning threshold), and the list of planned events.

### Settings (`/settings`)

`Tabs` with three sections. Profile: photo, name, email, language and region, first day of the week, password. Site settings: theme (light, dark, same as device), colour scheme, hide amounts, compact tables, start page, data export. Banks and sync: bank connections with status and actions, automatic sync, approval emails.

### Dialogs

| Dialog | Opened from | Content |
| --- | --- | --- |
| Add a bank (`Dialog`) | "Add bank" on the dashboard and in Settings | Bank, login name, PIN, nightly sync. The PIN is write-only: the API never returns it, so an edit form starts empty. |
| Approve the sync (`Dialog`) | Every "Approve" action | Steps for app approval, a waiting status with expiry, and a TAN field (`InputOTP`) as the alternative. |
| Delete category (`AlertDialog`) | Category menu | States the consequence and names the action on the buttons. |

On screens below `md` consider `Drawer` instead of `Dialog` for the first two.

## Component inventory

Install these with the shadcn CLI. "Change" lists what differs from the stock component.

| shadcn component | Used for | Change |
| --- | --- | --- |
| `sidebar` | Left navigation, mobile sheet, `SidebarTrigger` in the header | `collapsible="icon"`. Start collapsed between 768px and 1023px. |
| `button` | All actions | Add `active:scale-[0.96]` with a 150ms transition, and the 44px touch size. |
| `button-group` | Month pager, account switcher, calendar pager | none |
| `card` | Every content block | Denser than stock: `gap-4 py-5`, `px-5` on the parts, `shadow-xs`. |
| `badge` | Sync status, Pending | Add variants `success` (`border-positive/25 bg-positive-subtle text-positive`) and `warning` (`border-warning/45 bg-warning-subtle text-warning-foreground`). `destructive` uses `border-destructive/25 bg-destructive-subtle text-destructive`. |
| `alert` | Approval notice, load and sync errors | Add variant `warning`. `destructive` gets a `bg-destructive-subtle` fill. In both tinted variants the description is `text-foreground`, not muted. |
| `tabs` | Chart type, settings sections | 44px touch size. The active trigger is `bg-card` in light and `bg-accent` in dark. |
| `toggle-group` | Transaction filter, forecast horizon | `type="single" variant="outline"`. Radix renders the items as radios (`role="radio"`, `aria-checked`, `data-state="on"`). |
| `table` | Transactions | Head cells `text-xs text-muted-foreground`. Selected rows `bg-accent/60`. |
| `checkbox`, `switch`, `radio-group` | Selection, options | Unchecked border and track use `muted-foreground`, not `input`, to stay visible on white. Checkbox supports `indeterminate`. |
| `slider` | Forecast horizon | Set `aria-valuetext` ("12 months"). |
| `input`, `input-group`, `field`, `label` | Forms, search, unit suffixes | `bg-card` fill. 16px text below `md` so iOS does not zoom. |
| `input-otp` | TAN entry | none. The mockup draws six inputs; the real component is one input with six slots. |
| `select` | Period, account, history range, settings | `SelectGroup` with `SelectLabel` for accounts by bank. |
| `popover` + `command` | `CategoryCombobox` and the bank picker (shadcn's combobox pattern: an outline `Button` with `role="combobox"` as trigger) | none |
| `popover` | `MonthPicker`, colour swatch picker | none |
| `dropdown-menu` | User menu, sync menu, row and bank actions, scheme menu (`DropdownMenuRadioGroup` with `DropdownMenuRadioItem`) | none |
| `dialog`, `alert-dialog`, `sheet` | See above. `sheet` is the right panel below `xl`. | none |
| `item` | Accounts, recent and upcoming lists, category rows, agenda | none |
| `empty` | Empty states | Use the plain icon, not the tinted icon tile. |
| `skeleton`, `spinner` | Loading | none |
| `sonner` | Confirmation after an action, with Undo | The app builds the toast on Radix Toast (`radix-ui`) instead, because sonner injects a `<style>` element without a nonce, which the page CSP blocks. The element marked `Sonner` is one rendered toast. |
| `tooltip` | Icon-only buttons, the collapsed sidebar | none |
| `avatar`, `separator`, `pagination` | User, bank initials, dividers, table paging | Bank avatars are `rounded-md` with initials. Use bank logos only if they are licensed. `PaginationPrevious` and `PaginationNext` are outline buttons, small size. |
| `chart` | All charts | Series colours from the tokens below. |

## Custom components

| Component | Built from | Notes |
| --- | --- | --- |
| `PagePanel`, `PagePanelSection`, `PagePanelTrigger` | `aside` at `xl`, `Sheet side="right"` below | Slot filled per route. Remember docked or hidden per user. |
| `MonthTrend`, `MonthPager`, `MonthPicker`, `BalanceTrendChart`, `DayRuler` | Card, ButtonGroup, Popover, ChartContainer | See Dashboard. |
| `NetWorthCard`, `NetWorthHistoryChart`, `AllocationBar`, `NetWorthBreakdown` | Card, ChartContainer | Allocation covers assets only. Liabilities are a separate row. |
| `AccountsCard`, `BankGroup` | Card, Item, Badge, Alert | One group per bank connection. |
| `SyncStatusButton`, `SyncSummary` | DropdownMenu, Item | Same data, two places: header from `md`, sidebar always. |
| `SpendingCharts` and its four charts | Card, Tabs, ChartContainer | One data set, four views. |
| `TransactionsCard`, `AccountSwitcher`, `TransactionFilters`, `BulkActionBar` | Card, ButtonGroup, Select, InputGroup, ToggleGroup, Table | |
| `CategoryPicker`, `CategoryCombobox` | Button, Popover, Command | Picker states: assigned, empty. Combobox states: list with the current category checked, and no match (`CommandEmpty` plus a "Create" item; shown in the reference view). "Remove category" is a button under the list, not an option. |
| `CategoryManager`, `CategoryCreateForm`, `CategoryList`, `CategoryRow`, `ColorSwatchGroup`, `ColorSwatch` | Field, Input, Item, DropdownMenu, radio group | Row states: default, editing. |
| `ForecastSummary`, `NetWorthForecastChart`, `ForecastEventMarker` | Card, ToggleGroup, ChartContainer | |
| `ForecastMonthGrid`, `ForecastMonthTile` | Buttons with `aria-pressed` in a grid | Single select. Not a `ToggleGroup`: the tiles are too large and wrap. |
| `ForecastCalendar`, `ForecastCalendarGrid`, `ForecastDay`, `ForecastAgenda` | Custom grid, Item | Not the shadcn `Calendar`. That one picks dates. This one shows content per day. |
| `ThemeToggle`, `ThemeRadioCards` | Button, RadioGroup | Use `next-themes` with `attribute="class"`. Both write the same setting. The radio cards choose `light`, `dark` or `system`. The header toggle sets the opposite of what is showing, so it always leaves `system`. |
| `UserMenuTrigger` | Ghost icon `Button` around an `Avatar`, DropdownMenu | Header, top right. |
| `SchemeMenuTrigger`, `SchemeMenu`, `SchemeRadioCards`, `SchemePreview` | Button, DropdownMenu radio group, RadioGroup | Two switchers for the same setting: radio cards with a thumbnail under Settings, Site settings, and a shortcut menu in the header. Whether the header shortcut stays in the product is open. `SchemePreview` is a thumbnail drawn from tokens inside its own `data-scheme` scope. |
| `ChartLegend` | List | Line, dash and dot samples that match the series. In the app use `ChartLegend` from the shadcn chart component where it fits. |
| `DashboardPanel`, `CategoriesPanel`, `ForecastPanel`, `PlannedEventList` | PagePanelSection, Field, Item | The three fillings of the right panel. |
| `ProfileForm`, `AppearanceSettings`, `DataSettings`, `BankConnections`, `SyncSettings` | Card, FieldGroup, Item | The blocks of the Settings tabs. |
| `BankCombobox`, `ApprovalStatus` | Popover + Command, status row with Spinner | Parts of the two bank dialogs. |

## States

Hover, focus, active and disabled are defined once, in the components:

| State | Rule |
| --- | --- |
| Hover | Primary and destructive buttons go to 90% opacity. Outline and ghost buttons, menu items and assigned category pickers take `bg-accent text-accent-foreground`. The empty "Add category" picker takes `border-ring` and the normal text colour. Table rows take `bg-muted/60`. Month tiles take `border-ring`. |
| Focus | `outline: 2px solid var(--ring)` with a 2px offset by default, `--sidebar-ring` inside the sidebar. Three deliberate replacements, as in shadcn: text inputs, select triggers and OTP slots show `border-ring ring-3 ring-ring/35` instead of the outline; menu, select and command items show the `bg-accent` highlight; toggle items draw the outline inside their edge (offset −2px), because the group clips. Every focusable element shows one of these. Never ship one without. |
| Active (pressed) | Buttons scale to 0.96 for 150ms. |
| Selected, current | Navigation: `aria-current="page"`, `bg-sidebar-accent`, icon in `sidebar-primary`. Tabs: raised white pill. Toggle items: `bg-accent`. Table rows: `bg-accent/60` with a checked box. Month tile: `border-primary`, a ring and `bg-accent/50`. |
| Disabled | 50% opacity, no pointer events. Shown on the "next month" button and in the reference view. |
| Busy | The button is disabled, gets a `Spinner` in front, and its label names the running action ("Save profile" becomes "Saving"). |
| Invalid | `aria-invalid`, destructive border and ring, and a `FieldError` that says how to fix it. |

Motion: 120 to 220ms, ease-out, only for state changes (press, popover and dialog entry, sidebar and panel slide). No entrance animation on page load. `prefers-reduced-motion` turns all of it off.

Each data region needs these states. The reference view shows them:

| State | What to render |
| --- | --- |
| Loading | A `Skeleton` in the shape of the content. No spinner in the middle of a card. |
| Empty, confirmed | The period is fully synced and has no bookings. Say so and offer the previous period. |
| Empty, unknown | The sync is incomplete or stopped. Say up to when data exists and offer the action that completes it. This must never look like "confirmed empty". |
| Empty, first run | No bank connected yet. Explain and offer "Add bank". |
| Error | A destructive `Alert` in place of the content, with what failed, that the data is safe, and a retry. Never show raw server or bank text. |

Bank sync has six states. Each has a text label, and where it needs attention, an icon:

| State | Badge | Where the action is |
| --- | --- | --- |
| Synced | `success`, "Synced 12 min ago" | none |
| Syncing | `secondary` with a spinner | none |
| Approval needed | `warning` | "Approve sync" opens the approval dialog. The balances stay visible with the date they are from. |
| Failed | `destructive` | "Change login". Automatic sync pauses, so the account does not get locked. |
| Manual | `outline`, "Manual" | "Update balances" |
| Never synced | `outline` with a clock | "Sync now" |

## Colour schemes

The frontend has 7 colour schemes, and the user chooses one. The owner decided to keep all of them. Switch them with the palette button in the header or under Settings, Site settings. Mono is the default.

| Scheme | `data-scheme` | Light variant | Dark variant | Sidebar in light | Palette source |
| --- | --- | --- | --- | --- | --- |
| Mono | `mono` | Paper | Ink | dark | Own palette, neutral greys without a hue |
| Kanagawa | `kanagawa` | Lotus | Wave | tonal | kanagawa.nvim by rebelot, Lotus and Wave palettes |
| Catppuccin | `catppuccin` | Latte | Mocha | tonal | Catppuccin, Latte and Mocha flavours |
| Nord | `nord` | Snow Storm | Polar Night | dark | Nord by Arctic Ice Studio, nord0 to nord15 |
| Gruvbox | `gruvbox` | Light | Dark | tonal | gruvbox by morhetz, light and dark palettes |
| Rosé Pine | `rose-pine` | Dawn | Main | tonal | Rosé Pine, Dawn and Main variants as shipped in rose-pine/neovim |
| Petrol | `petrol` | Light | Dark | dark | Own palette |

How it works:

- The scheme is the `data-scheme` attribute on `<html>`. Light or dark is the `dark` class on the same element, as before. The two are independent, so every scheme has both variants.
- Each scheme is one pair of CSS blocks that set the same 30 variables: surfaces, text, `primary`, `border`, `input`, `ring`, `chart-1` to `chart-5` and the `sidebar-*` group. `mono` is the default and also sits in `:root` and `.dark`, so the page is styled without the attribute.
- The dark selector is `[data-scheme="x"]:is(.dark, .dark *)`. That form also lets a nested element carry its own `data-scheme`, which is how the scheme previews show their own colours inside any active scheme.
- The state colours (`destructive`, `positive`, `negative`, `warning` and their `-subtle` and `-foreground` partners) and the ten `category-N` colours are shared. They are in `:root` and `.dark` only and do not change with the scheme.
- No component or utility class refers to a scheme. Everything goes through the token names, so adding or dropping a scheme is a CSS change only.

To port: copy the blocks into the app's global stylesheet as they are, set `data-scheme` on `<html>` on the server from the stored user setting (a cookie, so the first paint is right), and keep `next-themes` for the `dark` class.

Rules every scheme meets, checked by script for each light and dark variant:

- Text is at least 4.5:1 on every surface it appears on: page, card, popover, muted, hovered and selected rows, sidebar, and the shared state surfaces.
- The shared green, red and amber text reaches 4.5:1 on the scheme's page, card and popover. This is what limits how dark a light page and how light a dark card may be.
- `primary` works both as a button fill with `primary-foreground` and as link text on the page and on a card.
- Chart line, control borders and the active sidebar icon reach 3:1 against what is behind them.

Where a published palette could not meet these rules, one value was moved and nothing else:

- Kanagawa: light card #f8f5dd is lotusWhite3 lightened, because Lotus has no tone above its background.
- Catppuccin: light card #f7f8fa is Base lightened, because Latte has no tone above Base and mauve text needs Base as the page.
- Nord: light card #f4f6f9 is nord6 lightened, because Nord has no tone above nord6.
- Nord: light primary #4a688f is nord10 darkened, because nord10 cannot carry text at 4.5:1 on a light surface.
- Nord: dark page #242933 is nord0 darkened, so that cards can use nord0 and red text stays readable.
- Rosé Pine: light muted text #625e7a is Subtle darkened, because Subtle reaches only 3.6:1 on Overlay.
- Rosé Pine: dark muted text #a19dbb is Subtle lightened, because Subtle reaches only 3.9:1 on a selected row.

Known weak spots:

- Kanagawa Lotus and Gruvbox light are both yellow-cream. The shared amber warning surface is hard to tell from their cards, so the approval notice relies on its border, icon and text there.
- Nord's dark variant is mid-dark by design. Its layers are close together.
- Mono has no accent hue. The state colours and the category palette are the only colour on the page.

## Design tokens

The values are in the `text/tailwindcss` style block of `index.html`, in `:root` (light) and `.dark`. This section explains what each group is for.

- `card` is a little lighter than `background` in both variants. Cards also have a border, because in some schemes that step is small.
- `primary` is used for primary actions, selection, focus and the main data series (`chart-1` has the same hue). It is not used for "good".
- The sidebar has its own palette (`--sidebar-*`). In light variants it is either a dark block or a tone darker than the page, depending on the scheme. It has a right border in `sidebar-border`. Sidebar text uses `sidebar-foreground` at full opacity, because the usual 70% label fails contrast on the tonal sidebars.
- `radius` is 0.5rem. Cards are `rounded-xl` (12px), controls `rounded-md` (6px), chips `rounded-sm` (4px).

Extensions to the shadcn token set:

| Token | Use |
| --- | --- |
| `positive`, `positive-subtle` | A change for the better: income, gains, and spending that fell against the comparison period. Text and icon, and the tinted surface behind them. |
| `negative` | A change for the worse: a balance that fell, spending that rose. Always text with a sign and an arrow icon. A single expense is not a change and is not coloured. |
| `warning`, `warning-foreground`, `warning-subtle` | Needs attention: approval needed, low cash. `warning` for dots and borders, `warning-foreground` for text and icons, `warning-subtle` for surfaces. On the sidebar the warning icon takes the sidebar text colour and only the dot is `warning`, because neither warning tone is readable on every sidebar. |
| `destructive-foreground`, `destructive-subtle` | Text on destructive buttons, and the surface of destructive alerts and badges. |
| `category-1` to `category-10` | The palette a user picks a category colour from. Used as dots, chart fills and tints (`/15` fill with a `/50` border). Never as a text colour. |
| `chart-1` to `chart-5` | Series that are not categories. `chart-1` balance and net worth, `chart-2` investments, `chart-3` credit cards, `chart-4` savings, `chart-5` planned events. |

Type: IBM Plex Sans in 400, 500 and 600. Self-host the font files in the app instead of loading them from Google Fonts. The scale is fixed, not fluid:

| Role | Classes |
| --- | --- |
| Headline amount | `text-3xl font-semibold tracking-tight tabular-nums`, cents in `text-muted-foreground` |
| Page title (h1) | `text-xl font-semibold tracking-tight` |
| Card title, panel heading (h2) | `text-base font-semibold` |
| Body, controls, table cells | `text-sm` |
| Meta lines, axis labels, badges | `text-xs`, usually `text-muted-foreground`. Nothing is smaller than 12px. |

Every number that can change or sits in a column uses `tabular-nums`.

Icons: lucide, stroke width 1.75, 16px next to text. One weight everywhere.

## Formatting rules

- Amounts: `Intl.NumberFormat` with the user's locale and the account currency. The mockup shows `en` formatting with euro: `€1,234.56`.
- Sign: expenses carry a true minus (`−`, U+2212), income and gains a plus. Income is `text-positive`. Expenses stay in the normal text colour.
- Changes over time get an arrow icon and a sign, so the direction does not depend on colour.
- Account numbers are masked to the last four digits (`••4821`). Never render a full IBAN in a list.
- Dates: day and abbreviated month (`18 Nov`), with the year only when it differs from the current one.
- Stale data is labelled with its date ("These balances are from Monday 16 Nov"), not hidden.

## Accessibility

- One `h1` per route, in the header. Cards are `section` elements labelled by their `h2`.
- Charts have a text alternative (`title` and `desc`, or `aria-label`) that states the main finding. Keep that when moving to Recharts.
- Status is never colour alone: every badge has text, deltas have an arrow and a sign, the low-cash day has an icon.
- The transactions table keeps real table semantics at every width.
- Icon-only buttons have an `aria-label`. A control that shows its value (select triggers, the account switcher) includes that value in its accessible name.
- The roles in the markup are the ones the shadcn and Radix components render: `tablist` and `tab`, `radiogroup` and `radio` for single-select toggle groups, `listbox` and `option` for selects and the category list, `combobox` for the two search-and-pick triggers, `slider` on the slider thumb.
- DOM order is reading order. On the dashboard that is: trend, net worth, banks and accounts, coming up, recent transactions.

## What the mockup fakes

- Popovers and menus use the native `popover` attribute with CSS anchor positioning, dialogs use `<dialog>`. Use the shadcn components. They add focus management and keyboard navigation that the mockup does not have.
- The mobile sidebar and right panel slide in without a focus trap. `Sheet` adds one.
- Select triggers are buttons. The slider is a static picture. Checkboxes and switches toggle but change nothing.
- There is no keyboard handling inside composite widgets: no arrow keys in tabs, toggle groups, menus, selects or the category list, and no roving `tabindex`. The shadcn components bring it.
- The TAN field is six separate inputs. `InputOTP` is one input drawn as six slots.
- Each transaction row contains its category picker twice, once per layout. Render it once.
- Charts are hand-placed SVG. Use the shadcn `chart` component with Recharts.
- "Today" in the mockup is Wednesday 18 November 2026, so the month chart shows both history and projection.
- The script at the end switches views, tabs and toggle items, applies the theme and the colour scheme from the header or the Settings radios and stores both in `localStorage`, opens the sidebar and the right panel, opens dialogs, cycles the account label, and keeps `aria-expanded` and the indeterminate checkbox in step. None of it is application logic.

## Third-party material

- The icon sprite in `index.html` contains icons from Lucide (ISC License, some icons MIT from Feather). The licence text is in `COPYING.lucide`.
- The compiled CSS block contains Tailwind CSS's base styles and utilities (MIT License). The licence text is in `COPYING.tailwindcss`.
- The colour schemes use colour values from the palettes named under [Colour schemes](#colour-schemes).
- IBM Plex Sans is loaded from Google Fonts and is not part of this folder.

## Checks that were run

The markup was checked with `@shadcn/lint` 0.2.5. The linter reads JSX, Vue and Svelte, not HTML, so the `<body>` was wrapped in a Vue `<template>` and the Tailwind block was written to a CSS file next to it, both with unchanged line numbers. ESLint ran with `vue-eslint-parser` and these rules at `error`: `no-raw-colors`, `no-arbitrary-values`, `no-inline-styles`, `no-unknown-classes`, `require-static-classes` and `no-restyle`. Result: 0 errors, 0 warnings.

Two limits of that check: `no-restyle` has nothing to check, because a static page has no real components, and the linter does not read CSS, so the mockup-only `components` layer is not covered.

Also run on the final file:

- `html-validate` with its recommended rules: 0 errors. Every `id` is unique and every `for`, `aria-labelledby`, `aria-describedby`, `aria-controls` and `popovertarget` points at an existing element.
- Text contrast, measured in the rendered page for every visible text node on each screen, in all seven colour schemes, both themes, at 1440px and 390px (34,986 text nodes): no pair below 4.5:1 (3:1 for large text).
- Horizontal overflow at 390px and 360px: none on any screen.
- The inlined CSS against Tailwind's in-browser build of the same source: identical computed styles and positions for every element, on all five views, at 1440px and 390px, in four scheme and theme combinations (Mono light, Kanagawa dark, Gruvbox light, Nord dark). With every network request blocked the page still renders fully styled.
