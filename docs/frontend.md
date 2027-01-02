# Frontend design guide

This guide holds the design rules of the web app: the shell, the breakpoints, how our shadcn/ui components differ from stock, states, colours, formatting and accessibility. Read the section for what you change, and update it when you change a rule. Paths such as `lib/format.ts` are under `frontend/src/`. [Architecture](architecture.md#web-app) describes the modules and data flow, [Development](development.md#frontend) how to run the app and its checks. The [screenshots](screenshots/README.md) show every page.

## Routes and shell

| Route | Page | Right panel |
| --- | --- | --- |
| `/` | Dashboard. A page load at `/` opens the account's start page instead when that is Categories or Forecast. | Layout, trend and net worth options |
| `/categories` | Categories | Layout, category manager, automatic categories, chart option |
| `/forecast` | Forecast | Layout, horizon, spending basis, assumptions, monthly payments, planned events |
| `/goals` | Goals | none |
| `/settings/profile`, `/settings/site`, `/settings/banks` | Settings, one tab each. `/settings` redirects to `/settings/profile`. | none |
| `/admin/instance`, `/admin/users` | Administration, one tab each, for admins only. `/admin` redirects to `/admin/instance`. | none |
| `/setup`, `/sign-in`, `/register`, `/change-password` | One centred card under the brand mark, outside the shell | none |

`/categories?filter=uncategorized` opens Categories to sort bookings: the transactions table starts with the No category filter and its heading takes the focus. The parameter then leaves the URL. Any other value changes nothing.

The shell is the same on every signed-in page:

```
SidebarProvider
├─ AppSidebar                                navigation between pages
└─ SidebarInset
   ├─ ProductIdBanner                        for admins while no FinTS product ID is set
   ├─ AppHeader (sticky, 56px)               sidebar trigger, page title (h1), sync menu,
   │                                         theme toggle, page-panel toggle, account menu
   └─ row
      ├─ main (container "main")             the page's content, max width 72rem
      └─ PagePanel (320px)                   the page's settings, if it has any
```

- The left sidebar holds the four pages under Views, the sync summary and Settings, and nothing else. The account menu in the header opens each Settings tab, Administration for admins, and Sign out.
- Settings and Administration use `Tabs` for the look, but each tab is a link to its route and the active tab follows the URL.
- A route sets its title and its panel as `staticData` (`lib/route-meta.ts`). A route without a panel has no toggle in the header.
- `main` is a named container (`@container/main`), and so is every card on the card grid (`@container/card`). Content follows the width of its container, because the two sidebars and the user's own card widths change that width independently of the viewport. Use the `@…/main:` and `@…/card:` variants for content. Viewport variants there break the layout whenever a sidebar opens or a card gets narrower.

## Responsive behaviour

Viewport breakpoints (Tailwind's defaults) control the shell. Dialogs, sheets and toasts render outside `main`, so they use viewport variants too; an `@…/main:` variant never applies in them. Inputs also follow the viewport on purpose: their text is 16px below `md` so that iOS does not zoom.

| Viewport | Left sidebar | Right panel | Header |
| --- | --- | --- | --- |
| below 768px (`md`) | Hidden. The trigger opens it as a sheet from the left, 288px wide. | Hidden. The sliders button opens it as a sheet from the right, 320px wide. | No sync menu; the sync summary is in the sidebar. |
| 768px to 1023px | Icon rail, 56px, with the labels as tooltips. The sync summary is one icon that opens the sync menu. | Sheet from the right | Full |
| 1024px to 1279px (`lg`) | Expanded, 256px. The trigger collapses it to the rail. | Sheet from the right | Full |
| from 1280px (`xl`) | Expanded, 256px | Docked, 320px, sticky under the header, with its own scrolling. The sliders button hides and shows it, and the choice is saved per page. | Full |

The width of `main` controls the page:

| Width of `main` | What changes |
| --- | --- |
| below 28rem (`@max-md`) | The actions of a bank row stand on a line of their own, and the buttons of the Bank connections card under its description. |
| from 36rem (`@xl`) | Wider gaps between cards. Settings fields stand in two columns and tab lists shrink to their content. |
| from 42rem (`@2xl`) | The bar of the layout's edit mode fits on one line. The colour schemes stand three in a row. |
| from 48rem (`@3xl`) | The card grid has ten columns. Below that, the cards stand in one column in the layout's own order for narrow screens. Goal cards stand in two columns instead of one. |

The width of a card controls what the card shows:

| Width of the card | What changes |
| --- | --- |
| below 42rem (`@max-2xl`) | Space savers: the day ruler labels only days 1, 5, 10 and so on, the month trend shows only today's dot without its tags, the forecast chart drops its Today tag, the chart tabs lose their icons, the Flow chart names its nodes without amounts, and the account switcher takes the full width with its counter for screen readers only. |
| from 36rem (`@xl`) | Stat lists have four columns instead of two. The forecast summary has three while the model makes the cash, because its longest label does not fit in a quarter. Month tiles stand three in a row instead of two. The four transaction filters stand in one row and shrink to their content. Below that, they stand two by two. |
| from 42rem (`@2xl`) | The transactions table shows its Date, Category and Goal columns. Below that, the date stands in the description cell and the controls for the category and the goal under it. In the Category column, the Automatic badge and Confirm stand under the picker. The donut and its legend stand side by side, a ranking row fits on one line, and charts get taller. |
| from 48rem (`@3xl`) | The Automatic badge and Confirm stand beside the category picker, or only from 56rem (`@4xl`) while the table has a Goal column. Month tiles stand four in a row. Calendar days show the names of their entries instead of dots, and their balance or projected cash. The forecast's x axis shows month abbreviations instead of initials. |
| from 64rem (`@5xl`) | The headline amount and its stat list share one row. The Category column cuts a long name off at 16rem instead of 11rem. Calendar chips show amounts, and the list of entries under the calendar goes; at the calendar's small size, or at a set height without room for four weeks, the list stands in place of the grid at every width. Month tiles stand six in a row. The donut's legend has two columns. |

With `pointer: coarse`, buttons other than links, inputs, select triggers, tabs, toggle items, menu items and sidebar items grow to a 44px target. Checkboxes and switches keep their size and get a hit area of that size. One control misses the rule today: the button that sorts the transactions table by date.

Wrap a name or a bank text that can be cut off in `FullText`, inside `ItemTitle` and `SelectTrigger` too. Do not use `truncate`, `line-clamp` or a `title` attribute for one. Text that wraps needs nothing. In the Flow chart only the names are `FullText`; the nodes and bands keep the chart's own tooltip.

### Cards of a set height

From 48rem of `main`, the user can give a card a height, so a card has to work at any height from its smallest one (`rows` in `lib/card-layout/card-types.ts`):

- Build a card with `GridCard`: the title and the controls beside it go into `header`, everything else into the children, which scroll.
- Style what differs at a set height with the `set-height:` variant. Without it the card must look as it does on a page that was never edited.
- Let a chart grow: `fill` on `ChartContainer` with a `set-height:min-h-*`, and `set-height:flex set-height:grow set-height:flex-col` on each element between it and the card.
- Choose the smallest height so that the title and the main figure show without scrolling at the card's smallest width.
- Let a skeleton that stands for a chart grow like the chart. Other loading, empty and error states need nothing, because the card keeps its height.

## Component inventory

`frontend/src/components/ui/` holds the shadcn/ui components. This table lists what differs from the stock component; the comment at the top of each file gives the exact classes. A component without a row has no design change. Keep these changes when you update a component with the shadcn CLI.

| Component | Used for | Change |
| --- | --- | --- |
| `sidebar` | Left navigation and its trigger in the header | 56px icon rail. Labels stay for screen readers on the rail. Focus outlines use `sidebar-ring`. No state cookie. The inset is a `div`, because the app's `main` sits inside it. |
| `button` | All actions | Scales to 0.96 while pressed, over 150ms. 44px touch size. The global focus outline instead of a ring. A busy button takes `aria-disabled` instead of `disabled`, so it keeps the focus. |
| `card` | Every content block | Denser: `gap-4 py-5`, `px-5` on the parts, `shadow-xs`. |
| `badge` | Sync state, Pending, Manual, Not counted, goal status, Automatic, and You, Admin and Disabled on the Users tab | `rounded-md`. Added variants `success` and `warning`; `destructive` is tinted instead of filled. |
| `alert` | Approval notice, load and sync errors | Added variant `warning`; `destructive` gets a `bg-destructive-subtle` fill. In both, the description is `text-foreground`, not muted. |
| `tabs` | Chart type, settings and admin sections | 44px touch size. The active trigger is `bg-card` in light and `bg-accent` in dark. The global focus outline instead of a ring. Less padding in a narrow card of a set height, so five labels fit beside its scrollbar. |
| `toggle`, `toggle-group` | Transaction filter, forecast horizon, calendar entries | `rounded-md` like the other controls. The pressed item is `bg-accent`. The focus outline sits inside the edge, because a joined group clips it. Added `pairs` on the group: four joined items stand two by two in a card narrower than 36rem. |
| `table` | Transactions | Head cells are `text-xs text-muted-foreground`. Rows are `bg-muted/60` on hover and `bg-accent/60` when selected. `data-density="compact"` tightens them for compact tables. |
| `checkbox`, `switch`, `radio-group` | Selection, options | Unchecked borders and tracks use `muted-foreground` instead of `input`, to stay visible on a card. Checkboxes support `indeterminate`. |
| `slider` | Forecast horizon, brightness of a category colour | 6px track and 16px thumb in the theme's tokens, with a larger touch area. The brightness slider has a 12px track and a 20px thumb. `thumbProps` reaches the thumb, which carries the name and the `aria-valuetext`. |
| `input`, `input-group`, `select` | Forms, search, unit suffixes, period and account choices | `bg-card` fill. 16px text below `md`. Focus is a border and a ring instead of the outline. 44px touch size. |
| `field` | Form layout | Descriptions and errors in `text-xs`. An invalid field marks its control and its error, not its label. |
| `command` | The category list and the goal list, in a `popover` | A flat search row with a bottom border. Items look like menu items. |
| `dropdown-menu` | Account menu, sync menu, row and card menus | Items use `gap-2 px-2 py-1.5` with a muted leading icon and a 44px touch size. |
| `dialog`, `alert-dialog`, `sheet` | Forms and choices, confirmations, the phone sidebar and the page panel | A confirmation states the consequence, and its button names the action. The overlay dims with a token instead of `bg-black/10`. Titles are semibold. On close, the focus returns to whatever opened it. A dialog scrolls inside the viewport; in the calendar's day dialog only the entries scroll, in the item picker of Add card only the items, and in a transaction's details everything except Close. Added `DialogBackdrop`, for a dialog with `modal={false}`; it keeps the wheel and a swipe off the page. |
| `item` | Accounts, entries, category rows, bank rows | A group is a real list (`ul`). The media stays centred in the row. Added size `dense` for the rows of the page panels, the calendar's list of entries and the goal bookings dialog, and `clamp`, which the calendar's day dialog turns off so that long bank text shows in full. |
| `empty` | Empty states | The plain icon, not the tinted tile, inside a dashed border. |
| `toast` | Confirmation after an action, with Undo where it can be undone, the result of a sorting run or a forecast run, and a failed change that showed at once | Built on Radix Toast instead of sonner, because sonner injects a `<style>` element without a nonce, which the page CSP refuses. |
| `avatar` | The user | Initials on `bg-secondary`, and an `xl` size for the profile form. Banks have a square `rounded-md` mark with initials instead; use bank logos only if they are licensed. |
| `pagination` | Transactions table, goal bookings dialog | Previous and Next are small outline buttons that always show their text. |
| `chart` | Every chart drawn with Recharts | Series colours reach the chart through the container's `style` attribute instead of a `<style>` element, which the page CSP refuses. Added `fill`: the chart takes the height that is left in a card of a set height. |

Before you add a component or a library, check that it does not inject a `<style>` element: the page's `style-src` allows only the app's own files and elements with the page's nonce.

## Custom components

| Component | Notes |
| --- | --- |
| `PagePanel`, `PagePanelSection`, `PagePanelTrigger` | A docked `aside` from 1280px, a sheet below that. The pages that have one fill it (`DashboardPanel`, `CategoriesPanel`, `ForecastPanel`), and the first section starts the layout's edit mode. `DashboardPanel` leaves out what changes nothing for the user: Count investments without a depot or a manual securities account of their own, Subtract credit cards without a credit card account of their own, and the trend accounts while the list holds a single one that is in the trend. A switch that is left out keeps its stored value. |
| `CardGrid` and the parts in `components/layout/` | The cards of the Dashboard, Categories and Forecast pages, which the user can move, resize, delete and add. While the layout is edited, a dashed frame holds each card and its bar. The bar has the grip, the name and the menu. On the ten columns it stands in the gap above the card. The pill on the right edge changes the width, the one on the bottom edge the height. Delete is the last entry of the menu, in the destructive colour, and asks for no confirmation, because Cancel brings the card back. [Architecture](architecture.md#card-grid) describes how it works. |
| `AccountCard`, `DepotCard`, `CategoryCard`, `MonthSpendingCard`, `ToSortCard`, `NetWorthForecastCard` | The dashboard's cards that only Add card offers. A figure that another page or card shows too comes from the same code there and here, so the two never disagree. The first three show one item each, which the user picks when adding the card and changes from its menu. |
| `SyncStatusMenu`, `SyncSummary`, `SyncStateBadge`, `SyncDot` | The same sync state in the header, the sidebar, the dashboard and Settings. |
| `BalanceTrendChart`, `DayRuler` | A stepped line (`stepAfter`), because an account balance changes in steps. Solid up to today, dashed for the projection, dotted for the month before. In the current month, the days after the last read day through today hold the current balance, so the line has no gap before today. The y axis starts at zero, or at the lowest balance below it. Do not truncate it: the chart shows how empty the account is getting. The day ruler is the x axis, with one cell under each day's column. |
| `NetWorthHistoryChart`, `AllocationBar` | A month end that leaves out items without a balance draws as a dashed outline, so a partial sum never reads as a drop. The allocation bar covers assets only; credit cards are a separate row. |
| `FullText` | Text that can be cut off: on one line, or on two with `lines={2}`. Where a part is hidden, a tooltip shows the full text after the pointer has rested on it for a second, and at once when the keyboard focuses the control it stands in or labels. Each text waits its own second. |
| `SpendingCharts` | One set of figures in five views: Share, Ranking, Over time, Map and Flow. The card opens on Flow, and the choice is not stored. A category has its exact colour in all of them, with a thin black outline. A slice too thin for the outline is drawn without it. Under text, in the tiles of Map and the bands of Flow, the colour is a faint tint, and the bands have no outline. In Over time, a partly synced month is faint. They count every bank account the user owns except the savings accounts, or all of them when there is no other kind. Flow names the savings accounts that money came from ("From Rainy day") or went to ("To Rainy day"), puts every other transfer under other accounts, both in `muted-foreground`, and ends with what was left over (`positive`) or came from the balance (`negative`). While Flow is open, the coverage note also looks at the savings accounts. |
| `CategoryCell` | What a booked row of the transactions table shows of its category: the picker, the Automatic badge with Confirm for a category that Fylgja set, and the chip of a suggestion. Confirm is an outline button with a check, as high as the picker. Its toast says "Confirmed" and has no Undo. Choosing the category that the row already has does the same. The selection bar has a Confirm for the automatic rows among the ticked ones. |
| `TransactionDialog` | The details of a row in the transactions table, which a click on the row or its description opens. It has the controls for category and goal from the table and stays open after a choice, also when the row leaves the list. Fields without a value are left out. It is not modal, so the toast and its Undo work beside it, and Escape closes the one that has the focus. |
| `SuggestionChip` | A suggested category: a dashed chip with the category's dot, its name and a question mark, which stays when the name is cut off. A click accepts it, with the same toast and Undo as a pick. In the table the picker stands beside it as a plus. The To sort card shows the chip alone, at its large size or where its list fits. |
| `CategoryPicker`, `CategoryCombobox` | A row's category as a dot and a name, or a dashed "Add category", which is only a plus beside a suggestion. Without a match, the list offers to create the category. "Remove category" is a button under the list, not an option in it. |
| `GoalPicker`, `GoalCombobox`, `SelectionGoalActions` | The savings goal of a row in the transactions table: its name with the goal icon, or a dashed icon button. It shows only while the user has an active goal that takes bookings, and only on rows that such a goal takes or that have a goal. A row on an archived goal offers the active goals that take it, if any, and "Remove from goal". A pick shows at once and goes back with a toast when the write fails. The selection bar offers the goals that take every ticked row. |
| `CategoryManager`, `ColourPicker` | One row is edited at a time. The built-in Uncategorized and Transfer are listed apart, with a lock instead of a menu. The picker has a wheel for hue and saturation, a brightness slider, a hex field with Reset and ten quick picks. It changes only the form, and Add or Save stores the colour. The wheel always shows full brightness, and the swatch shows the chosen colour. Colours of other categories have a white dot. A hex text that is no colour shows a message at the field and is not saved. |
| `AutomaticCategories` | The panel's switch for new bookings and Sort older bookings, for a user with a bank account of their own. The switch shows its new position at once and goes back with a toast when the write fails. "12 of 20 payees sorted" shows only until there are enough payees, and "Suggestions are not available" only when the last run that asked the model got no answer. While the switch is off, the button is gone. Sort older bookings asks first, because it changes past months. |
| `ForecastSummary` | The headline and its stat list. While the model makes the cash, the list also shows "Cash history" and, once the model has replayed the past, "Average miss after 30 days". |
| `SpendingBasisField`, `UpdateForecast` | The panel's spending basis as radio cards. The second line of Automatic says what makes the cash: the model with the length of its history, or else the longest average that the history fills. While another basis is checked it always names that average, because the API then does not tell the model's history. Under the cards, while Automatic is checked and the model is enabled, stands Update forecast, and "The model did not answer" above it after a failed run. |
| `AssumptionFields` | The panel's monthly income, yearly return and cash warning. The monthly income shows only while the averages make the cash, because the model continues the real income by itself. When the model's forecast arrives while the user is typing an income, the field stays until the focus leaves it. |
| `MonthlyPayments` | The panel's list of the monthly payments on the cash accounts, the dismissed ones last and muted. A row's menu offers Confirm and Dismiss, Dismiss and Undo confirmation for a confirmed payment, or only Restore for a dismissed one. A choice shows at once and goes back with a toast when the write fails. |
| `NetWorthForecastChart` | Solid for past net worth and dashed for the forecast, with a band for the likely range and a dot in each month with a planned event. |
| `ForecastMonthTile` | A button with `aria-pressed`. The tiles are not a `ToggleGroup`, because they are large and wrap. |
| `ForecastCalendar` | Our own grid, not the shadcn `Calendar`: that one picks a date, this one shows what happens on each day. Entries up to today are filled and later ones have an outline: dashed on a chip, solid on a dot, where dashes are not legible. A dot's shape gives the kind of its entry, except that income and a recurring payment are both round, and the legend shows the marks of the current width. A day has room for three chips, or two and the count of the others, and for six dots, or three and the count. Each day of the month is a button over its whole cell. It opens `ForecastDayDialog` with what the switch lets through: under Recurring the monthly payments, income and transfers of the day, under All every transaction, today's pending ones included. Planned events stand below them in both, and the balance is that of the whole day. For a day whose cash the model makes, the dialog also gives the likely range under the projected balance. |
| `GoalCard`, `GoalBar` | A savings goal. The badge names its status: On track and Reached are `success`, Behind and Overdue `warning`, Unavailable `outline`, and an open goal has none. The bar has the same colour in every state, is full from 100 percent on and empty below zero, and stays empty while amounts are hidden, when the percentage goes too. |
| `GoalBookingsDialog` | The bookings tagged to a goal, ten a page. Amounts show as they count towards the goal, so money that left an account carries a plus on a goal kept elsewhere. When Confirm or Remove takes its own button away, the focus moves to Remove of the same row, else of the row that took its place, else of the last row, else to the title. An archived goal only lists its bookings. |
| `ThemeToggle` | Saves the opposite of what the page shows, so it always leaves "Same as device". |
| `SchemePreview` | A small picture of the app in one colour scheme, drawn from tokens inside its own `data-scheme`. |

## States

The components define hover, focus, active and disabled once:

| State | Rule |
| --- | --- |
| Hover | Primary and destructive buttons go to 90% opacity. Outline and ghost buttons and menu items take `bg-accent text-accent-foreground`. Table rows and calendar days take `bg-muted/60`, the lowest day `bg-warning/10`, and month tiles `border-ring`. |
| Focus | `outline: 2px solid var(--ring)` with a 2px offset, `--sidebar-ring` in the sidebar. Text inputs, select triggers, checkboxes, radios, switches, sliders, month tiles, `item` rows and the link in the product ID banner show a ring instead; menu, select and command items show the `bg-accent` highlight; toggle items and calendar days draw the outline inside their edge. Give every new control one of these. Two parts have none today: the search field of the category and goal lists, and the panel of a tab. |
| Active (pressed) | Buttons scale to 0.96 over 150ms, month tiles to 0.98. |
| Selected, current | Navigation has `aria-current="page"`, `bg-sidebar-accent` and its icon in `sidebar-primary`. Toggle items take `bg-accent`, table rows `bg-accent/60` with a checked box, and the month tile `border-primary`, a ring and `bg-accent/50`. Today in the calendar has `aria-current="date"` and its number in a `bg-primary` pill. |
| Disabled | 50% opacity. Buttons, tabs, toggle items and menu items ignore the pointer; form controls show `cursor-not-allowed`. A control at the end of its range, such as the next-month button in the current month, uses `aria-disabled` so that it keeps the focus. |
| Busy | The button shows a `Spinner`. Let its label name what is running: "Change password" becomes "Changing password". The dialogs for goals, categories and planned events keep their label today. "Sorting older bookings" and "Updating forecast" stay until the run ends, also for a run that a sync started. While a row's category is being saved, its chip and its Confirm are only dimmed. |
| Invalid | `aria-invalid`, a destructive border and ring, and an error that says how to fix it. |

Motion lasts 100 to 200ms and marks changes of state only, such as a press, an opening dialog or a moving panel. A page has no entrance animation; only skeletons and spinners move while it loads. `prefers-reduced-motion` turns all of it off.

Each part of a page that loads data needs these states:

| State | What to show |
| --- | --- |
| Loading | A `Skeleton` in the shape of the content. No spinner in the middle of a card. |
| Empty, confirmed | The period is fully synced and has no bookings. Say so. |
| Empty, unknown | The period is not fully synced. Say so, and name the days that are synced (Categories and the dashboard's spending cards) or offer Sync now (Cash balance). This must never look like a confirmed empty period. |
| Empty, first run | The user sees no account at all. Offer Add bank, as the Dashboard and Categories do. Goals links to it, and Forecast says only that it has no forecast. |
| Error | A destructive `Alert` in place of the content: what failed, that the data is safe, and Try again. Never show raw server or bank text; `lib/auth-messages.ts` holds the fixed messages. |

Changing an option never brings back a loading state. The card keeps its previous figures, with `aria-busy` on its section, until the new answer arrives (`placeholderData` in the read). If the new read fails, the error takes their place. Keep previous figures only where the card's name still fits them: another month in the Cash balance card and another account in an Account card load from the start.

A bank login has one of five sync states (`lib/sync-state.ts`), and a manual bank has its own badge. Each badge has a text, and an icon where it needs attention:

| State | Badge | Usual next action |
| --- | --- | --- |
| Synced | `success`, "Synced 12 minutes ago"; `outline` for a bank whose login someone else holds | Sync now |
| Syncing | `secondary` with a spinner | none |
| Approval needed | `warning` | Sign in to ING. The balances stay visible with the day they are from. |
| Sync failed | `destructive` | What the failure needs: Sign in to ING, Add login, Recover or Sync now |
| Never synced | `outline` with a clock | Sync now, or Choose accounts while no account or depot is tracked |
| Manual | `outline` | Update balances |

`primaryActionOf` in `lib/bank-login-action.ts` picks the action from the login's details, not from the badge, and the first match wins: a running sync, which offers nothing, a sign-in that ING waits for or will soon need, a missing or unreadable login name and PIN, an interrupted run, no tracked account or depot, and otherwise Sync now. A synced login can therefore also ask for a sign-in.

## Colour schemes

The app has seven colour schemes, and each account chooses one under Settings → Site settings. Mono is the default.

| Scheme | `data-scheme` | Light variant | Dark variant | Sidebar in light | Palette source |
| --- | --- | --- | --- | --- | --- |
| Mono | `mono` | Paper | Ink | dark | Own palette, neutral greys without a hue |
| Kanagawa | `kanagawa` | Lotus | Wave | tonal | kanagawa.nvim by rebelot, Lotus and Wave palettes |
| Catppuccin | `catppuccin` | Latte | Mocha | tonal | Catppuccin, Latte and Mocha flavours |
| Nord | `nord` | Snow Storm | Polar Night | dark | Nord by Arctic Ice Studio, nord0 to nord15 |
| Gruvbox | `gruvbox` | Light | Dark | tonal | gruvbox by morhetz, light and dark palettes |
| Rosé Pine | `rose-pine` | Dawn | Main | tonal | Rosé Pine, Dawn and Main variants as shipped in rose-pine/neovim |
| Petrol | `petrol` | Light | Dark | dark | Own palette |

- The scheme is the `data-scheme` attribute on `<html>`, and light or dark is the `dark` class on the same element. The two are independent, so every scheme has both variants.
- Each scheme is one pair of CSS blocks in `styles/app.css` that set the same 30 variables: surfaces, text, `primary`, `border`, `input`, `ring`, `chart-1` to `chart-5` and the `sidebar-*` group. `mono` also sits in `:root` and `.dark`, so a page without the attribute is styled too.
- The dark selector is `[data-scheme="x"]:is(.dark, .dark *)`. In that form a nested element can carry its own `data-scheme`, which is how the scheme previews show their own colours inside any active scheme.
- The state colours and the outline of category colours are the same in every scheme. They are set in `:root` and `.dark` only.
- Components never name a scheme; everything goes through the tokens. In the web app, only the stylesheet and `lib/colour-schemes.ts` list the schemes. A new scheme also needs an entry in the backend's `preferences/preference-values.ts` and in `tests/contrast.spec.ts`.

### Contrast rules

The app aims for these ratios in every scheme, in light and dark:

- Text has 4.5:1 on the surface it stands on: the page, cards, popovers, muted areas, hovered and selected rows, the sidebar, tinted category tiles and Flow bands, and the shared state surfaces.
- The shared green, red and amber text has 4.5:1 on the scheme's page, card and popover. This limits how dark a light page and how light a dark card can be.
- `primary` works as a button fill under `primary-foreground` and as link text on the page and on a card.
- The main chart line, the active sidebar icon, and the unchecked checkboxes, radios and switches have 3:1 against what is behind them.

`frontend/tests/contrast.spec.ts` measures a list of such pairs, and it sees only the pairs on its list. When you put text on a new surface, add the pair at the real opacity.

Where a published palette could not meet the rules, one value moved and nothing else:

- Kanagawa: the light card `#f8f5dd` is lotusWhite3 lightened, because Lotus has no tone above its background.
- Catppuccin: the light card `#f7f8fa` is Base lightened, because Latte has no tone above Base and mauve text needs Base as the page.
- Nord: the light card `#f4f6f9` is nord6 lightened, because Nord has no tone above nord6.
- Nord: the light primary `#4a688f` is nord10 darkened, because nord10 cannot carry text at 4.5:1 on a light surface.
- Nord: the dark page `#242933` is nord0 darkened, so that cards can use nord0 and red text stays readable.
- Rosé Pine: the light muted text `#625e7a` is Subtle darkened, because Subtle reaches only 3.6:1 on Overlay.
- Rosé Pine: the dark muted text `#a19dbb` is Subtle lightened, because Subtle reaches only 3.9:1 on a selected row.

Known weak spots:

- The borders of inputs, select triggers, outline buttons and toggles use `input`, which stays below 3:1 against a card in almost every variant, for example at about 1.7:1 in Mono.
- The fill of a booked chip in the calendar has only 1.0:1 to 1.8:1 against a card. The chips have an icon and a text, but the legend's Booked mark at that width is the bare fill.
- In Nord's dark variant, the red change on the selected month tile has 4.2:1.
- The focus ring on a card stays below 3:1 in the light variants of Nord (1.9:1), Kanagawa and Catppuccin.
- Kanagawa's and Gruvbox's light variants are both yellow-cream. The shared amber warning surface is hard to tell from their cards, so a warning relies on its border, icon and text there.
- Nord's dark variant is only moderately dark, and its layers are close together.
- Mono has no accent hue. The state colours and the category colours are the only colour on the page.

## Design tokens

The values are in `frontend/src/styles/app.css`. This is what each group is for:

- `card` is a little lighter than `background` in both variants. Cards also have a border, because in some schemes that step is small.
- `primary` is for primary actions, selection and links. It does not mean "good".
- The sidebar has its own palette. In light variants it is either a dark block or a tone darker than the page, depending on the scheme. Sidebar text uses `sidebar-foreground` at full opacity, because a paler label fails the contrast rule on the tonal sidebars.
- `radius` is 0.5rem. Cards are `rounded-xl` (12px), controls `rounded-md` (6px) and chips `rounded-sm` (4px).

The app adds these tokens to the shadcn set:

| Token | Use |
| --- | --- |
| `positive`, `positive-subtle` | A change for the better: income, gains, and spending that fell against the comparison period. As text and icon, and as the tinted surface behind them. |
| `negative` | A change for the worse: a balance that fell, or spending that rose. As text it comes with a sign, except while amounts are hidden. A single expense is not a change and has no colour. |
| `warning`, `warning-foreground`, `warning-subtle` | Something needs attention, such as an approval or low cash. `warning` for dots and borders, `warning-foreground` for text and icons, `warning-subtle` for surfaces. On the sidebar the icon takes the sidebar's text colour and only the dot is `warning`, because neither tone is readable on every sidebar. |
| `destructive-foreground`, `destructive-subtle` | Text on destructive buttons, and the surface of destructive alerts and badges. |
| `category-outline` | The thin black line around a category's colour. The user picks any colour, and the app shows it exactly as picked in every scheme and both modes, so the line sets a light colour apart from a light card. Draw a category with `bg-category` and its colour in `--category-colour`, or with `slicePaint` for a chart series. Never use a category colour for text, and put text over it only at `tintOpacity`, which keeps 4.5:1 for every colour. |
| `chart-1` to `chart-5` | Series that are not categories: `chart-1` balance, net worth and cash, `chart-2` investments, `chart-3` credit cards, `chart-4` savings, `chart-5` planned events and other items. The calendar's dots for planned events use `foreground` instead, because `chart-5` stays below 3:1 on the light cards of Catppuccin and Nord. |

The typeface is IBM Plex Sans in 400, 500 and 600, served by the app itself. Use only these sizes:

| Role | Classes |
| --- | --- |
| Headline amount | `text-3xl font-semibold tracking-tight tabular-nums`, with the decimals smaller in `text-muted-foreground` |
| Page title (`h1`) | `text-xl font-semibold tracking-tight` |
| Total in the donut | `text-xl font-semibold tracking-tight tabular-nums`, `text-sm` in the smallest donut, so that a six-digit total in euros fits inside the ring; a currency with a longer symbol needs more room |
| Dialog title | `text-lg font-semibold` |
| Card title, panel heading (`h2`) | `text-base font-semibold`; the bar of the layout's edit mode uses `text-sm font-medium` |
| Body, controls, table cells | `text-sm` |
| Meta lines, axis labels, badges | `text-xs`, usually `text-muted-foreground`. Nothing is smaller than 12px. |

Numbers that can change or stand in a column use `tabular-nums`. Icons come from lucide, at stroke width 1.75 and 16px next to text; badges, chips and small controls use 12 to 14px. The arrows of a change and the forecast's warning, flag and entry marks use stroke width 2, and so do most icons that the parts in `components/ui/` draw themselves.

## Formatting rules

- Amounts use `Intl.NumberFormat` with the user's locale and the account's currency (`lib/format.ts`, and `lib/compact-amount.ts` for ranges and chart axes). An amount shown to the user is formatted from its minor units and never passes through a float; only chart coordinates and axis labels are numbers.
- On the Dashboard, Categories, Forecast and Goals pages, format amounts with `useShownAmount` or `useShownChange` (`lib/shown-amount.ts`), or as a headline with `HeadlineAmount`. All three show `••••` while the user hides amounts. Fields the user types an amount into keep showing it, and so does the newest balance that Update balances names beside its fields.
- While amounts are hidden, do not choose a word from a hidden number: the Depot card says "units" for every holding, because "unit" stands for exactly one.
- Negative amounts carry a true minus (`−`, U+2212). Income and rising changes carry a plus.
- The headline changes on the cards also have an arrow icon, which stays while amounts are hidden.
- Account and depot numbers show only their last four characters (`••4821`). The one place with full IBANs and depot numbers is Choose accounts, where the user has to tell accounts apart.
- Dates depend on where they stand:
  - Days in lists, tables and labels are the day and the abbreviated month (`18 Nov`), with the year only when it differs from the current one (`formatDay`).
  - Periods and coverage on the Categories page and the dashboard's spending cards, and the days in the calendar's summary, write the month out (`1–18 November`), and so does the title of a calendar day's dialog, which starts with the weekday.
  - Planned events in the panel, the date of the last password change, the dates of an ING sign-in, those of an imported history and the day a user joined always carry the year, and a bank login's last sync also the time.
- An old balance shows its day ("as of 3 Nov") instead of being hidden.

## Accessibility

- Each page has one `h1`: the title in the header, or outside the shell the title of the card or of the not-found page. Cards are sections named by their heading; the Forecast page's card without a forecast is not one yet.
- Every chart has a text alternative that states its main finding, without amounts while the user hides them.
- Do not show a status by colour alone: every badge has a text, a change has a sign, and the calendar's lowest day has an icon. Two gaps are known: while amounts are hidden, a change in a list row, a month tile or the transactions table keeps only its colour, and the calendar's dots for income and for a recurring payment differ only in colour, though the day's name for screen readers and its dialog name the kind.
- The transactions table keeps its table semantics at every width.
- Icon-only buttons have an `aria-label` or a text for screen readers only. A control that shows its value, such as the period select, includes that value in its name.
- Do not let the focus drop to the page. A dialog returns it to its opener, or to the section's heading when the opener is gone (`hooks/use-opener-focus.ts`).
- When a write takes a row's control away, the focus moves to the category control of the same row. If the row has left the list, the focus goes to the next row, else to the one before, and last to the card's heading (`hooks/use-row-focus.ts`). A row that a later read drops moves no focus.
- A transaction's details keep the focus on their own controls, and closing them returns it to the description, or to the next row by the same order when the row has gone.
- When a choice takes a row out of the monthly payments, the focus moves to the menu button of the row that took its place, else of the last row, else to the section's heading.
- The order in the DOM is the reading order.
