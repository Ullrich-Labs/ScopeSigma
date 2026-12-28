export type Appearance = "system" | "light" | "dark";
const appearanceStorageKey = "scopesigma.appearance.v1";

// Runs in the document head before content is painted. No user content is interpolated.
export const appearanceScript = `(() => {
  const root = document.documentElement;
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  let preference = 'system';
  try {
    const saved = localStorage.getItem('${appearanceStorageKey}');
    if (saved === 'light' || saved === 'dark') preference = saved;
  } catch {}
  const apply = () => {
    root.dataset.appearance = preference;
    root.dataset.theme = preference === 'system' ? (media.matches ? 'dark' : 'light') : preference;
    window.dispatchEvent(new Event('scopesigma:appearance-changed'));
  };
  media.addEventListener('change', apply);
  window.addEventListener('storage', event => {
    if (event.key === '${appearanceStorageKey}' || event.key === null) {
      preference = event.newValue === 'light' || event.newValue === 'dark' ? event.newValue : 'system';
      apply();
    }
  });
  window.addEventListener('scopesigma:set-appearance', event => {
    const value = event.detail;
    if (value !== 'system' && value !== 'light' && value !== 'dark') return;
    preference = value;
    try { localStorage.setItem('${appearanceStorageKey}', value); } catch {}
    apply();
  });
  apply();
})();`;
