#python -m comicreader.window: the reader as an app of its own, in a window of the system's web engine
#(pywebview: WebView2 on Windows, WebKitGTK on Linux), so no browser is bundled. local mode runs the server
#here on 127.0.0.1 at a free port - never reachable from the network, so it needs no password - and opens the
#window on it; remote mode only opens the window, on a reader running elsewhere. the page is always served
#over http, never loaded from disk: YouTube refuses embeds from a page without a normal origin.
#
#pywebview is imported only when a window is made, so the server half and the settings run without it, and
#the container image never needs it (requirements-desktop.txt)
import argparse
import atexit
import hashlib
import json
import os
import re
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request
import webbrowser

from comicreader import handoff
from comicreader.config import Config

APP = "ZornCoMix Reader"
#what the window paints before the page has: the reader's dark ground, so a dark theme opens without a flash
BACKGROUND = "#141312"


def settings_folder():
    if os.name == "nt":
        return os.path.join(os.environ.get("APPDATA") or os.path.expanduser("~"), APP)
    return os.path.join(os.environ.get("XDG_CONFIG_HOME") or os.path.expanduser("~/.config"), "zcm-reader")


#the reader's own data - its database and thumbnails - kept apart from the settings: on Windows the settings
#roam with the profile, and a few hundred megabytes of thumbnails should not
def data_folder():
    if os.name == "nt":
        return os.path.join(os.environ.get("LOCALAPPDATA") or os.path.expanduser("~"), APP)
    return os.path.join(os.environ.get("XDG_DATA_HOME") or os.path.expanduser("~/.local/share"), "zcm-reader")


DEFAULTS = {
    #"local" (a library on this machine, served here) or "remote" (a reader running elsewhere); empty until chosen
    "mode": "",
    "library": "",
    "remote": "",
    #the reader's data for the local library; empty is a folder of that library's own (library_data)
    "data": "",
    #a native flash player to give flash files to, for a web engine that cannot run Ruffle (32-bit WebKit).
    #empty keeps Ruffle in the page
    "flash_player": "",
    #a command to run as something is handed on, so a machine can say it is opening - a slow one shows nothing
    #until the new window is up. one command (a list: the program and its first arguments) for each kind of
    #hand-off, "flash" and "link", given the name of what is opening as its last argument; run without waiting,
    #its failures ignored. empty runs nothing. kept out of the settings page: it is the machine's, not the reader's
    "announce": {},
    #programs a page can be sent to from its right-click menu, each a name and a command (a list: the program and
    #its arguments), with {file}, {url}, {title} and {page} filled in: the page's own file, saved for it to take,
    #its address, the comic's title and the page's number. kept out of the settings page, as announce is
    "send_to": {},
    "width": 1200,
    "height": 800,
    "maximized": False,
}


def settings_path(folder=None):
    return os.path.join(folder or settings_folder(), "settings.json")


def load_settings(folder=None):
    settings = dict(DEFAULTS)
    try:
        with open(settings_path(folder), encoding="utf-8") as handle:
            saved = json.load(handle)
    except FileNotFoundError:
        return settings
    except (OSError, ValueError) as error:
        #a damaged file is not thrown away: the settings page opens, and saving it writes a good one over it
        print("{0}: {1} could not be read ({2}); choose the library again".format(APP, settings_path(folder), error),
              flush=True)
        return settings
    if isinstance(saved, dict):
        settings.update({key: value for key, value in saved.items() if key in DEFAULTS})
    return settings


def save_settings(settings, folder=None):
    path = settings_path(folder)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    #written aside and moved into place, so a crash while saving leaves the old settings, not half of new ones
    with open(path + ".writing", "w", encoding="utf-8") as handle:
        json.dump({key: settings.get(key, DEFAULTS[key]) for key in DEFAULTS}, handle, indent=2)
    os.replace(path + ".writing", path)


#what is wrong with a choice, said so the settings page can show it, or None when it can be opened
def problem(settings):
    if settings.get("mode") == "local":
        library = settings.get("library") or ""
        if not library:
            return "Choose the library folder."
        if not os.path.isdir(library):
            return "There is no folder {0}.".format(library)
        return None
    if settings.get("mode") == "remote":
        parts = urllib.parse.urlsplit(settings.get("remote") or "")
        if parts.scheme not in ("http", "https") or not parts.netloc:
            return "Type the reader's address, starting http:// or https://"
        return None
    return "Choose a library on this computer or a reader's address."


#the reader's data for a library: its own folder in data_folder() unless the settings name one. one for each
#library, since the reader's database knows one library: a second library opened with it - a test library by
#--library, say - would mix its places and thumbnails with the first's
def library_data(settings):
    if settings.get("data"):
        return settings["data"]
    where = os.path.normcase(os.path.abspath(settings["library"]))
    return os.path.join(data_folder(), "library-" + hashlib.sha1(where.encode("utf-8")).hexdigest()[:10])


def reader_config(settings):
    config = Config()
    config.library = settings["library"]
    config.data = library_data(settings)
    os.makedirs(config.data, exist_ok=True)
    return config


#the server on its own thread, given back once it listens, with the port it was given. port 0 is any free port:
#it can never clash with a reader container on the same machine
def start_server(config, host="127.0.0.1", port=0, scan_in_background=True):
    import uvicorn

    from comicreader.app import create_app

    server = uvicorn.Server(uvicorn.Config(create_app(config, scan_in_background=scan_in_background),
                                           host=host, port=port, log_level="warning"))
    thread = threading.Thread(target=server.run, name="reader-server", daemon=True)
    thread.start()
    deadline = time.monotonic() + 30
    while not server.started:
        if not thread.is_alive() or time.monotonic() > deadline:
            server.should_exit = True
            raise RuntimeError("The reader's server did not start on {0}:{1}; see the lines above".format(host, port))
        time.sleep(0.05)
    return server, server.servers[0].sockets[0].getsockname()[1]


#flash handed on. "Open flash file" in the app opens the reader's #/flash/<comic>/<page> page in a new window;
#a reader that has it says the file's own address as ?swf=, and an older one is worked out from the page,
#counted from 1 in the address and from 0 in the api's
FLASH_ROUTE = re.compile(r"^/flash/([^/?]+)/(\d+)(?:\?(.*))?$")


def swf_address(uri):
    parts = urllib.parse.urlsplit(uri)
    found = FLASH_ROUTE.match(parts.fragment)
    if not found:
        return None
    said = urllib.parse.parse_qs(found.group(3) or "").get("swf")
    if said:
        return said[0]
    page = int(found.group(2))
    if page < 1:
        return None
    return "{0}://{1}/api/comics/{2}/pages/{3}/original".format(parts.scheme, parts.netloc, found.group(1), page - 1)


#whether an address is served as flash. the reader answers only GET (HEAD is a 404), so this asks for the first
#byte and reads just the headers
def is_flash(uri):
    try:
        request = urllib.request.Request(uri, headers={"Range": "bytes=0-0"})
        with urllib.request.urlopen(request, timeout=5) as response:
            return "shockwave-flash" in response.headers.get("Content-Type", "")
    except (OSError, ValueError):
        return False


#the "announce" command for a kind of hand-off, given what is opening (DEFAULTS). nothing when there is none, or
#it is not a list of strings: a hand-edited settings file is not to stop links opening
def announce(commands, kind, name):
    command = (commands or {}).get(kind) if isinstance(commands, dict) else None
    if not command or not isinstance(command, list) or not all(isinstance(part, str) for part in command):
        return
    detach = {"start_new_session": True} if os.name != "nt" else {}
    try:
        subprocess.Popen(command + [name], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                         stderr=subprocess.DEVNULL, **detach)
    except OSError:
        pass


#a link announced by its site: "youtube.com" says more than "Firefox", which a machine knows already
def link_name(uri):
    host = urllib.parse.urlsplit(uri).hostname or uri
    return host[4:] if host.startswith("www.") else host


#an address a page opened in a new window: flash to the native player when one is set, the rest to the system
#browser. it asks the server first, so it runs off the window's thread
def open_elsewhere(uri, player, log_folder, commands=None):
    swf = swf_address(uri) if player and os.path.isfile(player) else None
    if swf and is_flash(swf):
        print("{0}: flash -> {1} {2}".format(APP, player, swf), flush=True)
        announce(commands, "flash", "Flash")
        os.makedirs(log_folder, exist_ok=True)
        with open(os.path.join(log_folder, "flash-player.log"), "a") as log:
            detach = {"start_new_session": True} if os.name != "nt" else {}
            subprocess.Popen([player, swf], stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, **detach)
        return
    print("{0}: opened in the browser: {1}".format(APP, uri), flush=True)
    announce(commands, "link", link_name(uri))
    webbrowser.open(uri, 2, True)


#what WebKitGTK needs on Linux, set before GTK loads, each only when not set already so a launcher can say otherwise
def linux_environment(environ=None):
    environ = os.environ if environ is None else environ
    if not sys.platform.startswith("linux"):
        return
    #a session whose accessibility bus stops answering made libatk-bridge segfault the window a few seconds in
    environ.setdefault("NO_AT_BRIDGE", "1")
    #the RK3288's hardware H.264 decoder is picked first and fails ("not-negotiated"); software decoding plays
    environ.setdefault("GST_PLUGIN_FEATURE_RANK", "v4l2slh264dec:NONE")
    #with no locale at all WebKit says its language is "C", which ruffle.js rejects as a language tag and stops
    if not environ.get("LANG") and not environ.get("LC_ALL"):
        environ["LANG"] = "en_US.UTF-8"


#WebKit's own memory limit, sized for a reader rather than a browser: a quarter of the machine's memory, freeing
#its caches from half of that and harder from 80%. with WebKit's defaults, on a 2 GB laptop the web process grew
#to nearly 500 MB before any relief came, and fell back only about 100 MB each time. no kill
#threshold: a web process killed for its size leaves the window blank in the middle of a page.
#(limit in MB, conservative, strict), or None when the machine's memory is not known
def memory_pressure(memory):
    total = memory.get("MemTotal")
    if not total:
        return None
    return max(total // 4 // 1024, 256), 0.5, 0.8


#the limit is part of the web context as it is made (a construct-only property; WebKitGTK 2.48 has no setter for
#the web process's), and pywebview makes its context itself, by new_with_website_data_manager when given a
#storage_path. so that one constructor is replaced, before webview.start, by one making the same context with the
#limit. the line is printed as the context is made, so a log without it is a pywebview that made its context
#some other way. Linux only, through pywebview's own gtk module so the WebKit2 version is the one it chose
def limit_webkit_memory(proc="/proc"):
    if not sys.platform.startswith("linux"):
        return None
    said = memory_pressure(meminfo(proc))
    if said is None:
        return None
    try:
        from webview.platforms.gtk import webkit
        settings = webkit.MemoryPressureSettings.new()
    except (ImportError, ValueError, AttributeError):
        #no WebKitGTK, or one older than 2.34: its defaults stay
        return None
    if not any(spec.name == "memory-pressure-settings" for spec in webkit.WebContext.list_properties()):
        return None
    limit, conservative, strict = said
    settings.set_memory_limit(limit)
    #strict first: WebKit refuses a conservative threshold not below the strict one as it stands (0.5 at first)
    settings.set_strict_threshold(strict)
    settings.set_conservative_threshold(conservative)

    def made(manager):
        print("{0}: WebKit's memory limit {1} MB, freeing its caches from {2:.0f} MB, harder from {3:.0f} MB".format(
            APP, limit, limit * conservative, limit * strict), flush=True)
        return webkit.WebContext(website_data_manager=manager, memory_pressure_settings=settings)

    webkit.WebContext.new_with_website_data_manager = staticmethod(made)
    return said


#every line this process and its children write, dated. a launcher sends the output to a log file, and a log of
#undated lines could not be laid beside the kernel's when the window froze. most of what matters there is not
#the reader's own: WebKit's web and GPU processes write their memory-pressure and graphics lines straight to the
#stderr they inherited, past anything python could replace. so fds 1 and 2 themselves become a pipe, which the
#children inherit, and a thread dates each line on its way to wherever fd 2 went before. called before WebKit
#starts anything, or its processes keep the undated file
def stamp_output():
    try:
        target = os.dup(2)
    except OSError:
        #no stderr at all (pythonw): nothing is written anywhere to date
        return None
    sys.stdout.flush()
    sys.stderr.flush()
    reading, writing = os.pipe()
    os.dup2(writing, 1)
    os.dup2(writing, 2)
    os.close(writing)

    def write(data):
        while data:
            data = data[os.write(target, data):]

    def copy():
        with os.fdopen(reading, "rb") as pipe:
            for line in pipe:
                #a line is never dropped: if dating it fails it goes on as it came, since a writer blocked on a
                #full pipe would freeze the window this log is meant to explain
                try:
                    write(time.strftime("%Y-%m-%d %H:%M:%S ").encode("ascii") + line)
                except Exception:
                    try:
                        write(line)
                    except OSError:
                        pass

    thread = threading.Thread(target=copy, name="stamp-output", daemon=True)
    thread.start()

    def restore():
        #at exit fds 1 and 2 go back to the file, which closes this process's end of the pipe so the thread
        #reaches what is left in it; a child still running holds its own end, so this waits only a moment
        try:
            sys.stdout.flush()
            sys.stderr.flush()
        except (OSError, ValueError):
            pass
        os.dup2(target, 1)
        os.dup2(target, 2)
        thread.join(1)

    return restore


#Ctrl+, on any page the window loads opens the app's settings. added from here, so the reader's page is the same
#in the app as in a browser. once per page: a page that is loaded again is a new page. it also tells the app
#where the page is as it moves (the reader changes only its #), for the heartbeat to say without asking the
#window's thread - which is the one a freeze would stop
KEY_SCRIPT = """
if (!window.__zcmSettingsKey) {
  window.__zcmSettingsKey = true;
  window.addEventListener("keydown", function (event) {
    if (event.ctrlKey && event.key === ",") {
      event.preventDefault();
      if (window.pywebview && window.pywebview.api) window.pywebview.api.open_settings();
    }
  }, true);
  function zcmSeen() {
    if (window.pywebview && window.pywebview.api && window.pywebview.api.seen) window.pywebview.api.seen(location.href);
  }
  window.addEventListener("hashchange", zcmSeen);
  window.addEventListener("pywebviewready", zcmSeen);
  zcmSeen();
  //the reader rewrites its address without a hashchange (a page to open at is dropped once opened), and a page
  //turned never reaches the address at all: the place it saves as it reads is where it is
  var replace = history.replaceState;
  history.replaceState = function () {
    var done = replace.apply(this, arguments);
    zcmSeen();
    return done;
  };
  var fetched = window.fetch;
  window.fetch = function (resource, init) {
    try {
      var saved = String(resource).match(/\\/api\\/comics\\/([^\\/?]+)\\/progress$/);
      if (saved && init && init.method === "PUT" && window.pywebview && window.pywebview.api && window.pywebview.api.turned)
        window.pywebview.api.turned(saved[1], JSON.parse(init.body).position);
    } catch (error) {}
    return fetched.apply(this, arguments);
  };
}
"""


#how much memory the reader takes, every minute while the window is open, and where it is, so a window that
#freezes leaves a trail in the log: on a small machine the web process grows until the system swaps. /proc
#only, so Linux only; the reader's own processes - WebKit's are under it - and the machine's memory and swap
def processes(proc="/proc"):
    found = {}
    for pid in os.listdir(proc):
        if not pid.isdigit():
            continue
        fields = {}
        try:
            with open(os.path.join(proc, pid, "status"), encoding="utf-8", errors="replace") as handle:
                for line in handle:
                    key, _, value = line.partition(":")
                    fields[key] = value.strip()
        except OSError:
            #gone between the listing and the reading
            continue
        rss = fields.get("VmRSS", "0 kB").split()[0]
        found[int(pid)] = (fields.get("Name", "?"), int(fields.get("PPid") or 0), int(rss) if rss.isdigit() else 0)
    return found


def under(pid, found):
    family, adding = [], [pid]
    while adding:
        each = adding.pop(0)
        if each in found:
            family.append(each)
            adding.extend(child for child, (_, parent, _) in sorted(found.items()) if parent == each)
    return family


def meminfo(proc="/proc"):
    said = {}
    try:
        with open(os.path.join(proc, "meminfo"), encoding="utf-8") as handle:
            for line in handle:
                key, _, value = line.partition(":")
                if value.split() and value.split()[0].isdigit():
                    said[key] = int(value.split()[0])
    except OSError:
        pass
    return said


def megabytes(kb):
    return "{0:.0f} MB".format(kb / 1024)


#where the page is, as a person would say it: a comic's name looked up once by its id, with the id kept
#when the reader cannot be asked (a password, or the server is the thing that stopped)
READ_ROUTE = re.compile(r"^/read/([^/?]+)(?:/(\d+))?")


#the page is the one last saved for the comic on screen (turned: its id and position, from 0); the address's own
#page is only where it opened, and a comic tried at random saves nothing until it is really read
def place(address, names, turned=None, ask=True):
    if not address:
        return "no page yet"
    parts = urllib.parse.urlsplit(address)
    found = READ_ROUTE.match(parts.fragment)
    if not found:
        return "at #" + parts.fragment if parts.fragment else "at " + address
    comic = found.group(1)
    if turned and turned[0] == comic:
        page = str(turned[1] + 1)
    else:
        page = found.group(2)
    if ask and comic not in names:
        names[comic] = None
        try:
            asked = "{0}://{1}/api/comics/{2}".format(parts.scheme, parts.netloc, comic)
            with urllib.request.urlopen(asked, timeout=5) as response:
                names[comic] = json.load(response).get("title")
        except (OSError, ValueError, AttributeError):
            pass
    return "reading {0}{1} (#{2})".format(names.get(comic) or comic, " page " + page if page else "", parts.fragment)


def heartbeat_line(pid, address, names, proc="/proc", turned=None):
    found = processes(proc)
    family = under(pid, found)
    each = ", ".join("{0} {1}".format(found[one][0], megabytes(found[one][2])) for one in family)
    memory = meminfo(proc)
    swap = memory.get("SwapTotal", 0) - memory.get("SwapFree", 0)
    return "memory: {0} ({1} in all); {2} available, swap {3} of {4} used; {5}".format(
        each, megabytes(sum(found[one][2] for one in family)), megabytes(memory.get("MemAvailable", 0)),
        megabytes(swap), megabytes(memory.get("SwapTotal", 0)), place(address, names, turned))


def heartbeat(app, every=60):
    while True:
        #never stops for an error: a heartbeat that died quietly would look like a machine that froze
        try:
            print("{0}: {1}".format(APP, heartbeat_line(os.getpid(), app._address, app._names, turned=app._turned)),
                  flush=True)
        except Exception as error:
            print("{0}: heartbeat failed: {1!r}".format(APP, error), flush=True)
        time.sleep(every)


#the process that draws the page can end while the window stays open, showing its last picture and answering
#nothing: it looks like a freeze, and the heartbeat only shows the process missing up to a minute later. this is
#WebKit's reason for it ("crashed" is also what it says of a process killed from outside), said at once. on the
#window's own thread, so the reader is not asked for a name: one the heartbeat has not looked up is an id. `then`
#is what the app does about it, which only the caller knows
def ended_line(reason, app, then="Close the reader and open it again"):
    said = getattr(reason, "value_nick", None) or str(reason)
    return "WebKit's web process ended: {0}; {1}. {2}".format(
        said, place(app._address, app._names, app._turned, ask=False), then)


SETTINGS_PAGE = """<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>ZornCoMix Reader</title><style>
body { font: 15px/1.5 system-ui, sans-serif; background: #141312; color: #e8e4df; margin: 0; padding: 2em; }
main { max-width: 40em; margin: 0 auto; }
h1 { font-size: 1.4em; font-weight: 600; }
fieldset { border: 1px solid #3a3633; border-radius: 6px; margin: 0 0 1em; padding: .8em 1em; }
legend { padding: 0 .3em; }
label { display: block; margin: .3em 0; }
.row { display: flex; gap: .5em; }
input[type=text] { flex: 1; font: inherit; background: #1f1d1b; color: inherit; border: 1px solid #4a4541;
                   border-radius: 4px; padding: .3em .5em; }
button { font: inherit; background: #2d2a27; color: inherit; border: 1px solid #4a4541; border-radius: 4px;
         padding: .3em .9em; cursor: pointer; }
button.go { background: #c8873a; color: #141312; border-color: #c8873a; font-weight: 600; }
.note { color: #a59d95; font-size: .9em; }
#problem { color: #e88a7a; min-height: 1.5em; }
</style></head><body><main>
<h1>ZornCoMix Reader</h1>
<fieldset><legend><label><input type="radio" name="mode" value="local"> A library on this computer</label></legend>
  <div class="row"><input type="text" id="library" placeholder="The folder holding Uncompressed, or any folder of archives">
  <button onclick="pick('library', 'folder')">Browse…</button></div>
  <p class="note">The reader keeps its place and thumbnails in its own folder, not in the library.</p>
</fieldset>
<fieldset><legend><label><input type="radio" name="mode" value="remote"> A reader running elsewhere</label></legend>
  <div class="row"><input type="text" id="remote" placeholder="http://my-nas:8082/"></div>
</fieldset>
<fieldset><legend>Flash player (optional)</legend>
  <div class="row"><input type="text" id="flash_player" placeholder="Empty: flash plays in the page">
  <button onclick="pick('flash_player', 'file')">Browse…</button></div>
  <p class="note">Only for a computer whose web engine cannot play flash: a native Ruffle player opens flash files instead.</p>
</fieldset>
<p id="problem"></p>
<button class="go" onclick="save()">Open the reader</button>
<span class="note">&nbsp; Ctrl+, comes back here.</span>
</main><script>
function field(name) { return document.getElementById(name); }
function chosen() { var on = document.querySelector("input[name=mode]:checked"); return on ? on.value : ""; }
async function pick(name, kind) {
  var path = await window.pywebview.api.pick(kind);
  if (path) {
    field(name).value = path;
    if (name === "library") document.querySelector("input[value=local]").checked = true;
  }
}
async function save() {
  field("problem").textContent = "";
  var said = await window.pywebview.api.save({ mode: chosen(), library: field("library").value.trim(),
    remote: field("remote").value.trim(), flash_player: field("flash_player").value.trim() });
  if (said.problem) field("problem").textContent = said.problem;
  else location.href = said.open;
}
for (const name of ["library", "remote"])
  field(name).addEventListener("input", function () { document.querySelector("input[value=" + (name === "library" ? "local" : "remote") + "]").checked = true; });
window.addEventListener("pywebviewready", async function () {
  var now = await window.pywebview.api.current();
  for (const name of ["library", "remote", "flash_player"]) field(name).value = now[name] || "";
  if (now.mode) document.querySelector("input[value=" + now.mode + "]").checked = true;
  if (now.problem) field("problem").textContent = now.problem;
});
</script></body></html>
"""


COMIC_ID = re.compile(r"^[0-9A-Za-z_-]+\Z")


#the files of pages copied or sent, kept a day (handoff.py)
def handed_folder():
    return os.path.join(data_folder(), "handed")


class App:
    #what the settings page calls (pywebview's js_api: each public method, called on a thread of its own). the
    #window and the server are kept in names starting with _, which pywebview does not hand to the page
    def __init__(self, settings, folder=None):
        self._settings = settings
        self._folder = folder
        self._window = None
        self._server = None
        self._served = None
        self._port = None
        self._address = None
        self._turned = None
        self._names = {}

    def seen(self, address):
        #where the page is now (KEY_SCRIPT), for the heartbeat
        if isinstance(address, str):
            self._address = address

    def turned(self, comic, position):
        #the place the reader saved as it read (KEY_SCRIPT), for the heartbeat
        if isinstance(comic, str) and isinstance(position, int) and not isinstance(position, bool):
            self._turned = (comic, position)

    #a page's right-click menu (pagemenu.ts): the programs it can be sent to, its picture copied, and the sending.
    #each answers {"said"} or {"problem"} for the page to show
    def send_names(self):
        return list(handoff.programs(self._settings.get("send_to")))

    def copy_picture(self, comic, n):
        def copied():
            path, media = handoff.fetch(handoff.page_url(self._origin(), comic, n), handed_folder())
            handoff.copy_picture(path, media)
            return "Picture copied"
        return self._handed("copied", comic, n, copied)

    def send_page(self, name, comic, n, title):
        command = handoff.programs(self._settings.get("send_to")).get(name)
        if command is None:
            return {"problem": "There is no {0} in send_to in the app's settings.json.".format(name)}
        return self._handed("sent to {0}".format(name), comic, n, lambda: handoff.send(
            name, command, self._origin(), comic, n, str(title), handed_folder()))

    def _origin(self):
        parts = urllib.parse.urlsplit(self.address())
        return "{0}://{1}".format(parts.scheme, parts.netloc)

    def _handed(self, what, comic, n, give):
        #which page is the page's to say, and nothing else: an id and a number, so neither can be more of an address
        if not isinstance(comic, str) or not COMIC_ID.match(comic) or type(n) is not int or n < 0:
            return {"problem": "That is not a page the app knows."}
        try:
            said = give()
        except (handoff.Refused, OSError, RuntimeError) as error:
            print("{0}: page {1} of {2} not {3}: {4}".format(APP, n + 1, comic, what, error), flush=True)
            return {"problem": str(error)}
        print("{0}: page {1} of {2} {3}".format(APP, n + 1, comic, what), flush=True)
        return {"said": said}

    def current(self):
        shown = {key: self._settings.get(key, "") for key in ("mode", "library", "remote", "flash_player")}
        shown["problem"] = problem(self._settings) if self._settings.get("mode") else None
        return shown

    def pick(self, kind):
        import webview

        dialog = webview.FileDialog.FOLDER if kind == "folder" else webview.FileDialog.OPEN
        picked = self._window.create_file_dialog(dialog)
        return picked[0] if picked else None

    def save(self, choice):
        changed = dict(self._settings)
        changed.update({key: str(choice.get(key) or "") for key in ("mode", "library", "remote", "flash_player")
                        if isinstance(choice, dict)})
        said = problem(changed)
        if said is None and changed["flash_player"] and not os.path.isfile(changed["flash_player"]):
            said = "There is no file {0}.".format(changed["flash_player"])
        if said:
            return {"problem": said}
        self._settings.update(changed)
        save_settings(self._settings, self._folder)
        #the page goes to the reader itself: pywebview hands a call's answer back to the page that made it, and
        #a window sent elsewhere from here had no page left to take it ("_returnValuesCallbacks ... is not a
        #function" on the console)
        try:
            return {"open": self.address()}
        except RuntimeError as error:
            return {"problem": str(error)}

    def open_settings(self):
        #the same, with no answer to wait for: the page is changed once this call's (empty) answer is back
        threading.Timer(0.3, self._window.load_html, args=(SETTINGS_PAGE,)).start()

    #the address to open for the settings as they are: a remote reader's own, or the local server's, started
    #(or started again, for another library) as needed
    def address(self):
        if self._settings["mode"] == "remote":
            return self._settings["remote"]
        wanted = (self._settings["library"], self._settings.get("data") or "")
        if self._server is None or self._served != wanted:
            self.stop()
            self._server, port = start_server(reader_config(self._settings))
            self._served = wanted
            self._port = port
            print("{0}: library {1} on http://127.0.0.1:{2}/".format(APP, self._settings["library"], port), flush=True)
        return "http://127.0.0.1:{0}/".format(self._port)

    def stop(self):
        if self._server is not None:
            self._server.should_exit = True
            self._server = None


#whether a dead web process may be brought back, given when it has been brought back lately: three times in a
#minute at most, so a page that kills the process as it loads is left as it is rather than reloaded without end.
#the times are kept in `lately`, which this adds to
def may_reload(lately, now, most=3, within=60):
    lately[:] = [then for then in lately if now - then < within]
    if len(lately) >= most:
        return False
    lately.append(now)
    return True


def hook_gtk(window, settings, app):
    #WebKitGTK only. pywebview sends clicked target=_blank links to the system browser, but a script's
    #window.open comes through WebKit's "create" signal, which it leaves unconnected, so the reader's "Open link"
    #and "Open flash file" did nothing. and WebKitGTK has no back/forward keys of its own, as browsers add.
    #pywebview's "shown" handlers run off the GTK thread, so this connects on it
    try:
        from gi.repository import Gdk, GLib
        from webview.platforms.gtk import BrowserView, webkit
    except ImportError:
        return

    def opened(view, action):
        uri = action.get_request().get_uri()
        threading.Thread(target=open_elsewhere, args=(uri, settings.get("flash_player"), data_folder(),
                                                      settings.get("announce")), daemon=True).start()
        #no view of its own: WebKit makes no window
        return None

    lately = []

    #the web process dying (an image decoder falling over with no memory left, say) leaves the window and the
    #network process alive, so the last frame stays on screen and nothing says it is dead. it is said at once, with
    #where the reader was, and the page is loaded again: the reader's route is in the address's # and its place is
    #on the server, so the comic opens where it was. not when the app itself stopped it, which is only said
    def ended(view, reason):
        nick = getattr(reason, "value_nick", None) or str(reason)
        if nick == "terminated-by-api":
            print("{0}: {1}".format(APP, ended_line(reason, app, "The app stopped it itself")), flush=True)
            return
        if may_reload(lately, time.monotonic()):
            print("{0}: {1}".format(APP, ended_line(reason, app, "Reloading the page")), flush=True)
            view.reload()
        else:
            print("{0}: {1}".format(APP, ended_line(reason, app, "It has ended again and again, so the page is left "
                                                    "as it is. Close the reader and open it again")), flush=True)

    def history(gtk_window, event, view):
        mods = event.state & (Gdk.ModifierType.SHIFT_MASK | Gdk.ModifierType.CONTROL_MASK | Gdk.ModifierType.MOD1_MASK)
        alt = mods == Gdk.ModifierType.MOD1_MASK
        if event.keyval == Gdk.KEY_Back or (alt and event.keyval == Gdk.KEY_Left):
            if view.can_go_back():
                view.go_back()
            return True
        if event.keyval == Gdk.KEY_Forward or (alt and event.keyval == Gdk.KEY_Right):
            if view.can_go_forward():
                view.go_forward()
            return True
        return False

    #a mouse's back/forward buttons (8 and 9, BTN_SIDE/BTN_EXTRA) are buttons, not keys, and WebKitGTK can hand
    #them to the page as a plain click, opening whatever card is under the pointer. both press and release are
    #kept from the page, so no half of a click reaches it, and only a single press moves (a quick double press
    #also sends a 2BUTTON_PRESS, which would go back twice)
    def side_button(view, event):
        if event.button not in (8, 9):
            return False
        if event.type == Gdk.EventType.BUTTON_PRESS:
            if event.button == 8 and view.can_go_back():
                view.go_back()
            elif event.button == 9 and view.can_go_forward():
                view.go_forward()
        return True

    def connect():
        browser = BrowserView.instances[window.uid]
        #WebKit's caches sized for one document, not a browser's many: decoded pictures of pages long passed are
        #let go sooner. not DOCUMENT_VIEWER, which turns the disk cache off too, and a reader on another machine
        #would send every thumbnail again. the reader changes only its #, so the smaller back/forward cache costs
        #nothing. pywebview makes this context itself (storage_path), so it is set here, once the view exists
        browser.webview.get_context().set_cache_model(webkit.CacheModel.DOCUMENT_BROWSER)
        browser.webview.connect("create", opened)
        browser.webview.connect("web-process-terminated", ended)
        #on the toplevel window, so the keys work wherever the focus is; it sees a key before the page does
        browser.window.connect("key-press-event", history, browser.webview)
        #on the view itself: a button goes to the widget under the pointer first and up to the window last, by
        #which time WebKit has already made it a click
        browser.webview.connect("button-press-event", side_button)
        browser.webview.connect("button-release-event", side_button)
        return False

    GLib.idle_add(connect)


#what this launch opens: the saved settings, or a library or address given for this window only (a test library,
#a test server), which is never saved and is named in the title, so a launcher can find that window again
def launched(settings, library=None, address=None):
    settings = dict(settings)
    if library:
        settings.update(mode="local", library=os.path.abspath(library), data="")
        return settings, "{0} - {1}".format(APP, settings["library"])
    if address:
        settings.update(mode="remote", remote=address)
        return settings, "{0} - {1}".format(APP, address)
    return settings, APP


#a window's size, kept as it closes: into the settings as saved, not as launched, so a window opened on a test
#library leaves the saved choice alone
def save_size(size, folder=None):
    saved = load_settings(folder)
    saved.update({key: size[key] for key in ("width", "height", "maximized")})
    save_settings(saved, folder)


def run_window(settings, folder=None, show_settings=False, title=APP):
    linux_environment()
    import webview

    app = App(settings, folder)
    first = SETTINGS_PAGE if show_settings or problem(settings) else None
    url = None
    if first is None:
        try:
            url = app.address()
        except RuntimeError as error:
            print("{0}: {1}".format(APP, error), flush=True)
            first = SETTINGS_PAGE
    window = webview.create_window(title, url=url, html=first, js_api=app, width=settings["width"],
                                   height=settings["height"], maximized=settings["maximized"],
                                   background_color=BACKGROUND)
    app._window = window

    def loaded():
        window.evaluate_js(KEY_SCRIPT)

    def maximized():
        settings["maximized"] = True

    def restored():
        settings["maximized"] = False

    def resized(width, height):
        if not settings["maximized"]:
            settings["width"], settings["height"] = width, height

    def closing():
        save_size(settings, folder)

    window.events.loaded += loaded
    window.events.maximized += maximized
    window.events.restored += restored
    window.events.resized += resized
    window.events.closing += closing
    window.events.shown += lambda: hook_gtk(window, settings, app)
    #not private: the reader keeps its theme in the page's localStorage, and the HTTP cache spares the server
    #thumbnails it has already sent. one for every library and address, as a browser's profile is
    storage = os.path.join(data_folder(), "webview")
    os.makedirs(storage, exist_ok=True)
    if os.path.isfile("/proc/meminfo"):
        threading.Thread(target=heartbeat, args=(app,), name="heartbeat", daemon=True).start()
    limit_webkit_memory()
    webview.start(private_mode=False, storage_path=storage)
    app.stop()


def run_server(settings, port):
    #--no-window: the server alone, for a browser on this machine to open (ChromeOS's Chrome on a Crostini
    #library: Crostini forwards localhost ports). still only on 127.0.0.1
    said = problem(dict(settings, mode="local"))
    if said:
        print("{0}: {1} Choose it in the window's settings, or pass --library.".format(APP, said), flush=True)
        return 2
    import uvicorn

    from comicreader.app import create_app

    print("{0} on http://127.0.0.1:{1}/: library {2}".format(APP, port, settings["library"]), flush=True)
    uvicorn.run(create_app(reader_config(settings)), host="127.0.0.1", port=port, log_level="warning")
    return 0


def main(argv=None):
    parser = argparse.ArgumentParser(prog="python -m comicreader.window",
                                     description="The ZornCoMix Reader in a window of its own.")
    parser.add_argument("--settings", action="store_true", help="open the settings first (also Ctrl+, in the window)")
    once = parser.add_mutually_exclusive_group()
    once.add_argument("--library", metavar="DIR", help="read this library folder, for this window only")
    once.add_argument("--address", metavar="URL", help="open the reader at this address, for this window only")
    parser.add_argument("--no-window", action="store_true", help="run only the server, on 127.0.0.1")
    parser.add_argument("--port", type=int, default=8082, help="the server's port with --no-window (default 8082)")
    args = parser.parse_args(argv)
    #on Linux, where WebKitGTK's processes share the reader's output; WebView2's on Windows keep their own
    if sys.platform.startswith("linux"):
        restore = stamp_output()
        if restore:
            atexit.register(restore)
    settings, title = launched(load_settings(), args.library, args.address)
    if args.library or args.address:
        said = problem(settings)
        if said:
            parser.error(said)
    if args.no_window:
        return run_server(settings, args.port)
    run_window(settings, show_settings=args.settings, title=title)
    return 0


if __name__ == "__main__":
    sys.exit(main())
