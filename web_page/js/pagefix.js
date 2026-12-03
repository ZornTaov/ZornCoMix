//the editor's Pages tab: which file is which page, said by hand where lining the comic up cannot settle it. what is
//said is kept in the comic's metadata, and every change lines the comic up again, so what is shown is always
//what the last alignment came to

let fixing = { name: "", pages: [], report: null, fixes: [], settled: true, show: "look", from: 0, marked: null,
               picture: null };

//rows drawn at once. a comic runs to thousands of pages, and a row of inputs and buttons for each of them -
//drawn again whole after every change - made the dialog crawl; a block of these is all that is ever drawn
const PF_BLOCK = 100;

//an address as the server compares them: scheme, www and a trailing slash say nothing about which page it is
function pfSame(url) {
  return String(url || "").trim().replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/+$/, "").toLowerCase();
}

function pfBase(src) {
  return String(src || "").split("?")[0].split("/").pop();
}

//the pin or drop said about a page, if any: by its address, and its picture where the address holds several,
//or by its number for a line the site has no address for
function pfFixFor(page) {
  return fixing.fixes.find((f) => (f.what === "pin" || f.what === "drop") && (f.url
    ? pfSame(f.url) === pfSame(page.url) && (!f.src || pfSame(f.src) === pfSame(page.src))
    : f.page === page.n));
}

//why each page wants looking at, by its number, from what the alignment reported
function pfWrongs() {
  const why = new Map();
  const say = (n, text) => why.set(n, (why.has(n) ? why.get(n) + "; " : "") + text);
  const report = fixing.report || {};
  for (const one of report.conflict || []) say(one.n, `the site gives it the size of ${one.sized_as.join(", ")}`);
  for (const one of report.astray || []) say(one.n, "this file is not the picture the site shows here");
  for (const one of report.trouble || []) {
    const span = String(one.where).match(/pages (\d+)-(\d+)/) || String(one.where).match(/after page (\d+)/);
    if (!span) continue;
    for (let n = Number(span[1]); n <= Number(span[2] || span[1]); n++) say(n, one.detail);
  }
  for (const page of fixing.pages) if (!page.file && page.how !== "dropped") say(page.n, "no file here for this page");
  return why;
}

function pfSummary(wrongs) {
  const report = fixing.report || {};
  const lines = [];
  lines.push(fixing.settled
    ? `<span class="good">Settled</span>: every file here is placed.`
    : fixing.wantsNumbers
      ? `<span class="bad">Not settled</span>: the files' names do not sort in the comic's order. Press <b>Number the files</b> to put that right.`
      : `<span class="bad">Not settled</span>: it cannot be chaptered until what is below is put right.`);
  const said = [];
  for (const problem of report.fixes || []) said.push(`<span class="bad">A fix that could not be used:</span> ${esc(problem)}`);
  if ((report.spare || []).length) said.push(`${report.spare.length} file(s) here that no page claims, listed under the table.`);
  if ((report.conflict || []).length) said.push(`${report.conflict.length} page(s) whose size, by the site, is another file's.`);
  if ((report.trouble || []).length) said.push(`${report.trouble.length} stretch(es) where the pages walked and the files held do not count out.`);
  if (!fixing.report && fixing.pages.length) said.push("Lined up before alignments kept what stood in their way, so what is wrong cannot be shown yet: press <b>Line it up again</b>.");
  const fixed = fixing.fixes.length;
  if (fixed) said.push(`${fixed} page fix(es) said by hand.`);
  return lines.join("") + (said.length ? `<ul>${said.map((s) => `<li>${s}</li>`).join("")}</ul>` : "");
}

//every row the filter chooses, as [page, kind]; only a block of them is drawn
function pfVisible(wrongs) {
  const pages = fixing.pages;
  if (fixing.show === "all") return pages.map((p) => [p, ""]);
  const wanted = new Set();
  for (const page of pages) {
    const fixed = pfFixFor(page) || page.how === "hand" || page.how === "dropped";
    if (fixed || (fixing.show === "look" && wrongs.has(page.n))) wanted.add(page.n);
  }
  //a page either side, since a page out of place is told by its neighbours
  const shown = [];
  pages.forEach((page, at) => {
    const near = wanted.has(page.n) || (pages[at - 1] && wanted.has(pages[at - 1].n))
      || (pages[at + 1] && wanted.has(pages[at + 1].n));
    if (near) shown.push([page, wanted.has(page.n) ? "" : "context"]);
  });
  return shown;
}

function pfRow(page, kind, wrongs) {
  const fix = pfFixFor(page);
  const why = wrongs.get(page.n);
  const classes = [kind, why && !kind ? "wrong" : "", fix ? "fixed" : "",
    fixing.marked === page.n ? "marked" : ""].filter(Boolean).join(" ");
  const said = fix ? (fix.what === "pin" ? `pinned by hand${fix.note ? ": " + fix.note : ""}`
    : `no page, said by hand${fix.note ? ": " + fix.note : ""}`) : "";
  return `<tr data-n="${page.n}" class="${classes}">
    <td>${page.n}</td>
    <td>${page.url ? `<a href="${esc(page.url)}" target="_blank" rel="noreferrer" title="${esc(page.url)}">${esc(page.short || page.title || page.url)}</a>`
      : `<span class="muted">no address</span>`}
      ${why ? `<span class="why">${esc(why)}</span>` : ""}${said ? `<span class="why" style="color:var(--ok)">${esc(said)}</span>` : ""}</td>
    <td class="file">${page.how === "dropped" ? `<span class="muted">none: not a page</span>`
      : `<input type="text" list="pf-files" spellcheck="false" value="${esc(page.file || "")}" data-pf="file" placeholder="no file">`}</td>
    <td class="muted">${esc(page.how || "-")}</td>
    <td class="site">${page.src ? `<a href="${esc(page.src)}" target="_blank" rel="noreferrer">${esc(pfBase(page.src))}</a>` : `<span class="muted">none</span>`}
      ${page.bytes ? `<span class="muted">${Number(page.bytes).toLocaleString()} bytes</span>` : ""}</td>
    <td>${page.how === "dropped" ? "" : `<button type="button" data-pf-act="pin" title="this page is the file beside it, whatever the site says of its picture">Pin</button>
        <button type="button" data-pf-act="picture" title="save the right picture for this page, from a file or an address">New picture</button>
        <button type="button" data-pf-act="drop" title="this line of the walk is no page at all">Not a page</button>`}
      ${fix ? `<button type="button" data-pf-act="forget">Undo</button>` : ""}</td>
  </tr>`;
}

function pfSpare() {
  const spare = (fixing.report || {}).spare || [];
  const strays = fixing.fixes.filter((f) => f.what === "stray");
  if (!spare.length && !strays.length) return "";
  const after = (f) => f.after ? (fixing.pages.find((p) => pfSame(p.url) === pfSame(f.after)) || {}).n : f.after_page;
  return `<b>Files the walk never saw</b>
    <div class="note">A page found elsewhere that the site has lost. Say which page it reads after and it is packed
      there, wherever its name sorts; left blank, it reads where its name sorts in the folder.</div>
    ${spare.map((name) => `<div class="row" data-pf-stray="${esc(name)}"><code>${esc(name)}</code>
      <span class="muted">reads after page</span><input type="number" min="1" style="width:7em" data-pf="after">
      <button type="button" data-pf-act="place">Place it</button></div>`).join("")}
    ${strays.map((f) => `<div class="row" data-pf-stray="${esc(f.file)}"><code>${esc(f.file)}</code>
      <span class="muted">${after(f) ? `reads after page ${after(f)}` : "reads where it sits"}, said by hand</span>
      <button type="button" data-pf-act="unplace">Undo</button></div>`).join("")}`;
}

function pfDraw() {
  const wrongs = pfWrongs();
  $("pf-said").innerHTML = pfSummary(wrongs);
  const chosen = pfVisible(wrongs);
  //a change can leave the block past the end, when what it put right drops out of what needs looking at
  if (fixing.from >= chosen.length) fixing.from = Math.max(0, Math.floor((chosen.length - 1) / PF_BLOCK) * PF_BLOCK);
  const block = chosen.slice(fixing.from, fixing.from + PF_BLOCK);
  $("pf-rows").innerHTML = block.map(([page, kind]) => pfRow(page, kind, wrongs)).join("")
    || `<tr><td colspan="6" class="muted">${fixing.pages.length ? "Nothing here needs looking at." : "This comic has not been lined up against a walk, so there are no pages to show."}</td></tr>`;
  $("pf-count").textContent = !chosen.length ? "" : chosen.length <= PF_BLOCK
    ? `${chosen.length} row(s) of ${fixing.pages.length} page(s)`
    : `rows ${fixing.from + 1}-${fixing.from + block.length} of ${chosen.length}, of ${fixing.pages.length} page(s)`;
  $("pf-earlier").hidden = $("pf-later").hidden = chosen.length <= PF_BLOCK;
  $("pf-earlier").disabled = fixing.from === 0;
  $("pf-later").disabled = fixing.from + PF_BLOCK >= chosen.length;
  $("pf-spare").innerHTML = pfSpare();
  $("pf-reset").disabled = !fixing.fixes.length;
}

//the files a pin can name, offered as a box is typed in. built once a load, not on every redraw: a comic's
//thousands of names are the same until the comic is lined up again
function pfFiles() {
  const files = new Set(fixing.pages.map((p) => p.file).filter(Boolean).concat((fixing.report || {}).spare || []));
  $("pf-files").innerHTML = [...files].map((f) => `<option value="${esc(f)}"></option>`).join("");
}

//the block holding a page, every page shown, with that page's row marked and scrolled to
function pfGoTo(n) {
  const at = fixing.pages.findIndex((p) => p.n === n);
  if (at < 0) {
    $("pf-msg").className = "msg bad";
    $("pf-msg").textContent = `This comic has no page ${n}; it has ${fixing.pages.length}.`;
    return;
  }
  fixing.show = "all"; $("pf-show").value = "all";
  fixing.from = Math.floor(at / PF_BLOCK) * PF_BLOCK;
  fixing.marked = n;
  pfDraw();
  const row = document.querySelector(`#pf-rows tr[data-n="${n}"]`);
  if (row) row.scrollIntoView({ block: "center" });
}

async function pfLoad() {
  const held = await post("/api/pages", { name: fixing.name });
  fixing.pages = held.pages || [];
  fixing.report = held.report || null;
  fixing.fixes = held.fixes || [];
  fixing.settled = !!held.settled;
  fixing.wantsNumbers = !!held.wants_numbers;
  $("pf-who").textContent = `${fixing.pages.length} page(s)`;
  pfFiles();
  pfDraw();
}

async function pfSend(body, doing) {
  const msg = $("pf-msg");
  const keep = $("pf-wrap").scrollTop;
  msg.className = "msg";
  msg.textContent = doing || "Saying so, and lining the comic up again…";
  try {
    const result = await post("/api/pagefix", Object.assign({ name: fixing.name }, body));
    $("pf-out").innerHTML = `<pre>${esc(result.output || "")}</pre>`;
    await pfLoad();
    $("pf-wrap").scrollTop = keep;
    msg.className = result.settled ? "msg good" : "msg";
    msg.textContent = result.settled ? "Saved, and the comic is settled." : "Saved. It is not settled yet: see above.";
    return true;
  } catch (error) {
    msg.className = "msg bad";
    msg.textContent = error.message;
    return false;
  }
}

function pfPicture(n) {
  const page = fixing.pages.find((p) => p.n === n);
  fixing.picture = { n: n, data: null };
  $("pf-pic-what").textContent = `The right picture for page ${n}${page && page.file ? `, saved in place of ${page.file}` : ""}`;
  $("pf-pic-file").value = ""; $("pf-pic-url").value = "";
  $("pf-pic-preview").hidden = true; $("pf-pic-preview").removeAttribute("src");
  $("pf-picture").hidden = false;
  $("pf-picture").scrollIntoView({ block: "nearest" });
}

tabOpeners.pages = async () => {
  fixing = { name: editing.name, pages: [], report: null, fixes: [], settled: true, show: "look", from: 0, marked: null,
             picture: null };
  pfWalking = null;
  $("pf-show").value = "look"; $("pf-go").value = "";
  $("pf-msg").className = "msg"; $("pf-msg").textContent = "Reading which file is which page…";
  $("pf-picture").hidden = true; $("pf-out").innerHTML = ""; $("pf-out-box").open = false;
  $("pf-who").textContent = "";
  pfDraw();
  try {
    await pfLoad();
    $("pf-msg").textContent = "";
  } catch (error) {
    $("pf-msg").className = "msg bad";
    $("pf-msg").textContent = "Could not read this comic's pages: " + error.message;
  }
};
$("pf-show").addEventListener("change", () => {
  fixing.show = $("pf-show").value; fixing.from = 0; fixing.marked = null; $("pf-go").value = "";
  pfDraw();
  $("pf-wrap").scrollTop = 0;
});
$("pf-go").addEventListener("change", () => {
  const n = Number($("pf-go").value);
  if (n > 0) pfGoTo(n);
});
$("pf-earlier").addEventListener("click", () => { fixing.from = Math.max(0, fixing.from - PF_BLOCK); pfDraw(); $("pf-wrap").scrollTop = 0; });
$("pf-later").addEventListener("click", () => { fixing.from += PF_BLOCK; pfDraw(); $("pf-wrap").scrollTop = 0; });
$("pf-rows").addEventListener("click", (event) => {
  const act = event.target.dataset.pfAct;
  if (!act) return;
  const row = event.target.closest("tr");
  const n = Number(row.dataset.n);
  if (act === "picture") { pfPicture(n); return; }
  if (act === "pin") {
    const file = (row.querySelector('[data-pf="file"]') || {}).value || "";
    if (!file.trim()) { $("pf-msg").className = "msg bad"; $("pf-msg").textContent = `Say which file page ${n} is, or give it a new picture.`; return; }
    pfSend({ at: String(n), file: file.trim() });
  } else if (act === "drop") {
    pfSend({ at: String(n), drop: true });
  } else if (act === "forget") {
    pfSend({ at: String(n), forget: true });
  }
});
$("pf-spare").addEventListener("click", (event) => {
  const act = event.target.dataset.pfAct;
  if (!act) return;
  const row = event.target.closest("[data-pf-stray]");
  const file = row.dataset.pfStray;
  if (act === "unplace") { pfSend({ file: file, forget: true }); return; }
  const after = (row.querySelector('[data-pf="after"]') || {}).value || "";
  pfSend({ file: file, after: after.trim() });
});
$("pf-pic-file").addEventListener("change", () => {
  const chosen = $("pf-pic-file").files[0];
  if (!chosen || !fixing.picture) return;
  $("pf-pic-url").value = "";
  const reader = new FileReader();
  reader.onload = () => {
    fixing.picture.data = reader.result;
    $("pf-pic-preview").src = reader.result;
    $("pf-pic-preview").hidden = false;
  };
  reader.readAsDataURL(chosen);
});
$("pf-pic-url").addEventListener("change", () => {
  const url = $("pf-pic-url").value.trim();
  if (!fixing.picture) return;
  fixing.picture.data = null;
  $("pf-pic-file").value = "";
  //shown from the site itself where it lets it be; one that refuses a picture shown elsewhere is still fetched
  $("pf-pic-preview").hidden = !url;
  if (url) $("pf-pic-preview").src = url;
});
$("pf-pic-go").addEventListener("click", async () => {
  const picked = fixing.picture;
  const url = $("pf-pic-url").value.trim();
  if (!picked || (!picked.data && !url)) {
    $("pf-msg").className = "msg bad"; $("pf-msg").textContent = "Choose a picture, or give its address.";
    return;
  }
  const body = picked.data ? { at: String(picked.n), picture: picked.data } : { at: String(picked.n), picture_url: url };
  if (await pfSend(body, "Saving the picture, and lining the comic up again…")) $("pf-picture").hidden = true;
});
$("pf-pic-cancel").addEventListener("click", () => { $("pf-picture").hidden = true; fixing.picture = null; });
$("pf-reset").addEventListener("click", () => {
  if (fixing.fixes.length && confirm("Undo every page fix said for this comic? The comic is lined up again without them.")) pfSend({ clear: true });
});
$("pf-align").addEventListener("click", () => pfSend({ align: true }, "Lining the comic up again…"));

//a walk from the start, or numbering every file, is a queued job of minutes, not an answer to wait on: the dialog
//follows it while it is open, saying what it is doing, and reads the pages again once it is done
let pfWalking = null;
async function pfFollow(id, doing, stopped, finished) {
  pfWalking = id;
  const msg = $("pf-msg");
  while (pfWalking === id && $("editor").open && editing && editing.name === fixing.name) {
    let state;
    try {
      state = await (await fetch(api("/api/state"))).json();
    } catch (error) {
      await new Promise((done) => setTimeout(done, 3000));
      continue;
    }
    const live = [state.current].concat(state.waiting || []).find((job) => job && job.id === id);
    if (live) {
      msg.className = "msg";
      msg.textContent = live.started ? `${doing}: ${live.doing || "starting…"}` : "Waiting its turn behind what is running…";
      await new Promise((done) => setTimeout(done, 2000));
      continue;
    }
    const done = (state.history || []).find((job) => job.id === id) || {};
    pfWalking = null;
    try { await pfLoad(); } catch (error) { /* said below either way */ }
    msg.className = done.error ? "msg bad" : fixing.settled ? "msg good" : "msg";
    msg.textContent = done.error ? `${stopped}: ${done.error}` : `${finished}: ${done.outcome || "done"}.`;
    return;
  }
}
$("pf-walk").addEventListener("click", async () => {
  if (!confirm("Set this comic's record of which page is which aside, and walk the comic again from its first page? "
    + "Nothing is downloaded, but every page is visited, which takes a while on a long comic. Page fixes said by hand are kept.")) return;
  try {
    const queued = await post("/api/walkagain", { name: fixing.name });
    pfFollow(queued.queued, "Walking", "The walk stopped", "Walked again");
  } catch (error) {
    $("pf-msg").className = "msg bad";
    $("pf-msg").textContent = error.message;
  }
});

//the first few new names are shown before anything is queued. files numbered already can still have an archive
//under the old names, when writing it was stopped last time, so that is offered rather than refused
$("pf-number").addEventListener("click", async () => {
  const msg = $("pf-msg"), name = fixing.name;
  msg.className = "msg"; msg.textContent = "Working out the numbers…";
  try {
    const plan = await post("/api/renumber", { name: name, dry_run: true });
    msg.textContent = "";
    const asked = plan.count
      ? `Number ${plan.count} file(s), and write the archive again?\n\n${plan.names.join("\n")}${plan.count > plan.names.length ? "\n…" : ""}`
      : "Every file carries its number already. Write the archive again anyway?";
    if (!confirm(asked)) return;
    const queued = await post("/api/renumber", { name: name });
    pfFollow(queued.queued, "Numbering", "Numbering stopped", "Finished");
  } catch (error) {
    msg.className = "msg bad";
    msg.textContent = error.message;
  }
});
