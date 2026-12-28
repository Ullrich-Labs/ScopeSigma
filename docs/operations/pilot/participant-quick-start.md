# ScopeΣ pilot — participant quick start

Open **https://<site-host>/** on the office network in a current Chrome or Edge
browser. Keep the same window size for the whole pilot.

## 1. Set Your name (once per browser)

Open the avatar menu at the top right (person icon or initials), then **Your name**.
Type your name, then **Save name**.
Email and initials are optional and stay in this browser. Your name is recorded with any
change you save. It is a label, not a login: use your own name only. On a shared
computer, set your own name before your session.

## 2. View and Edit

The mode control in the app bar shows **Viewing**. **Stay in View** for all pilot
tasks. View prevents accidental edits to scope and estimates, but a few buttons still
write data in View (see "Do not"). Use **Edit** only if the facilitator gives you a
written, authorized change: click **Viewing** to switch to **Editing**. The separate
chevron (**Mode options**) opens the menu. An amber bar
under the tabs reads **Editing as ‹name› · Change Set ‹code› · Change**; **Choose reason** (or **Change**)
opens the Change Set chooser in the Details pane: select a Change Set and choose **Use Change Set**;
**New Change Set** is in the chooser. Edit stays on after each
save until you click **Editing** to return to **Viewing**. Baselines and Plan pause
Edit: the control shows **Editing paused** and is disabled until you return to Scope or Estimates.

**Help (?) → Keyboard shortcuts** (also `?`) lists the keys and the browser-local
**Single-key shortcuts** switch. `M` toggles mode; `g/G/w/W` add groups/work packages
(Shift for top level), `e/i` open the selected item’s estimate/item editor when editing is available.
Global keys are inactive while typing or in open menus, dialogs and editors. Required
editor fields show a red `*` after the label. In single-line editor inputs,
**Shift+Enter** previews and **Enter** saves when enabled; estimates need a current preview.

If your facilitator has authorized you to create projects or estimates: **New project… → Create
project** keeps you in Editing and opens the Change Set chooser for the new project, with the notice
**Project created. Choose a Change Set to start editing (BOOTSTRAP · Create project is available), then
open Project setup.** A new estimate pre-selects the calculator of the project's most recently saved
estimate (you can change it) and pre-fills the first allocation row with the expected effort; it keeps
following that value until you edit the row's hours or add a second row. Save still needs a current preview.

## 3. Pick the project

Open the project switcher beside the wordmark in the app bar and choose the project
on your task card from **Projects**. Check that its code matches the card.

## 4. Find scope and read values

1. Click the **Scope** tab. Clear **Search scope**, click **Clear all** after the filter chips if it is shown,
   then **Expand all**. Clear all removes column filters; search has its own clear button.
2. Type a code or title in **Search scope**. Click the title to open its details on the
   right: **Overview** for values, **Calculation** for how the estimate was built,
   **History** for past changes. The Details pane stays beside the grid; close it with **×**
   (**Close details**) or the **Details** toolbar button.
3. Read carefully:
   - A **group** total is the sum of the work packages below it. Never add a group to its
     own children. While a search or filter is active, group rows add up the matching
     items only. For a whole group, open the group and read **Whole-group effort**.
   - **—** means the work package has **no estimate**. It is missing, not zero. A **`*`**
     on a group means its total is partial.
   - **Expected effort** and **Quoted effort** are different numbers. Quoted includes the
     commercial buffer.

## 5. Review an estimate

Click the **Estimates** tab, choose the **Profile** on your card, then
**Inputs**, **Components** or **Results**. Click any value of a package (for example
**Expected (h)**, shown under **Results**) to open its calculation, including any value
overridden by hand and its reason. The effort tiles name the selected profile
(**Expected effort · ‹profile›**, **Quoted effort · ‹profile›**); they cover that profile only.

## 6. Explain a change between two baselines

1. Click the **Baselines** tab. Choose **Baseline A**, **Baseline B** and **Metric**, in
   that order.
2. Read A, B and **B − A**. Check the strip says **Exact reconciliation passed**.
3. **Summary** with **Group comparison: Hierarchy branch** gives each branch's change.
   **Work packages** with **Comparison branch** lists the packages behind it. Click an
   underlined title to see its signed contributions and **Exact match** in the details pane
   on the right; close it with **Close** in the footer or **Close contributions** (×).
4. When you explain:
   - A **moved** package takes its hours out of the old branch and into the new one.
   - A move or rename alone is not added or removed effort.
   - With **Group comparison** set to **Tags (overlapping)** or **Changes (overlapping)**,
     rows are marked **Overlapping (do not add up)**: never add them together.
   - If the two baselines name the same choice differently, it shows as *B's name (called
     "A's name" in ‹baseline A's name›)*. That is a rename, not a change of effort.
   - Parent and child branch totals overlap: do not add them.
5. **Export ▾ → Open customer report (new tab)** opens a printable customer version of the
   same comparison in a new tab. The cards do not need it.

In short windows (560 px high or less), or windows narrower than 640 px, scroll the
Baselines content column to reach the comparison controls and tables. At ordinary desktop
and compact-laptop sizes, comparison content scrolls inside its card.

## Do not

- Do not switch to Edit, save, import, create, hide or purge anything unless your card
  authorizes it.
- Do not use **Create baseline**, **Help (?) → Guided tour** or
  **Settings (gear) → Download backup**. They are available in View mode and their
  confirmation actions create data on the live system; the operator handles backups.
- Do not open ScopeΣ from outside the office network or share the address.
- Do not retry a failed save or work around an error.
- Do not copy project data, screenshots or exports outside the private pilot folder.

**If something looks wrong:** stop, leave the screen as it is and tell the facilitator:
*step → what happened → what you expected.*

Before running examples, replace angle-bracket placeholders with the installation values
kept in the private site record (available to the operator).

Site-specific values for the production installation are kept in the private site record (SITE_PRIVATE.md in the private repository)
