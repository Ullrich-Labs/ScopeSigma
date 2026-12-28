"use client";

import { useSyncExternalStore } from "react";
import type { Appearance } from "./theme-preference";

function subscribe(onChange: () => void) {
  window.addEventListener("scopesigma:appearance-changed", onChange);
  return () => window.removeEventListener("scopesigma:appearance-changed", onChange);
}

function getPreference(): Appearance {
  const value = document.documentElement.dataset.appearance;
  return value === "light" || value === "dark" ? value : "system";
}

function getServerPreference(): Appearance { return "system"; }

const themeChoices: readonly { value: Appearance; label: string }[] = [
  { value: "system", label: "System default" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

/** Theme radio group in the Settings menu (D-137; previously the header Appearance select). */
export function ThemeChoice() {
  const preference = useSyncExternalStore(subscribe, getPreference, getServerPreference);
  return <fieldset className="app-menu__section theme-choice">
    <legend className="app-menu__heading">Theme</legend>
    {themeChoices.map(choice => <label key={choice.value} className="app-menu__radio">
      <input type="radio" name="scopesigma-theme" value={choice.value} checked={preference === choice.value} onChange={() => {
        window.dispatchEvent(new CustomEvent("scopesigma:set-appearance", { detail: choice.value }));
      }} />{choice.label}
    </label>)}
  </fieldset>;
}
