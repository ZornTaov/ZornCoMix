#the server as the web page uses it: the library with what is unread, a page's bytes cached for good once
#the page names its version, where a comic was read up to, and the real file behind a stand-in.
import base64
import zipfile

from conftest import comic_folder, page_names, png

from comiclib import cbz


def single(library, name="MyComic", pages=5, **options):
    folder = comic_folder(library, name, pages, **options)
    archive = library / "CBZs" / (name + ".cbz")
    cbz.write(str(archive), str(folder), page_names(folder))
    return folder, archive


def first(api):
    return api.get("/api/library").json()["comics"][0]


def test_the_library_says_what_is_unread_and_new(library, client):
    folder, archive = single(library)
    api, _ = client()
    comic = first(api)
    assert (comic["title"], comic["pages"], comic["unread"], comic["position"]) == ("MyComic", 5, 5, None)
    saved = api.put("/api/comics/{0}/progress".format(comic["id"]), json={"position": 4}).json()
    assert saved["position"] == 4 and saved["key"] == "page5.png"
    comic = first(api)
    assert (comic["unread"], comic["new"]) == (0, 0)

    for n in (6, 7):
        (folder / "{0:04d}_page{0}.png".format(n)).write_bytes(png(40, 60, n))
    cbz.append(str(archive), str(folder), page_names(folder))
    api.post("/api/scan")
    comic = first(api)
    assert (comic["pages"], comic["unread"], comic["new"], comic["position"]) == (7, 2, 2, 4)


def test_how_far_down_a_page_is_kept_with_the_place(library, client, tmp_path):
    single(library)
    api, _ = client()
    comic_id = first(api)["id"]
    api.put("/api/comics/{0}/progress".format(comic_id), json={"position": 2, "part": 0.375})
    details = api.get("/api/comics/{0}".format(comic_id)).json()
    assert (details["position"], details["part"]) == (2, 0.375)
    #nothing wild is kept
    api.put("/api/comics/{0}/progress".format(comic_id), json={"position": 2, "part": "nonsense"})
    assert api.get("/api/comics/{0}".format(comic_id)).json()["part"] == 0


def test_many_comics_are_marked_read_and_unread_at_once(library, client):
    #a folder or series from its menu: each read to its own last page, one gone since is passed over
    single(library, "MyComic", pages=5)
    single(library, "OtherComic", pages=3)
    api, _ = client()
    ids = [comic["id"] for comic in api.get("/api/library").json()["comics"]]
    marked = api.put("/api/progress", json={"comics": ids + ["gone"], "read": True}).json()
    assert marked["marked"] == 2
    comics = api.get("/api/library").json()["comics"]
    assert sorted((comic["position"], comic["unread"]) for comic in comics) == [(2, 0), (4, 0)]
    api.put("/api/progress", json={"comics": ids, "read": False})
    assert [comic["position"] for comic in api.get("/api/library").json()["comics"]] == [None, None]


def test_a_data_folder_from_before_gains_the_new_column(tmp_path):
    #progress kept by a reader from before "part" was a column is still read, and can be added to
    import sqlite3

    from comicreader.store import Store
    path = tmp_path / "old.db"
    old = sqlite3.connect(str(path))
    old.execute("CREATE TABLE progress (series TEXT PRIMARY KEY, key TEXT, position INTEGER NOT NULL, "
                "seen INTEGER NOT NULL, updated REAL NOT NULL)")
    old.execute("INSERT INTO progress VALUES ('abc', 'page.png', 7, 10, 1.0)")
    old.commit()
    old.close()
    store = Store(str(path))
    assert store.progress("abc")["position"] == 7 and store.progress("abc")["part"] == 0
    assert store.save_progress("abc", "page.png", 8, 10, 0.5)["part"] == 0.5


def test_a_page_named_with_its_version_is_kept_for_good(library, client):
    single(library)
    api, _ = client()
    comic = api.get("/api/comics/{0}".format(first(api)["id"])).json()
    version, width, height, standin, media = comic["pages"][2]
    assert (width, height, standin, media) == (40, 60, 0, None)
    page = api.get("/api/comics/{0}/pages/2?v={1}".format(comic["id"], version))
    assert page.status_code == 200 and page.headers["content-type"] == "image/png"
    assert "immutable" in page.headers["cache-control"]
    again = api.get("/api/comics/{0}/pages/2".format(comic["id"]), headers={"If-None-Match": page.headers["etag"]})
    assert again.status_code == 304
    #without the version it is asked about every time, since page 2 is not always the same page
    assert api.get("/api/comics/{0}/pages/2".format(comic["id"])).headers["cache-control"] == "no-cache"
    assert api.get("/api/comics/{0}/pages/99".format(comic["id"])).status_code == 404


def test_a_page_saved_from_the_reader_is_named_as_the_site_named_it(library, client):
    #not after its place in the address, and without the number a scrape put in front. a comic whose site
    #numbers every page by date keeps its date, and a name in any script survives the header
    single(library)
    with zipfile.ZipFile(str(library / "CBZs" / "Dated.cbz"), "w") as zf:
        for name in ("2019_01_05.png", "2019_02_11.png", "2020_01_07-été.png"):
            zf.writestr(name, png(40, 60))
    api, _ = client()
    named = {}
    for comic in api.get("/api/library").json()["comics"]:
        named[comic["title"]] = [api.get("/api/comics/{0}/pages/{1}".format(comic["id"], n))
                                 .headers["content-disposition"] for n in range(comic["pages"])]
    assert named["MyComic"][2] == 'inline; filename="page3.png"'
    assert named["Dated"][:2] == ['inline; filename="2019_01_05.png"', 'inline; filename="2019_02_11.png"']
    assert named["Dated"][2] == "inline; filename*=utf-8''2020_01_07-%C3%A9t%C3%A9.png"


def test_a_page_number_that_comes_to_mean_another_page_gets_another_address(library, client):
    #the archive unchanged, but the reader now counting a page it skipped before: every number after it means
    #a different picture, and a browser keeping pages for good by address must not show the old one
    folder, archive = single(library)
    api, app = client()
    comic = next(iter(app.state.library.comics.values()))
    before = app.state.library.stream(comic)["pages"]
    stream = app.state.library.stream(comic)
    shifted = [dict(page, entry="other-" + page["entry"]) for page in stream["pages"]]
    source = app.state.library.sources.cached(comic["sources"][0])
    app.state.library.sources.known[comic["sources"][0]] = dict(source, pages=[
        {k: v for k, v in page.items() if k not in ("source", "v")} for page in shifted])
    after = app.state.library.stream(comic)["pages"]
    assert all(old["v"] != new["v"] for old, new in zip(before, after))
    #and two pages of one archive never share an address's version
    assert len({page["v"] for page in before}) == len(before)


def test_a_cover_is_made_from_the_first_page(library, client):
    single(library)
    api, _ = client()
    cover = api.get("/api/comics/{0}/cover".format(first(api)["id"]))
    assert cover.status_code == 200 and cover.content[:3] == b"\xff\xd8\xff"


def test_a_stand_in_opens_the_video_it_stands_for_and_can_seek_in_it(library, client):
    video = b"\x00\x00\x00\x18ftypmp42" + bytes(range(256)) * 4
    single(library, extra={"0006_clip.mp4": video})
    api, _ = client()
    comic = api.get("/api/comics/{0}".format(first(api)["id"])).json()
    assert comic["pages"][5][3] == 1
    said = api.get("/api/comics/{0}/pages/5/standin".format(comic["id"])).json()
    assert said["kind"] == "video" and said["name"] == "0006_clip.mp4"
    part = api.get(said["url"], headers={"Range": "bytes=0-9"})
    assert part.status_code == 206 and part.content == video[:10]
    #saved as the video, played rather than downloaded when opened in a tab of its own - and its stand-in as
    #the picture it is
    assert part.headers["content-disposition"] == 'inline; filename="clip.mp4"'
    assert api.get("/api/comics/{0}/pages/5".format(comic["id"])).headers["content-disposition"] == \
        'inline; filename="clip.png"'
    page = "/api/comics/{0}/pages/0".format(comic["id"])
    assert api.get(page + "/standin").json() == {"kind": None, "direct": page + "/page1.png"}
    #the address to give someone ends in the file's own name, and is the same file
    assert said["direct"] == said["url"] + "/clip.mp4"
    part = api.get(said["direct"], headers={"Range": "bytes=0-9"})
    assert part.status_code == 206 and part.content == video[:10]
    named = api.get(page + "/page1.png")
    assert named.status_code == 200 and named.content == api.get(page).content
    #what is not a file's name is no address
    assert api.get(page + "/nonsense").status_code == 404
    assert api.get(said["url"] + "/nonsense").status_code == 404


def test_settings_are_kept_for_every_comic_and_for_one(library, client):
    single(library)
    api, _ = client()
    comic_id = first(api)["id"]
    api.put("/api/settings", json={"fit": "width", "direction": "ltr"})
    api.put("/api/comics/{0}/settings".format(comic_id), json={"direction": "rtl"})
    assert api.get("/api/settings").json() == {"fit": "width", "direction": "ltr"}
    assert api.get("/api/comics/{0}".format(comic_id)).json()["settings"] == {"direction": "rtl"}


def test_the_librarys_settings_are_kept_apart_and_come_with_the_library(library, client):
    single(library)
    api, _ = client()
    assert api.get("/api/library").json()["settings"] == {}
    api.put("/api/library/settings", json={"recentDays": 30, "clearRead": True})
    assert api.get("/api/library/settings").json() == {"recentDays": 30, "clearRead": True}
    assert api.get("/api/library").json()["settings"] == {"recentDays": 30, "clearRead": True}
    assert api.get("/api/settings").json() == {}
    assert api.put("/api/library/settings", json=[1, 2]).status_code == 400


def test_the_hidden_list_is_kept_with_the_librarys_settings_for_every_device(library, client):
    #hiding is the page's own filter: the server keeps the list and the switch as it keeps any shelf setting, and
    #still lists every comic, so a device that shows the hidden ones needs nothing more from it
    single(library)
    api, _ = client()
    given = {"hidden": ["Manga", "Comic/MyComic"], "showHidden": False}
    api.put("/api/library/settings", json=given)
    assert api.get("/api/library").json()["settings"] == given
    assert len(api.get("/api/library").json()["comics"]) == 1


def test_a_comic_in_no_series_has_no_series_settings(library, client):
    comic_folder(library, "MyComic", 2, settings={"cbz": False})
    api, _ = client()
    comic_id = first(api)["id"]
    assert api.get("/api/comics/{0}".format(comic_id)).json()["seriesSettings"] == {}
    assert api.put("/api/comics/{0}/series/settings".format(comic_id), json={"gap": 0}).status_code == 409


def test_settings_kept_for_a_series_are_seen_from_every_chapter_of_it(library, client):
    #a comic from elsewhere, one archive per chapter, is a comic per chapter: settings meant for the whole
    #of it are kept once for the series, not for the chapter they were set in
    shelf = library / "CBZs" / "SomeAuthor"
    shelf.mkdir()
    for name in ("Their Comic - c001.cbz", "Their Comic - c002.cbz"):
        with zipfile.ZipFile(str(shelf / name), "w") as zf:
            zf.writestr("01.png", png(4, 4))
    api, _ = client()
    chapters = [comic["id"] for comic in api.get("/api/library").json()["comics"] if comic["series"] == "Their Comic"]
    assert len(chapters) == 2
    api.put("/api/comics/{0}/series/settings".format(chapters[0]), json={"gap": 0, "padding": 0})
    for chapter in chapters:
        details = api.get("/api/comics/{0}".format(chapter)).json()
        assert (details["seriesSettings"], details["settings"]) == ({"gap": 0, "padding": 0}, {})


def test_a_password_is_asked_for_everything_but_the_home_screen_icon(library, client):
    single(library)
    api, _ = client(password="hunter2")
    assert api.get("/api/library").status_code == 401
    good = base64.b64encode(b"anyone:hunter2").decode()
    bad = base64.b64encode(b"anyone:wrong").decode()
    assert api.get("/api/library", headers={"Authorization": "Basic " + bad}).status_code == 401
    assert api.get("/api/library", headers={"Authorization": "Basic " + good}).status_code == 200
    assert api.get("/manifest.webmanifest").status_code == 404, "not asked for a password, only not there"


def test_the_openapi_spec_is_served(library, client):
    single(library)
    api, _ = client()
    spec = api.get("/api/openapi.json")
    assert spec.status_code == 200
    body = spec.json()
    assert "openapi" in body and "paths" in body
    assert "/api/library" in body["paths"]
