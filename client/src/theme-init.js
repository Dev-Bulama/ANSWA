// Apply the saved theme before React renders to avoid a light/dark flash.
try {
  const t = localStorage.getItem('theme');
  const dark = t === 'dark' || (!t && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', dark);
} catch {
  /* storage blocked */
}
