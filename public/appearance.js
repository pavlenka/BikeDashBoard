/* Runs before the app stylesheet; shared by React and other tabs. */
(() => {
  const key = 'bike-appearance-v1';
  const normalize = value => ['light', 'dark', 'system'].includes(value) ? value : 'light';
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  let preference = 'light';
  try { preference = normalize(localStorage.getItem(key)); } catch { /* Appearance remains available without storage. */ }
  let snapshot;
  const listeners = new Set();
  function apply() {
    const resolved = preference === 'system' ? (media.matches ? 'dark' : 'light') : preference;
    if (snapshot?.preference === preference && snapshot.resolved === resolved) return;
    snapshot = { preference, resolved };
    document.documentElement.dataset.theme = resolved;
    document.documentElement.style.colorScheme = resolved;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', resolved === 'dark' ? '#101722' : '#ffffff');
    listeners.forEach(listener => listener());
  }
  window.bikeAppearance = {
    getSnapshot: () => snapshot,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    setPreference(value) {
      preference = normalize(value);
      try { localStorage.setItem(key, preference); } catch { /* Keep the in-memory choice. */ }
      apply();
    },
  };
  media.addEventListener('change', apply);
  window.addEventListener('storage', event => {
    if (event.key === key || event.key === null) { preference = normalize(event.newValue); apply(); }
  });
  apply();
})();
