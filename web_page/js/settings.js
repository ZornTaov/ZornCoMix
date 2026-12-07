//the header's Updater settings, in tabs - the library's folders, how runs go, the plugins (pluginsetup.js) and
//this browser's colours (theme.js) - and the Add comics options the page starts with, which it supplies

let config = null;
let settingsTab = "library";

function showSettingsTab(name) {
  settingsTab = name;
  document.querySelectorAll("#set-tabs [data-tab]").forEach((tab) => {
    tab.setAttribute("aria-selected", String(tab.dataset.tab === name));
  });
  document.querySelectorAll("#settings .tab-panel").forEach((panel) => { panel.hidden = panel.dataset.panel !== name; });
  //the foot holds what the tab shown does: Save for the two halves of ComicScraper.json, Install for plugins
  document.querySelectorAll("#settings .set-foot [data-tabs]").forEach((part) => {
    part.hidden = !part.dataset.tabs.split(" ").includes(name);
  });
}

//opened on the tab last looked at, or the one asked for; everything in it is read afresh, as each of the
//dialogs it replaced read its own on opening
async function openSettings(tab) {
  showSettingsTab(tab || settingsTab);
  ["cfg-msg", "pl-msg"].forEach((id) => { $(id).className = "msg"; $(id).textContent = ""; });
  drawPluginsDialog();
  $("settings").showModal();
  //showModal puts the focus on the first button in it, Library's tab, whichever tab is open
  document.querySelector("#set-tabs [aria-selected='true']").focus();
  await Promise.all([loadConfig(true), loadPlugins()]);
}

function applyConfig(data) {
  config = data;
  const s = data.settings;
  $("cfg-path").textContent = data.path + (data.saved ? "" : " (not written yet)");
  ["pages_folder", "cbz_folder", "jobs", "timeout", "progress", "max_depth"].forEach((key) => {
    $("c-" + key).value = s[key] ?? "";
  });
  $("c-shelves").value = Object.entries(s.shelves || {})
    .map(([folder, shelf]) => (folder === shelf ? folder : `${folder} = ${shelf}`)).join("\n");
  //blank is the folder this library has, which the box says
  $("c-cbz_folder").placeholder = data.cbz_folder_found || "";
  $("c-schedule").value = s.schedule || "";
  $("c-user_agent").value = s.user_agent || "";
  $("c-user_agent").placeholder = data.user_agent_default || "";
  //kept shut unless it holds something, so a library on the built-in name never has to look at it
  if (s.user_agent) $("cfg-advanced").open = true;
  ["jobs", "timeout", "progress", "max_depth", "schedule"].forEach((key) => {
    const note = $("c-" + key + "-note");
    if (note) note.textContent = data.from_command_line.includes(key) ? "· set on the command line, which wins" : "";
  });
  fillShelfPicker();
  ["prime", "prefix", "javascript", "cbz", "direction"].forEach((key) => {
    const from = s.add_defaults || {};
    const box = $(key);
    if (box) box.checked = !!from[key === "direction" ? "direction_check" : key];
  });
  if (s.add_defaults) {
    $("increment").value = s.add_defaults.increment ?? 1;
    $("waittime").value = s.add_defaults.waittime ?? 0;
  }
}

//the other shelves the settings name, {folder under the pages folder: shelf}, or none before they are read
function shelvesNamed() {
  return (config && config.settings && config.settings.shelves) || {};
}

//"Manga" or "Comic = Shelves/Comic", one per line, as {folder: shelf}; the server says what is wrong with one
function shelfTable(text) {
  const table = {};
  text.split("\n").map((line) => line.trim()).filter(Boolean).forEach((line) => {
    const at = line.indexOf("=");
    const folder = (at < 0 ? line : line.slice(0, at)).trim();
    table[folder] = at < 0 ? folder : line.slice(at + 1).trim();
  });
  return table;
}

//shown: the dialog is open, and a failure is said in it. Save waits for a reading, since what it sends
//replaces the whole file and boxes never filled in would blank the settings they stand for
async function loadConfig(shown) {
  try {
    applyConfig(await (await fetch(api("/api/config"))).json());
    $("cfg-save").disabled = false;
  } catch (error) {
    if (!shown) return;
    $("cfg-save").disabled = !config;
    $("cfg-msg").className = "msg bad";
    $("cfg-msg").textContent = "Could not read the settings: " + error.message;
  }
}

$("open-settings").addEventListener("click", () => openSettings());
$("set-close").addEventListener("click", () => $("settings").close());
$("set-tabs").addEventListener("click", (event) => {
  if (event.target.dataset.tab) showSettingsTab(event.target.dataset.tab);
});
//the name of the browser this page is open in: a real one, as current as that browser is
$("c-user_agent-mine").addEventListener("click", () => { $("c-user_agent").value = navigator.userAgent; });
$("cfg-save").addEventListener("click", async () => {
  const msg = $("cfg-msg");
  msg.className = "msg"; msg.textContent = "Saving…";
  //the Add comics defaults go back as they were kept: they are changed from Add comics, not here
  const settings = { schedule: $("c-schedule").value.trim(), user_agent: $("c-user_agent").value,
                     add_defaults: config.settings.add_defaults, shelves: shelfTable($("c-shelves").value) };
  ["pages_folder", "cbz_folder", "jobs", "timeout", "progress", "max_depth"].forEach((key) => {
    settings[key] = $("c-" + key).value;
  });
  try {
    const result = await post("/api/config", { settings });
    applyConfig({ ...config, settings: result.settings, saved: true, path: result.path });
    msg.className = "msg good";
    msg.textContent = "Saved. The next run uses these; a changed schedule waits for a restart.";
  } catch (error) {
    msg.className = "msg bad";
    msg.textContent = error.message;
  }
});

//what Add comics has ticked, kept as what it starts with. the server writes only what it is sent, so the rest
//of the settings go back as they were read, untouched by anything half typed in the dialog
$("add-keep").addEventListener("click", async () => {
  const msg = $("add-msg");
  if (!config) {
    msg.className = "msg bad"; msg.textContent = "The settings have not been read yet; try again in a moment.";
    return;
  }
  const add_defaults = { prime: $("prime").checked, prefix: $("prefix").checked, javascript: $("javascript").checked,
                         cbz: $("cbz").checked, direction_check: $("direction").checked,
                         increment: Number($("increment").value) || 1, waittime: Number($("waittime").value) || 0 };
  try {
    const result = await post("/api/config", { settings: { ...config.settings, add_defaults } });
    applyConfig({ ...config, settings: result.settings, saved: true, path: result.path });
    msg.className = "msg good"; msg.textContent = "Kept: Add comics starts with these from now on.";
  } catch (error) {
    msg.className = "msg bad"; msg.textContent = error.message;
  }
});
