#the archives the reader holds open for turning pages are let go once nobody is reading them: windows will not
#replace or rename a file that is open, so one held for a comic read long ago stopped the updater repacking it on
#the same machine. the clock is the test's, so nothing here waits
import os

from conftest import comic_folder, page_names

from comiclib import cbz


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


def test_an_archive_left_alone_is_let_go_and_can_be_replaced(library, client):
    folder = comic_folder(library, "MyComic", 3, settings={"cbz_path": "CBZs/MyComic.cbz"})
    archive = library / "CBZs" / "MyComic.cbz"
    cbz.write(str(archive), str(folder), page_names(folder))
    api, app = client()
    sources = app.state.library.sources
    clock = sources.clock = Clock()
    comic = next(iter(app.state.library.comics.values()))

    assert api.get("/api/comics/{0}/pages/0".format(comic["id"])).status_code == 200
    assert len(sources.open) == 1
    #still being read: a page turned within the limit keeps it, and counts from then
    clock.now += sources.idle - 1
    sources.close_idle()
    assert api.get("/api/comics/{0}/pages/1".format(comic["id"])).status_code == 200
    clock.now += sources.idle - 1
    sources.close_idle()
    assert len(sources.open) == 1

    clock.now += 1
    sources.close_idle()
    assert not sources.open and not sources.used
    #what the updater does to an archive that has grown: a new one moved over it
    cbz.write(str(archive) + ".packing", str(folder), page_names(folder)[:2])
    os.replace(str(archive) + ".packing", str(archive))
    #and reading on opens it afresh
    assert api.get("/api/comics/{0}/pages/0".format(comic["id"])).status_code == 200
    assert len(sources.open) == 1
