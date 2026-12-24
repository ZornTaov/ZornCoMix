#the app's entry point without its window: the settings it keeps, what it opens for them, the server it starts
#for a local library (on 127.0.0.1 only), and where it sends a flash file. pywebview is never imported here -
#the container image does not have it, and the server half must not need it
import json
import os
import sys
import urllib.request
from urllib.parse import quote

import pytest

from comicreader import window


@pytest.fixture
def folder(tmp_path):
    return str(tmp_path / "settings")


def test_settings_start_empty_and_come_back_as_saved(folder, library):
    settings = window.load_settings(folder)
    assert settings == window.DEFAULTS
    settings.update(mode="local", library=str(library), width=900)
    window.save_settings(settings, folder)
    assert window.load_settings(folder) == settings


def test_damaged_or_foreign_settings_open_the_settings_page_rather_than_failing(folder, tmp_path):
    (tmp_path / "settings").mkdir()
    path = tmp_path / "settings" / "settings.json"
    path.write_text("{ not json")
    assert window.load_settings(folder) == window.DEFAULTS
    path.write_text(json.dumps({"mode": "remote", "remote": "http://example.com:8082/", "something": 1}))
    loaded = window.load_settings(folder)
    assert loaded["remote"] == "http://example.com:8082/" and "something" not in loaded


def test_what_is_wrong_with_a_choice_is_said(library, tmp_path):
    assert window.problem({"mode": ""}) is not None
    assert window.problem({"mode": "local", "library": ""}) == "Choose the library folder."
    assert "no folder" in window.problem({"mode": "local", "library": str(tmp_path / "missing")})
    assert window.problem({"mode": "local", "library": str(library)}) is None
    assert window.problem({"mode": "remote", "remote": "my-nas:8082"}) is not None
    assert window.problem({"mode": "remote", "remote": "http://example.com:8082/"}) is None


def test_the_local_server_listens_only_on_this_machine_at_a_free_port(library, tmp_path):
    settings = dict(window.DEFAULTS, mode="local", library=str(library), data=str(tmp_path / "data"))
    server, port = window.start_server(window.reader_config(settings), scan_in_background=False)
    try:
        assert port > 0
        assert server.servers[0].sockets[0].getsockname()[0] == "127.0.0.1"
        with urllib.request.urlopen("http://127.0.0.1:{0}/api/health".format(port), timeout=10) as answer:
            assert json.load(answer)["comics"] == 0
    finally:
        server.should_exit = True


def test_a_library_or_address_given_at_launch_is_for_that_window_only(folder, library):
    saved = dict(window.DEFAULTS, mode="remote", remote="http://example.com:8082/", width=900)
    window.save_settings(saved, folder)
    settings, title = window.launched(window.load_settings(folder), address="http://127.0.0.1:8082/")
    assert settings["remote"] == "http://127.0.0.1:8082/"
    assert title == "ZornCoMix Reader - http://127.0.0.1:8082/"
    settings, title = window.launched(window.load_settings(folder), library=str(library))
    assert settings["mode"] == "local" and title.endswith(str(library))
    #closed, the test window keeps its size and nothing else
    settings.update(width=640, maximized=True)
    window.save_size(settings, folder)
    assert window.load_settings(folder) == dict(saved, width=640, maximized=True)
    assert window.launched(saved) == (saved, "ZornCoMix Reader")


def test_each_library_keeps_its_own_data(library, tmp_path):
    other = tmp_path / "other"
    one = window.library_data({"library": str(library)})
    assert one == window.library_data({"library": str(library) + os.sep})
    assert one != window.library_data({"library": str(other)})
    assert window.library_data({"library": str(library), "data": str(tmp_path / "mine")}) == str(tmp_path / "mine")


def test_a_remote_reader_starts_no_server(folder):
    app = window.App(dict(window.DEFAULTS, mode="remote", remote="http://example.com:8082/"), folder)
    assert app.address() == "http://example.com:8082/"
    assert app._server is None


def test_the_settings_page_saves_a_good_choice_and_is_told_where_to_go(folder):
    #the page goes there itself: a window moved on from python left the call's answer with no page to take it
    app = window.App(dict(window.DEFAULTS), folder)
    assert "problem" in app.save({"mode": "remote", "remote": "nowhere"})
    assert window.load_settings(folder)["mode"] == ""
    said = app.save({"mode": "remote", "remote": "http://example.com:8082/", "flash_player": ""})
    assert said == {"open": "http://example.com:8082/"}
    assert window.load_settings(folder)["remote"] == "http://example.com:8082/"


def test_a_flash_player_that_is_not_there_is_refused(folder, tmp_path):
    app = window.App(dict(window.DEFAULTS), folder)
    said = app.save({"mode": "remote", "remote": "http://example.com/", "flash_player": str(tmp_path / "ruffle")})
    assert "no file" in said["problem"] and window.load_settings(folder)["mode"] == ""


def test_a_flash_page_gives_its_file_from_what_it_says_or_from_its_page_number():
    swf = "http://127.0.0.1:8082/api/comics/ab12/pages/4/original"
    assert window.swf_address("http://127.0.0.1:8082/#/flash/ab12/5?swf=" + quote(swf, safe="")) == swf
    #a reader from before ?swf=: page 5 in the address is page 4 in the api
    assert window.swf_address("http://127.0.0.1:8082/#/flash/ab12/5") == swf
    assert window.swf_address("http://127.0.0.1:8082/#/flash/ab12/0") is None
    assert window.swf_address("https://www.youtube.com/watch?v=xJytGuN4mDg") is None


def test_flash_without_a_player_and_every_other_address_go_to_the_browser(monkeypatch, tmp_path):
    opened = []
    monkeypatch.setattr(window.webbrowser, "open", lambda uri, *rest: opened.append(uri))
    monkeypatch.setattr(window, "is_flash", lambda uri: pytest.fail("no player: nothing to ask"))
    page = "http://127.0.0.1:8082/#/flash/ab12/5"
    window.open_elsewhere(page, "", str(tmp_path))
    window.open_elsewhere("https://example.com/", "", str(tmp_path))
    assert opened == [page, "https://example.com/"]


def test_a_hand_off_is_announced_only_by_a_command_the_settings_give(monkeypatch, tmp_path):
    ran = []
    monkeypatch.setattr(window.subprocess, "Popen", lambda command, **_: ran.append(command))
    monkeypatch.setattr(window.webbrowser, "open", lambda *_: None)
    window.open_elsewhere("https://www.youtube.com/watch?v=xJytGuN4mDg", "", str(tmp_path))
    assert ran == []
    commands = {"link": ["opening", "--app-id", "browser"], "flash": ["opening", "--app-id", "player"]}
    window.open_elsewhere("https://www.youtube.com/watch?v=xJytGuN4mDg", "", str(tmp_path), commands)
    assert ran == [["opening", "--app-id", "browser", "youtube.com"]]
    #a hand-edited file that says something else is no reason for a link not to open
    for broken in ({"link": "opening"}, {"link": [1, 2]}, ["opening"], None):
        window.announce(broken, "link", "example.com")
    assert len(ran) == 1


def test_a_flash_hand_off_is_announced_as_flash(monkeypatch, tmp_path):
    ran = []
    player = tmp_path / "ruffle"
    player.write_text("")
    monkeypatch.setattr(window.subprocess, "Popen", lambda command, **_: ran.append(command))
    monkeypatch.setattr(window, "is_flash", lambda uri: True)
    window.open_elsewhere("http://127.0.0.1:8082/#/flash/ab12/5", str(player), str(tmp_path),
                          {"flash": ["opening"]})
    assert ran[0] == ["opening", "Flash"]
    assert ran[1][0] == str(player)


def test_announce_failing_to_start_is_not_an_error():
    window.announce({"link": [os.path.join("no", "such", "program")]}, "link", "example.com")


def test_linux_gets_what_webkitgtk_needs_without_overriding_a_launcher(monkeypatch):
    monkeypatch.setattr(sys, "platform", "linux")
    environ = {"GST_PLUGIN_FEATURE_RANK": "mine"}
    window.linux_environment(environ)
    assert environ == {"GST_PLUGIN_FEATURE_RANK": "mine", "NO_AT_BRIDGE": "1", "LANG": "en_US.UTF-8"}
    kept = {"LC_ALL": "de_DE.UTF-8"}
    window.linux_environment(kept)
    assert "LANG" not in kept
    monkeypatch.setattr(sys, "platform", "win32")
    untouched = {}
    window.linux_environment(untouched)
    assert untouched == {}


#run in a process of its own, since it rewires fds 1 and 2: the reader's print, a traceback-style write to
#stderr, and a child writing straight to the fd it inherited, as WebKit's processes do
STAMPED = """
import os, subprocess, sys
from comicreader import window
restore = window.stamp_output()
print("the reader's own", flush=True)
sys.stderr.write("on stderr\\n")
subprocess.run([sys.executable, "-c", "import os; os.write(2, b'a child of its own\\\\n')"])
restore()
"""


def test_every_line_of_the_output_is_dated_children_included(tmp_path):
    import re
    import subprocess

    log = tmp_path / "window.log"
    reader = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    with open(log, "wb") as out:
        subprocess.run([sys.executable, "-c", STAMPED], stdout=out, stderr=subprocess.STDOUT, timeout=60,
                       env=dict(os.environ, PYTHONPATH=reader), check=True)
    lines = log.read_text().splitlines()
    assert sorted(re.sub(r"^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d ", "", line) for line in lines) == [
        "a child of its own", "on stderr", "the reader's own"]
    assert all(re.match(r"\d{4}-\d\d-\d\d \d\d:\d\d:\d\d ", line) for line in lines)


def fake_proc(root, table, meminfo):
    for pid, (name, parent, rss) in table.items():
        (root / str(pid)).mkdir()
        (root / str(pid) / "status").write_text("Name:\t{0}\nPPid:\t{1}\nVmRSS:\t{2} kB\n".format(name, parent, rss))
    (root / "self").mkdir()
    (root / "meminfo").write_text("".join("{0}: {1} kB\n".format(key, value) for key, value in meminfo.items()))


def test_the_heartbeat_counts_the_reader_and_every_process_under_it(tmp_path):
    #WebKit's network process under the reader, its web process under that, and one that is not the reader's
    fake_proc(tmp_path, {10: ("python", 1, 102400), 11: ("WebKitNetworkPr", 10, 30720),
                         12: ("WebKitWebProces", 11, 409600), 13: ("firefox-esr", 1, 512000)},
              {"MemAvailable": 204800, "SwapTotal": 3145728, "SwapFree": 2097152})
    line = window.heartbeat_line(10, None, {}, proc=str(tmp_path))
    assert line == ("memory: python 100 MB, WebKitNetworkPr 30 MB, WebKitWebProces 400 MB (530 MB in all); "
                    "200 MB available, swap 1024 MB of 3072 MB used; no page yet")


def test_the_heartbeat_names_the_comic_or_keeps_its_id_when_the_reader_cannot_be_asked():
    names = {"e43a744f3f0b": "MyComic"}
    assert window.place("http://my-nas:8082/#/read/e43a744f3f0b/5", names) == \
        "reading MyComic page 5 (#/read/e43a744f3f0b/5)"
    #nothing listens on port 1: the id stays, asked only once
    assert window.place("http://127.0.0.1:1/#/read/abc123/2", names) == "reading abc123 page 2 (#/read/abc123/2)"
    assert names["abc123"] is None
    assert window.place("http://my-nas:8082/#/", names) == "at #/"
    assert window.place("http://my-nas:8082/", names) == "at http://my-nas:8082/"


def test_webkit_is_limited_to_a_quarter_of_the_machines_memory():
    #a 2 GB laptop, as its /proc/meminfo says it: 500 MB, freed from 250 MB and harder from 400
    assert window.memory_pressure({"MemTotal": 2050480}) == (500, 0.5, 0.8)
    assert window.memory_pressure({"MemTotal": 8 * 1024 * 1024}) == (2048, 0.5, 0.8)
    #never so low that relief never stops, on a very small machine
    assert window.memory_pressure({"MemTotal": 512 * 1024}) == (256, 0.5, 0.8)
    assert window.memory_pressure({}) is None


def test_webkits_memory_is_left_alone_off_linux_or_without_meminfo(monkeypatch, tmp_path):
    monkeypatch.setattr(sys, "platform", "win32")
    assert window.limit_webkit_memory(str(tmp_path)) is None
    monkeypatch.setattr(sys, "platform", "linux")
    assert window.limit_webkit_memory(str(tmp_path / "no-proc")) is None


def test_a_dead_web_process_is_brought_back_but_not_without_end():
    lately = []
    assert [window.may_reload(lately, t) for t in (0, 10, 20, 30)] == [True, True, True, False]
    #a minute on, the first of them no longer counts
    assert window.may_reload(lately, 61) is True


def test_the_heartbeat_follows_the_place_the_reader_saved_not_the_page_it_opened_at():
    names = {"e43a744f3f0b": "MyComic", "abc123": "Other"}
    #opened at page 1, read on to page 40: the address never changes, the saves do
    assert window.place("http://my-nas:8082/#/read/e43a744f3f0b/1", names, ("e43a744f3f0b", 39)) == \
        "reading MyComic page 40 (#/read/e43a744f3f0b/1)"
    #the address without its page, as the reader leaves it once a comic is open
    assert window.place("http://my-nas:8082/#/read/e43a744f3f0b", names, ("e43a744f3f0b", 0)) == \
        "reading MyComic page 1 (#/read/e43a744f3f0b)"
    #a save from the comic before is not this one's page
    assert window.place("http://my-nas:8082/#/read/abc123", names, ("e43a744f3f0b", 39)) == \
        "reading Other (#/read/abc123)"
    #tried at random: nothing saved yet
    assert window.place("http://my-nas:8082/#/read/abc123/try", names) == "reading Other (#/read/abc123/try)"


def test_the_page_tells_the_app_where_it_is():
    app = window.App(dict(window.DEFAULTS))
    app.seen("http://my-nas:8082/#/read/abc/1")
    app.seen(None)
    assert app._address == "http://my-nas:8082/#/read/abc/1"
    app.turned("abc", 41)
    app.turned("abc", "42")
    app.turned("abc", True)
    assert app._turned == ("abc", 41)


def test_a_web_process_that_ends_is_logged_with_its_reason_without_asking_the_reader(monkeypatch):
    class Reason:
        value_nick = "exceeded-memory-limit"

    def asked(*args, **kwargs):
        raise AssertionError("the reader was asked on the window's own thread")

    monkeypatch.setattr(window.urllib.request, "urlopen", asked)
    app = window.App(dict(window.DEFAULTS))
    app.seen("http://my-nas:8082/#/read/abc123")
    app.turned("abc123", 5)
    line = window.ended_line(Reason(), app)
    assert "ended: exceeded-memory-limit; reading abc123 page 6 (#/read/abc123)." in line
    #still to be looked up by the heartbeat, and named once it has been
    assert app._names == {}
    app._names["abc123"] = "MyComic"
    assert "reading MyComic page 6" in window.ended_line(Reason(), app)


def test_the_line_for_a_web_process_that_ended_says_what_the_app_does_about_it():
    class Reason:
        value_nick = "crashed"

    app = window.App(dict(window.DEFAULTS))
    #the app reloads the page when it can; only when it cannot is the reader asked to restart
    assert window.ended_line(Reason(), app, "Reloading the page").endswith(". Reloading the page")
    assert window.ended_line(Reason(), app).endswith(". Close the reader and open it again")


def test_the_server_half_never_needs_pywebview():
    assert "webview" not in sys.modules
