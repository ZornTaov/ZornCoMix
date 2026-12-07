// run from <head> before anything is drawn, so a page set to light or dark never flashes the other one first;
// the choice itself is made in Library settings (src/theme.ts), under the same key
try {
  var theme = localStorage.getItem("zcm-theme");
  if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
} catch (error) { /* nothing to read it from: the device's own preference stands */ }
