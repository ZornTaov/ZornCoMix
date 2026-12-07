//light, dark, or whatever the device prefers, kept in this browser alone, so each machine the page is opened
//on keeps its own. loaded from <head>, before anything is drawn, so a page set to one never flashes the other;
//the header's select is hooked up once the page has loaded

const THEME_KEY = "zcm-updater-theme";

function savedTheme() {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch (error) { /*nothing to read it from*/ }
  return "system";
}

function applyTheme(theme) {
  if (theme === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
}

function chooseTheme(theme) {
  applyTheme(theme);
  try {
    if (theme === "system") localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, theme);
  } catch (error) { /*nothing to keep it in; it holds until the page is left*/ }
}

applyTheme(savedTheme());

document.addEventListener("DOMContentLoaded", () => {
  const select = document.getElementById("theme");
  select.value = savedTheme();
  select.addEventListener("change", () => chooseTheme(select.value));
  //another tab of the page changed it: follow, so two open tabs never disagree
  window.addEventListener("storage", (event) => {
    if (event.key !== THEME_KEY && event.key !== null) return;
    applyTheme(savedTheme());
    select.value = savedTheme();
  });
});
