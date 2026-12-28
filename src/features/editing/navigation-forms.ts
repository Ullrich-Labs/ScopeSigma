const frames = 'dialog, [role="dialog"], [aria-modal="true"], [popover], [data-editor-root]';
const surfaces = `${frames}, form:not(:is(${frames}) form)`;
const editable = ':is(input:not([type="hidden"], [type="button"], [type="reset"], [type="submit"], [type="image"], [readonly]), select, textarea:not([readonly]), [contenteditable]:not([contenteditable="false"])):not([data-navigation-immediate])';
const textInput = 'input:is(:not([type]), [type="text"], [type="search"], [type="email"], [type="tel"], [type="url"], [type="number"], [type="password"]):not([readonly]), textarea:not([readonly]), [contenteditable]:not([contenteditable="false"])';
const originalValues = new WeakMap<Element, string>();
const editedControls = new WeakSet<Element>();

function selectionOnly(surface: Element) {
  // Group popovers are app menus. Their radio controls apply preferences at once.
  return surface.matches('[data-navigation-form="text"]')
    || (surface.matches('[popover][role="group"]') && !surface.querySelector("form"));
}

function visible(element: Element) {
  return element.checkVisibility?.({ visibilityProperty: true })
    ?? (element.getClientRects().length > 0 && getComputedStyle(element).visibility === "visible");
}

function openPopover(surface: HTMLElement) {
  return typeof surface.hidePopover === "function" && surface.matches(":popover-open");
}

function controlValue(element: Element, defaults = false): string {
  if (element instanceof HTMLInputElement) {
    if (element.type === "checkbox" || element.type === "radio") return String(defaults ? element.defaultChecked : element.checked);
    if (element.type === "file") return defaults ? "[]" : JSON.stringify([...element.files ?? []].map(file => [file.name, file.size, file.lastModified]));
    return defaults ? element.defaultValue : element.value;
  }
  if (element instanceof HTMLTextAreaElement) return defaults ? element.defaultValue : element.value;
  if (element instanceof HTMLSelectElement) {
    const options = [...element.options];
    const selected = defaults ? options.filter(option => option.defaultSelected) : [...element.selectedOptions];
    const first = defaults && !element.multiple && !selected.length ? options.find(option => !option.matches(":disabled")) : undefined;
    return JSON.stringify((first ? [first] : selected).map(option => option.value));
  }
  return element.textContent ?? "";
}

/** A submitted value can stay in a form as the starting point for the next draft. */
export function markNavigationControlSaved(element: Element | null) {
  if (!element) return;
  originalValues.set(element, controlValue(element));
  editedControls.delete(element);
}

/** A form that stays open after a successful save starts a new draft from the saved controls. */
export function markNavigationFormSaved(root: Element | null) {
  if (!root) return;
  for (const control of root.querySelectorAll(editable)) markNavigationControlSaved(control);
}

function trackControl(event: Event) {
  const element = event.target;
  if (!(element instanceof HTMLElement) || !element.matches(editable) || !element.closest(surfaces)) return;
  const changed = event.type === "input" || event.type === "change";
  if (!originalValues.has(element)) originalValues.set(element, controlValue(element, changed));
  if (changed) editedControls.add(element);
}

/** Capture actual initial values even when a controlled select has no defaultSelected option. */
export function observeNavigationForms() {
  const capture = (root: Element) => {
    if (!root.closest(surfaces) && !root.querySelector(surfaces)) return;
    const controls = root.matches(editable) ? [root] : root.querySelectorAll(editable);
    for (const control of controls) {
      if (control.closest(surfaces) && !originalValues.has(control)) originalValues.set(control, controlValue(control));
    }
  };
  const forget = (root: Element) => {
    for (const control of root.querySelectorAll(editable)) {
      originalValues.delete(control);
      editedControls.delete(control);
    }
  };
  const togglePopover = (event: Event) => {
    const surface = event.target;
    if (!(surface instanceof HTMLElement) || !surface.hasAttribute("popover")) return;
    if (openPopover(surface)) capture(surface);
    else forget(surface);
  };
  const observer = new MutationObserver(records => {
    for (const record of records) {
      if (record.type === "attributes" && record.target instanceof HTMLDialogElement) {
        if (record.target.open) capture(record.target);
        else forget(record.target);
      }
      for (const node of record.addedNodes) if (node instanceof Element) capture(node);
    }
  });
  capture(document.body);
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["open"] });
  const events = ["focusin", "beforeinput", "input", "change"];
  for (const event of events) document.addEventListener(event, trackControl, true);
  document.addEventListener("toggle", togglePopover, true);
  return () => {
    observer.disconnect();
    for (const event of events) document.removeEventListener(event, trackControl, true);
    document.removeEventListener("toggle", togglePopover, true);
  };
}

/** Read the live UI at departure, so new native/ARIA dialogs, popovers and editor frames are covered automatically. */
export function openNavigationForms(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(surfaces)].filter(surface => {
    if (surface instanceof HTMLDialogElement && !surface.open) return false;
    if (surface.hasAttribute("popover") && !openPopover(surface)) return false;
    if (surface.closest('[hidden], [aria-hidden="true"]') || !visible(surface)) return false;
    const textOnly = selectionOnly(surface);
    return [...surface.querySelectorAll(textOnly ? textInput : editable)].some(control => {
      if (control.closest(surfaces) !== surface || !visible(control)) return false;
      return editedControls.has(control) && originalValues.get(control) !== controlValue(control);
    });
  });
}

/** Explicitly owned drafts close through their controller first. Dismiss any still-mounted platform surfaces. */
export function dismissNavigationForms(forms: readonly HTMLElement[]) {
  for (const form of forms) {
    if (!form.isConnected || !form.dispatchEvent(new Event("cancel", { cancelable: true }))) continue;
    if (form instanceof HTMLDialogElement && form.open) form.close();
    else if (openPopover(form)) form.hidePopover();
  }
}
