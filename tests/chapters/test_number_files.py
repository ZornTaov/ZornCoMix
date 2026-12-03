#numbering a comic scraped without --prefix, from the web page: a site that names its images by when each was
#uploaded, and uploaded its oldest pages again last, leaves names the pages cannot be lined up by. the record the
#scrape kept says which file it saved for each page, so the numbers come from that.
import zipfile

import pytest

from conftest import open_page, pages_in, read_meta, run, wait_until, write_index, write_meta

NAMES = ["1769352740-comic1.png", "1769352823-comic2.png", "comic3.png", "1570217909-comic4.png", "12_comic5.png"]
NUMBERED = ["{0:04d}_{1}".format(n, name) for n, name in enumerate(NAMES, 1)]


@pytest.fixture
def comic(library, config):
    folder = library / "Uncompressed" / "MyComic"
    lines = []
    write_meta(folder, {"schema": 2, "settings": {
        "url": "https://x.test/p5", "output": "Uncompressed/MyComic", "cbz_path": "CBZs/MyComic.cbz", "increment": 5,
        "prefix": False, "cbz": True}, "history": {"index_cache": "MyComic.test.jsonl"}})
    for n, name in enumerate(NAMES, 1):
        (folder / name).write_bytes(b"\x89PNG" + bytes(100 * n))
        lines.append({"n": n, "url": "https://x.test/p{0}".format(n), "src": "https://x.test/img/" + name,
                      "file": name, "title": "Page {0}".format(n), "bytes": 4 + 100 * n})
    write_index(config / "index" / "MyComic.test.jsonl", lines)
    with zipfile.ZipFile(str(library / "CBZs" / "MyComic.cbz"), "w") as zf:
        for name in NAMES:
            zf.write(str(folder / name), name)
    return folder


def test_the_page_numbers_files_whose_names_are_in_no_order(library, comic, web):
    page = web()
    code, plan = page.call("/api/renumber", {"name": "Uncompressed/MyComic", "dry_run": True})
    assert code == 200 and plan["count"] == 5, plan
    assert plan["names"][0] == "{0}  ->  {1}".format(NAMES[0], NUMBERED[0]), plan
    assert pages_in(comic) == sorted(NAMES), "looking renamed them"

    code, queued = page.call("/api/renumber", {"name": "Uncompressed/MyComic"})
    assert code == 200 and queued["label"] == "Number the files: Uncompressed/MyComic", queued
    assert page.wait_idle(120)
    _, state = page.call("/api/state")
    done = next(job for job in state["history"] if job["id"] == queued["queued"])
    assert not done["error"] and done["outcome"] == "5 file(s) numbered", done

    assert pages_in(comic) == NUMBERED
    settings = read_meta(comic)["settings"]
    assert settings["prefix"] is True and settings["increment"] == 5, settings
    with zipfile.ZipFile(str(library / "CBZs" / "MyComic.cbz")) as zf:
        assert [name for name in zf.namelist() if name.endswith(".png")] == NUMBERED
    #now that the names are in order, it lines up as any comic does
    aligned = run("chapters.py", "align", comic, "--root", library)
    assert aligned.returncode == 0, aligned.stdout[-800:]
    code, again = page.call("/api/renumber", {"name": "Uncompressed/MyComic", "dry_run": True})
    assert code == 200 and again["count"] == 0, again


def test_a_comic_names_keep_from_settling_is_said_to_want_numbers(library, comic, web):
    run("chapters.py", "align", comic, "--root", library)
    page = web()
    _, answer = page.call("/api/pages", {"name": "Uncompressed/MyComic"})
    assert answer["settled"] is False and answer["wants_numbers"] is True, answer
    #a file the record does not name is for the reader to place first, and numbering would refuse
    (comic / "found-elsewhere.png").write_bytes(b"\x89PNG")
    _, answer = page.call("/api/pages", {"name": "Uncompressed/MyComic"})
    assert answer["wants_numbers"] is False, answer
    (comic / "found-elsewhere.png").unlink()
    run("chapters.py", "renumber", comic, "--root", library)
    _, answer = page.call("/api/pages", {"name": "Uncompressed/MyComic"})
    assert answer["settled"] is True and answer["wants_numbers"] is False, answer


@pytest.mark.browser
def test_the_pages_tab_numbers_the_files(library, comic, web, browser):
    run("chapters.py", "align", comic, "--root", library)
    page = web()
    open_page(browser, page.base + "/")
    edit = "document.querySelector('[data-edit=\"Uncompressed/MyComic\"]')"
    wait_until(lambda: browser.execute_script("return " + edit), why="the comic never listed")
    browser.execute_script(edit + ".click()")
    wait_until(lambda: browser.execute_script("return document.getElementById('editor').open"),
               why="the editor never opened")
    #the first new names are in what is asked, and nothing is queued until it is agreed to
    browser.execute_script("document.getElementById('edit-pages').click()")
    wait_until(lambda: "Press Number the files" in browser.execute_script(
        "return document.getElementById('pf-said').textContent"), why="the tab never said what would settle it")
    browser.execute_script("window.confirm = (text) => { window.asked = text; return true; };"
                           "document.getElementById('pf-number').click()")
    said = "return document.getElementById('pf-msg').textContent"
    wait_until(lambda: "5 file(s) numbered" in browser.execute_script(said), why="the tab never said it was done")
    assert NUMBERED[0] in browser.execute_script("return window.asked")
    assert pages_in(comic) == NUMBERED


def test_a_file_the_record_does_not_name_leaves_it_to_the_alignment(library, comic):
    (comic / "found-elsewhere.png").write_bytes(b"\x89PNG")
    done = run("chapters.py", "renumber", comic, "--root", library)
    assert done.returncode == 2 and "has not been lined up yet" in done.stdout, done.stdout
    run("chapters.py", "align", comic, "--root", library)
    done = run("chapters.py", "renumber", comic, "--root", library)
    assert done.returncode == 2 and "not settled" in done.stdout, done.stdout
    assert "found-elsewhere.png" in pages_in(comic) and NAMES[0] in pages_in(comic)


def test_a_comic_another_program_scrapes_is_not_numbered(comic, web):
    meta = read_meta(comic)
    meta["settings"]["scraper"] = "example"
    write_meta(comic, meta)
    code, answer = web().call("/api/renumber", {"name": "Uncompressed/MyComic"})
    assert code == 400 and "plugin" in answer["error"], answer
