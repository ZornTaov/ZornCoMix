#a smaller copy of a page far bigger than the screen asking for it. a decoded picture takes four bytes a pixel
#however small its file is, so a comic drawn at 4500x6300 is over a hundred megabytes a page, and a small
#machine reading ahead runs out of memory. nothing in the library is touched: the copy is made as it is asked for
import io

#a page only a little wider than asked for is sent as it is: a new copy would cost sharpness and save little
SPARE = 1.25
NARROWEST, WIDEST = 320, 8192
KINDS = ("image/jpeg", "image/png", "image/webp")


def smaller(body, media, width):
    #the picture no wider than width, in its own format, or None to send it as it is. only the width is held
    #to: a scrolled comic's pages can be very tall strips, and are no sharper for being made narrow
    if media not in KINDS:
        return None
    from PIL import Image
    width = max(NARROWEST, min(width, WIDEST))
    try:
        with Image.open(io.BytesIO(body)) as found:
            #an animation would come out as its first frame
            if getattr(found, "is_animated", False):
                return None
            #a camera's "shown on its side": the browser turns it, so what is across is what is stored down
            turned = found.getexif().get(274, 1) >= 5
            across = found.height if turned else found.width
            if across <= width * SPARE:
                return None
            scale = width / across
            size = (max(1, round(found.width * scale)), max(1, round(found.height * scale)))
            kind = found.format
            keep = {key: found.info[key] for key in ("exif", "icc_profile") if found.info.get(key)}
            #a jpeg is decoded at a half or a quarter from the start, which is most of the work saved
            found.draft(found.mode, size)
            picture = found
            if picture.mode in ("1", "P"):
                picture = picture.convert("RGBA" if "transparency" in found.info else "RGB")
            picture = picture.resize(size, Image.LANCZOS)
            out = io.BytesIO()
            picture.save(out, kind, quality=85, **keep)
            return out.getvalue()
    except Exception:  # noqa: BLE001 - whatever Pillow cannot resize the browser may still show
        return None
