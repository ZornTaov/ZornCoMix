#a page of a comic handed out of the app: its picture put on the clipboard, or its file given to a program the
#settings name. the page says only which comic and which page; what is fetched, and what is run, is worked out
#here, so a reader running elsewhere never says what this machine runs. for window.py, and like it imports
#nothing of a window's until one is there to need it
import http.client
import json
import mimetypes
import os
import pathlib
import re
import shutil
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.request

#how long a file handed over is kept. what is on the clipboard is a file's path, and is pasted whenever
#whoever copied it gets to it, so it cannot go once the call is done
KEPT_HOURS = 24
#how long a program is waited for, to say how it went. one still going after it - a picture opened in an
#editor - is simply left running
WAIT = 20


#what went wrong, said so the page can show it
class Refused(Exception):
    pass


ILLEGAL = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
DEVICES = re.compile(r"^(con|prn|aux|nul|com\d|lpt\d)(\.|$)", re.IGNORECASE)


#a name this machine can keep, from the one the reader gives a saved page. it came from a site once, so it is
#no path, and no name windows keeps for a device
def safe_name(name, media):
    name = ILLEGAL.sub("_", name or "").strip(" .")
    stem, extension = os.path.splitext(name)
    if not extension:
        extension = mimetypes.guess_extension(media or "") or ""
    stem = stem[:120].rstrip(" .") or "page"
    return ("_" if DEVICES.match(stem) else "") + stem + extension


#hand-offs from before, cleared away. one still in use (windows will not delete an open file) goes another time
def clear_old(folder, now=None):
    before = (now or time.time()) - KEPT_HOURS * 3600
    try:
        found = list(os.scandir(folder))
    except OSError:
        return
    for each in found:
        try:
            if each.is_dir(follow_symlinks=False) and each.stat().st_mtime < before:
                shutil.rmtree(each.path, ignore_errors=True)
        except OSError:
            pass


def opened(url):
    try:
        return urllib.request.urlopen(url, timeout=60)
    except urllib.error.HTTPError as error:
        if error.code == 401:
            raise Refused("This reader asks for a password, which the app cannot give it for this yet.")
        raise Refused("The reader answered {0} for that page; try again.".format(error.code))
    except (OSError, ValueError) as error:
        raise Refused("The reader could not be asked for that page ({0}).".format(error))


#an address's file, byte for byte as the reader gives it, in a folder of its own under `folder` so it can keep
#its own name. the path and the kind of file it is
def fetch(url, folder):
    os.makedirs(folder, exist_ok=True)
    clear_old(folder)
    with opened(url) as response:
        media = response.headers.get_content_type()
        path = os.path.join(tempfile.mkdtemp(dir=folder), safe_name(response.headers.get_filename(), media))
        try:
            with open(path, "wb") as handle:
                shutil.copyfileobj(response, handle)
        except (OSError, http.client.HTTPException) as error:
            raise Refused("The page could not be saved to hand it over ({0}).".format(error))
        #a connection dropped part way reads as an ordinary end, and half a picture would be sent as a whole one
        said = response.headers.get("Content-Length")
        if said and said.isdigit() and os.path.getsize(path) != int(said):
            raise Refused("The page stopped coming part way; try again.")
    return path, media


def page_url(origin, comic, n, original=False):
    return "{0}/api/comics/{1}/pages/{2}{3}".format(origin, comic, n, "/original" if original else "")


#what page n really is, behind any stand-in: the address of its file, and the address to give for it. a video
#or flash is its own file; a link has no file, so the picture standing in for it goes with the link's address
def real_thing(origin, comic, n):
    picture = page_url(origin, comic, n)
    with opened(picture + "/standin") as response:
        try:
            found = json.load(response)
        except ValueError:
            found = {}
    #the file's address ending in its name, from a reader that gives one
    direct = found.get("direct")
    given = origin + direct if isinstance(direct, str) and direct.startswith("/api/comics/") else None
    if found.get("kind") in ("video", "flash"):
        original = page_url(origin, comic, n, original=True)
        return original, given or original
    if found.get("kind") == "link" and found.get("address"):
        return picture, found["address"]
    return picture, given or picture


#whether a picture moves, and a still one's pixels as a png for programs that take no file. a picture pillow
#cannot read is given as its file alone, as a moving one is: its pixels would be one frame of it
def look_at(path):
    from io import BytesIO

    try:
        from PIL import Image

        with Image.open(path) as picture:
            if getattr(picture, "n_frames", 1) > 1:
                return True, None
            if picture.format == "PNG":
                with open(path, "rb") as handle:
                    return False, handle.read()
            out = BytesIO()
            #quick rather than small: it goes no further than this machine's memory
            (picture if picture.mode in ("RGB", "RGBA", "L") else picture.convert("RGBA")).save(
                out, "PNG", compress_level=1)
            return False, out.getvalue()
    except Exception:
        return False, None


#a picture on the clipboard as several things at once, whoever pastes choosing: its file, which a chat attaches
#whole, moving pictures and all, and for a still one its pixels, for a program that takes no files
def copy_picture(path, media):
    moving, pixels = look_at(path)
    if os.name == "nt":
        copy_windows(path, moving, pixels)
    else:
        copy_gtk(path, media, pixels)


def copy_windows(path, moving, pixels):
    import clr

    clr.AddReference("System.Windows.Forms")
    clr.AddReference("System.Drawing")
    from System import Array, Byte
    from System.Collections.Specialized import StringCollection
    from System.Drawing import Bitmap
    from System.IO import MemoryStream
    from System.Threading import ApartmentState, Thread, ThreadStart
    from System.Windows.Forms import Clipboard, DataObject

    failed = []

    def put():
        try:
            data = DataObject()
            files = StringCollection()
            files.Add(path)
            data.SetFileDropList(files)
            if moving and path.lower().endswith(".gif"):
                with open(path, "rb") as handle:
                    data.SetData("GIF", False, MemoryStream(Array[Byte](handle.read())))
            if pixels:
                #a png keeps what is see-through, where a bitmap is all that older programs take
                data.SetData("PNG", False, MemoryStream(Array[Byte](pixels)))
                data.SetImage(Bitmap(MemoryStream(Array[Byte](pixels))))
            #True: windows takes a copy of its own, so it is still there once the app is closed
            Clipboard.SetDataObject(data, True)
        except Exception as error:
            failed.append(error)

    #the clipboard is only for a single-threaded apartment, which the threads pywebview answers the page on are not
    thread = Thread(ThreadStart(put))
    thread.SetApartmentState(ApartmentState.STA)
    thread.Start()
    thread.Join()
    if failed:
        raise Refused("The clipboard would not take the picture ({0}).".format(failed[0]))


#what answers a paste on linux: a program there asks whoever copied, each time, so this is kept until the next
#copy, and a picture copied goes from the clipboard as the app closes
OWNER = []


def copy_gtk(path, media, pixels):
    from gi.repository import Gdk, GLib, Gtk

    with open(path, "rb") as handle:
        body = handle.read()
    kinds = {media: body}
    if pixels:
        kinds.setdefault("image/png", pixels)
    failed = []
    done = threading.Event()

    def asked(_widget, selection, info, _time):
        if info == 0:
            selection.set_uris([pathlib.Path(path).as_uri()])
        else:
            selection.set(selection.get_target(), 8, list(kinds.values())[info - 1])

    def put():
        try:
            owner = Gtk.Invisible()
            owner.connect("selection-get", asked)
            #all in one call: on wayland each call makes a new offer, which takes the place of the one before
            Gtk.selection_add_targets(owner, Gdk.SELECTION_CLIPBOARD, [
                Gtk.TargetEntry.new(kind, 0, info) for info, kind in enumerate(["text/uri-list", *kinds])])
            if not Gtk.selection_owner_set(owner, Gdk.SELECTION_CLIPBOARD, Gtk.get_current_event_time()):
                failed.append("another program has it")
            OWNER[:] = [owner]
        except Exception as error:
            failed.append(error)
        done.set()
        return False

    #gtk is only for its own thread
    GLib.idle_add(put)
    if not done.wait(10):
        failed.append("no answer from the window")
    if failed:
        raise Refused("The clipboard would not take the picture ({0}).".format(failed[0]))


#the programs the settings' "send_to" names, each a list: the program and its arguments. one written some other
#way is left out rather than stopping the rest: the file is edited by hand
def programs(send_to):
    if not isinstance(send_to, dict):
        return {}
    return {name: command for name, command in send_to.items()
            if name and isinstance(command, list) and command and command[0]
            and all(isinstance(part, str) for part in command)}


SLOT = re.compile(r"\{(file|url|title|page)\}")


#a command with what it asks for filled in, in one pass, so a title with {file} in it stays a title
def filled(command, values):
    return [SLOT.sub(lambda found: str(values[found.group(1)]), part) for part in command]


def last_line(path):
    with open(path, encoding="utf-8", errors="replace") as handle:
        lines = [line.strip() for line in handle if line.strip()]
    return lines[-1][:200] if lines else ""


#a page given to the program the settings call `name`. what it said is kept beside the file it was given, and
#its last line is told when it fails
def send(name, command, origin, comic, n, title, folder, wait=WAIT):
    if os.name == "nt" and command[0].lower().endswith((".bat", ".cmd")):
        #cmd.exe reads a batch file's whole line again, so a comic's title could be taken for a command
        raise Refused("{0} is a batch file, which cannot be given a page safely. Name the program it runs "
                      "instead.".format(os.path.basename(command[0])))
    file_url, url = real_thing(origin, comic, n)
    values = {"file": "", "url": url, "title": title, "page": n + 1}
    os.makedirs(folder, exist_ok=True)
    if any("{file}" in part for part in command):
        values["file"], _ = fetch(file_url, folder)
        beside = os.path.dirname(values["file"])
    else:
        clear_old(folder)
        beside = tempfile.mkdtemp(dir=folder)
    #apart, since a program writing to a file often holds its ordinary output back until it ends: in one file,
    #what it was doing came after what went wrong
    said, wrong = os.path.join(beside, "output.log"), os.path.join(beside, "errors.log")
    #on its own, so it goes on if the app is closed; on windows with no console window flashing up
    detach = {"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {"start_new_session": True}
    try:
        with open(said, "wb") as out, open(wrong, "wb") as errors:
            running = subprocess.Popen(filled(command, values), stdin=subprocess.DEVNULL, stdout=out,
                                       stderr=errors, **detach)
    except OSError as error:
        raise Refused("{0} could not be started ({1}). Check send_to in the app's settings.json.".format(name, error))
    try:
        code = running.wait(wait)
    except subprocess.TimeoutExpired:
        return "Handed to {0}".format(name)
    if code:
        raise Refused("{0} failed: {1}".format(name, last_line(wrong) or last_line(said) or "exit {0}".format(code)))
    return "Sent to {0}".format(name)
