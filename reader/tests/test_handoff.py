#a page handed out of the app: its file fetched whole under its own name, and given to the program the settings
#name. the clipboards themselves need a window and a person, and are left out
import http.server
import io
import json
import os
import sys
import threading

import pytest
from PIL import Image

from comicreader import handoff, window


def picture(kind, frames=1, mode="RGB"):
    made = [Image.new(mode, (8, 8), n * 40) if mode == "L" else Image.new(mode, (8, 8), (n * 40, 0, 0))
            for n in range(frames)]
    out = io.BytesIO()
    made[0].save(out, kind, **({"save_all": True, "append_images": made[1:]} if frames > 1 else {}))
    return out.getvalue()


#a reader's answers for a few pages of one comic: what it says is behind each, and each one's file
@pytest.fixture
def served():
    pages = {}

    class Answer(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            status, headers, body = pages.get(self.path, (404, {}, b""))
            self.send_response(status)
            for key, value in {"Content-Length": str(len(body)), **headers}.items():
                self.send_header(key, value)
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_):
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Answer)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield "http://127.0.0.1:{0}".format(server.server_port), pages
    server.shutdown()
    server.server_close()


def stand_in(**found):
    return 200, {"Content-Type": "application/json"}, json.dumps(found).encode()


GIF = picture("GIF", frames=3)
#a program that writes down what it was given, and the file's bytes beside it
NOTES = "import json,shutil,sys; json.dump(sys.argv[2:], open(sys.argv[1], 'w')); shutil.copy(sys.argv[2], sys.argv[1] + '.file')"


def test_a_page_is_fetched_whole_under_the_name_the_reader_gives_it(served, tmp_path):
    origin, pages = served
    pages["/api/comics/ab12/pages/3"] = (200, {"Content-Type": "image/gif", "Content-Disposition":
                                               "inline; filename*=utf-8''caf%C3%A9%3F.gif"}, GIF)
    path, media = handoff.fetch(handoff.page_url(origin, "ab12", 3), str(tmp_path / "handed"))
    assert os.path.basename(path) == "café_.gif" and media == "image/gif"
    with open(path, "rb") as handle:
        assert handle.read() == GIF


def test_a_page_cut_off_part_way_is_refused_not_handed_over(served, tmp_path):
    origin, pages = served
    pages["/api/comics/ab12/pages/3"] = (200, {"Content-Type": "image/gif", "Content-Length": str(len(GIF) + 5)}, GIF)
    with pytest.raises(handoff.Refused, match="part way"):
        handoff.fetch(handoff.page_url(origin, "ab12", 3), str(tmp_path))


def test_a_reader_with_a_password_is_said_to_be_the_reason(served, tmp_path):
    origin, pages = served
    pages["/api/comics/ab12/pages/3"] = (401, {}, b"")
    with pytest.raises(handoff.Refused, match="password"):
        handoff.fetch(handoff.page_url(origin, "ab12", 3), str(tmp_path))


@pytest.mark.parametrize("given, media, kept", [
    ("page12.png", "image/png", "page12.png"),
    ("../../up.png", "image/png", "_.._up.png"),
    ("C:\\x|y.png", "image/png", "C__x_y.png"),
    ("con.png", "image/png", "_con.png"),
    (None, "image/png", "page.png"),
    ("a" * 300 + ".png", "image/png", "a" * 120 + ".png"),
])
def test_a_site_s_name_is_made_one_this_machine_can_keep(given, media, kept):
    assert handoff.safe_name(given, media) == kept


def test_a_moving_picture_gives_no_pixels_and_a_still_one_gives_a_png(tmp_path):
    def looked(name, body):
        (tmp_path / name).write_bytes(body)
        return handoff.look_at(str(tmp_path / name))

    assert looked("moving.gif", GIF) == (True, None)
    still = picture("PNG")
    assert looked("still.png", still) == (False, still)
    for kind in ("JPEG", "GIF", "WEBP"):
        moving, pixels = looked("still." + kind.lower(), picture(kind))
        assert not moving and Image.open(io.BytesIO(pixels)).format == "PNG"
    #not a picture pillow knows: its file alone
    assert looked("odd.png", b"not a picture") == (False, None)


def test_hand_offs_are_cleared_a_day_after_and_not_before(tmp_path):
    for name in ("old", "new"):
        (tmp_path / name).mkdir()
        (tmp_path / name / "page.png").write_bytes(b"x")
    now = os.stat(str(tmp_path / "new")).st_mtime
    os.utime(str(tmp_path / "old"), (now - 25 * 3600, now - 25 * 3600))
    handoff.clear_old(str(tmp_path), now)
    assert [each.name for each in tmp_path.iterdir()] == ["new"]
    handoff.clear_old(str(tmp_path / "missing"))


def test_a_command_is_filled_in_one_argument_at_a_time_and_only_once():
    values = {"file": "/a b/page.gif", "url": "http://x/", "title": "The {file} \"comic\"", "page": 5}
    assert handoff.filled(["send", "--photo={file}", "{title}, page {page}", "{other}"], values) == \
        ["send", "--photo=/a b/page.gif", "The {file} \"comic\", page 5", "{other}"]


def test_a_program_written_wrongly_is_left_out_and_the_rest_kept():
    good = {"Friends": ["send", "{file}"]}
    assert handoff.programs(dict(good, A="send", B=[], C=["send", 1], D=[""])) == good
    for broken in (None, "send", ["send"]):
        assert handoff.programs(broken) == {}


def test_a_page_is_sent_as_its_own_file(served, tmp_path):
    origin, pages = served
    pages["/api/comics/ab12/pages/3/standin"] = stand_in(kind=None)
    pages["/api/comics/ab12/pages/3"] = (200, {"Content-Type": "image/gif",
                                               "Content-Disposition": 'inline; filename="strip.gif"'}, GIF)
    notes = tmp_path / "notes"
    said = handoff.send("Friends", [sys.executable, "-c", NOTES, str(notes), "{file}", "{url}", "{title}", "{page}"],
                        origin, "ab12", 3, "MyComic", str(tmp_path / "handed"), wait=60)
    assert said == "Sent to Friends"
    file, url, title, page = json.loads(notes.read_text())
    assert os.path.basename(file) == "strip.gif"
    assert (url, title, page) == (origin + "/api/comics/ab12/pages/3", "MyComic", "4")
    assert (tmp_path / "notes.file").read_bytes() == GIF


def test_a_stand_in_sends_the_video_behind_it_and_a_link_its_own_address(served):
    origin, pages = served
    page = origin + "/api/comics/ab12/pages/3"
    pages["/api/comics/ab12/pages/3/standin"] = stand_in(kind="video", url="/elsewhere")
    assert handoff.real_thing(origin, "ab12", 3) == (page + "/original", page + "/original")
    pages["/api/comics/ab12/pages/3/standin"] = stand_in(kind="link", address="https://example.com/v/1")
    assert handoff.real_thing(origin, "ab12", 3) == (page, "https://example.com/v/1")
    #the address given ends in the file's name where the reader says one, and never leaves the reader
    pages["/api/comics/ab12/pages/3/standin"] = stand_in(kind=None, direct="/api/comics/ab12/pages/3/strip.gif")
    assert handoff.real_thing(origin, "ab12", 3) == (page, page + "/strip.gif")
    pages["/api/comics/ab12/pages/3/standin"] = stand_in(kind=None, direct=".example.com/strip.gif")
    assert handoff.real_thing(origin, "ab12", 3) == (page, page)


def test_a_program_that_fails_says_its_last_line(served, tmp_path):
    origin, pages = served
    pages["/api/comics/ab12/pages/3/standin"] = stand_in(kind=None)

    def run(code, wait=60):
        return handoff.send("Friends", [sys.executable, "-c", code], origin, "ab12", 3, "", str(tmp_path), wait=wait)

    with pytest.raises(handoff.Refused, match="Friends failed: no network$"):
        run("import sys; print('trying'); sys.exit('no network')")
    with pytest.raises(handoff.Refused, match="exit 3"):
        run("import sys; sys.exit(3)")
    with pytest.raises(handoff.Refused, match="could not be started"):
        handoff.send("Friends", [str(tmp_path / "missing")], origin, "ab12", 3, "", str(tmp_path))
    #one still going is left to it
    assert run("import time; time.sleep(2)", wait=0.1) == "Handed to Friends"


@pytest.mark.skipif(os.name != "nt", reason="batch files are windows'")
def test_a_batch_file_is_refused():
    with pytest.raises(handoff.Refused, match="batch file"):
        handoff.send("Friends", ["send.CMD", "{title}"], "http://127.0.0.1:1", "ab12", 3, "a&b", "")


def test_the_page_names_a_page_and_a_program_and_nothing_else(monkeypatch, tmp_path):
    asked = []
    monkeypatch.setattr(window, "data_folder", lambda: str(tmp_path))
    monkeypatch.setattr(window.handoff, "send", lambda *given: asked.append(given) or "Sent to Friends")
    command = ["send", "{file}"]
    app = window.App(dict(window.DEFAULTS, mode="remote", remote="http://example.com:8082/#/",
                          send_to={"Friends": command, "Broken": "send"}))
    assert app.send_names() == ["Friends"]
    assert app.send_page("Friends", "ab12", 4, "MyComic") == {"said": "Sent to Friends"}
    assert asked == [("Friends", command, "http://example.com:8082", "ab12", 4, "MyComic", str(tmp_path / "handed"))]
    for comic, n in (("../x", 1), ("ab12\n", 1), (None, 1), ("ab12", -1), ("ab12", "1"), ("ab12", True)):
        assert "problem" in app.send_page("Friends", comic, n, "")
        assert "problem" in app.copy_picture(comic, n)
    assert "problem" in app.send_page("calc.exe", "ab12", 4, "")
    assert len(asked) == 1
