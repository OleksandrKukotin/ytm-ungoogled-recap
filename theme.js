'use strict';
// Loaded in <head> before first paint so the page never flashes the wrong theme.
// The choice ("auto", "light" or "dark") lives in this page's localStorage.
(() => {
  const media = matchMedia('(prefers-color-scheme: dark)');
  const saved = () => localStorage.getItem('theme') || 'auto';
  const apply = () => {
    const pref = saved();
    document.documentElement.dataset.theme = pref === 'auto' ? (media.matches ? 'dark' : 'light') : pref;
  };
  apply();
  media.addEventListener('change', apply);
  addEventListener('DOMContentLoaded', () => {
    const select = document.getElementById('theme');
    if (!select) return;
    select.value = saved();
    select.addEventListener('change', () => {
      localStorage.setItem('theme', select.value);
      apply();
    });
  });
})();
