#a page far bigger than the screen asking for it is sent smaller, and everything else as it is
import io

from conftest import comic_folder, page_names, png
from PIL import Image

from comicreader.smaller import smaller
from comiclib import cbz


def shape(body):
    with Image.open(io.BytesIO(body)) as found:
        return found.format, found.size


def made(kind, size, mode="RGB", **options):
    out = io.BytesIO()
    Image.new(mode, size).save(out, kind, **options)
    return out.getvalue()


def test_a_big_page_is_made_no_wider_than_asked_in_its_own_format():
    assert shape(smaller(made("JPEG", (1800, 2520)), "image/jpeg", 600)) == ("JPEG", (600, 840))
    assert shape(smaller(made("PNG", (1800, 900), "RGBA"), "image/png", 600)) == ("PNG", (600, 300))
    assert shape(smaller(made("WEBP", (1800, 900)), "image/webp", 600)) == ("WEBP", (600, 300))


def test_what_is_left_as_it_is():
    #only a little wider than asked, a tall strip of the right width, an animation, and no picture at all
    assert smaller(made("JPEG", (700, 900)), "image/jpeg", 600) is None
    assert smaller(made("PNG", (600, 9000)), "image/png", 600) is None
    frames = [Image.new("RGB", (1800, 900), shade) for shade in ("red", "blue")]
    out = io.BytesIO()
    frames[0].save(out, "WEBP", save_all=True, append_images=frames[1:])
    assert smaller(out.getvalue(), "image/webp", 600) is None
    assert smaller(b"not a picture", "image/jpeg", 600) is None


def test_see_through_parts_and_a_turned_camera_picture_are_kept():
    with Image.open(io.BytesIO(smaller(made("PNG", (1800, 900), "P", transparency=0), "image/png", 600))) as found:
        assert found.convert("RGBA").getpixel((0, 0))[3] == 0
    exif = Image.Exif()
    exif[274] = 6
    #stored on its side: what the browser shows across is what is stored down
    body = smaller(made("JPEG", (2400, 1800), exif=exif.tobytes()), "image/jpeg", 600)
    with Image.open(io.BytesIO(body)) as found:
        assert found.size == (800, 600) and found.getexif()[274] == 6


def test_a_page_is_sent_smaller_only_when_asked(library, client):
    folder = comic_folder(library, "MyComic", 1)
    (folder / "0001_page1.png").write_bytes(png(1200, 1800))
    cbz.write(str(library / "CBZs" / "MyComic.cbz"), str(folder), page_names(folder))
    api, _ = client()
    address = "/api/comics/{0}/pages/0".format(api.get("/api/library").json()["comics"][0]["id"])
    full, small = api.get(address), api.get(address, params={"w": 400})
    assert shape(full.content)[1] == (1200, 1800)
    assert shape(small.content)[1] == (400, 600)
    assert full.headers["etag"] != small.headers["etag"]
