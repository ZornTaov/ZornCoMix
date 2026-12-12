#packing a comic's pages into .cbz archives. every archive any script writes goes through here, so a page
#no reader can show gets the same stand-in whether the comic keeps one archive or one per chapter, and
#whether the archive is added to after a scrape or written afresh - and every one carries a ComicInfo.xml
#saying what it is, kept as current as its pages.
import contextlib
import os
import re
import zipfile

from comiclib import comicinfo
from comiclib.config import load_config
from comiclib.metadata import METADATA_FILE
from comiclib.pages import PAGE_TYPES, mac_leftover, reading_order
from comiclib.standin import archive_entry, entry_name, held_otherwise, stand_in

#the Compress-Archive name for the tree beside a library's loose pages
PAGES_TREE = "uncompressed"
#the default shelf's name when the settings give none: a library made before it was Webcomics keeps CBZs
SHELF = "CBZs"
NEW_SHELF = "Webcomics"

#a picture on the shelf that is a cover, not a page: one named as the archive beside it is (MyComic.cbz and
#MyComic.jpg), as packing keeps a chapter's banner, or a folder's own, cover.jpg. the reader shows them as
#covers and the adopter passes over them - one rule, so the two cannot disagree about which is which
COVER_ENDINGS = (".jpg", ".jpeg", ".png", ".webp", ".gif")
FOLDER_COVERS = ("cover", "folder", "poster")


def plain(text):
    #the same name however its words are joined or punctuated: a shelf folder named My_Comic is the folder of
    #My Comic, and of My Comic!!, whose marks were left off it - read as another comic's, it was given a second
    #My_Comic inside it, and the reader showed it as a folder with one comic in it. only ascii marks go, since
    #what other scripts write their vowels with is no letter to python, and a name that is nothing but marks is
    #kept as it is
    return re.sub(r'[\s!-/:-@\[-`{-~]+', ' ', text).strip().lower() or text.strip().lower()


def archive_stems(names):
    #the archives among a folder's names, by their names without the ending, for is_cover
    return {name[:-4].lower() for name in names if name.lower().endswith('.cbz')}


def is_cover(name, stems):
    #stems is archive_stems of the folder the picture is in, worked out once for the folder
    stem, ending = os.path.splitext(name)
    return ending.lower() in COVER_ENDINGS and (stem.lower() in FOLDER_COVERS or stem.lower() in stems)


def archive_prefix(zf, folder):
    #archives built by Compress-Archive put every entry under the folder name, while a plain zip of the
    #contents does not. new entries have to match whichever this archive already uses, or a reader shows
    #the comic as two separate groups
    #the ComicInfo is at the top of every archive whatever its pages are under, since that is where a
    #reader looks for it, so it says nothing about where the pages are
    #nor does a metadata file at the top, which an archive from elsewhere put in through the web page has
    prefix = os.path.basename(os.path.abspath(folder)) + '/'
    names = [name for name in zf.namelist()
             if name not in (comicinfo.NAME, METADATA_FILE) and not mac_leftover(name)]
    if names and all(name.startswith(prefix) for name in names):
        return prefix
    #an archive from elsewhere keeps its pages under a folder of its own name, not the comic's: one put in
    #whole, its pages nowhere else, was read as holding none, and its ComicInfo rewritten saying so
    first = names[0].split('/', 1)[0] + '/' if names and '/' in names[0] else ''
    return first if first and all(name.startswith(first) for name in names) else ''


def library_folder(text):
    #a folder inside the library as the settings name one, or None for one reaching outside it
    parts = [part for part in str(text or "").strip().replace('\\', '/').split('/') if part not in ("", ".")]
    if not parts or ".." in parts or ':' in parts[0]:
        return None
    return "/".join(parts)


def shelves():
    #(the default shelf as the settings name it, or None, {folder under Uncompressed, lower-cased: (that
    #folder, its shelf)}), from ComicScraper.json's cbz_folder and shelves, read fresh as every setting is.
    #a program without the updater's config folder - the reader - gets no others, which is why a comic on any
    #other shelf has its archives named in its settings rather than left to this rule
    settings = load_config(quiet=True)
    default = library_folder(settings.get("cbz_folder"))
    extra = {}
    table = settings.get("shelves")
    for key, value in (table.items() if isinstance(table, dict) else ()):
        key, value = library_folder(key), library_folder(value)
        #one folder below Uncompressed, so a comic's own folder cannot be taken for a shelf's
        if key and value and "/" not in key:
            extra[key.lower()] = (key, value)
    return default, extra


def default_shelf(library, named=None):
    #the default shelf's folder in this library: the one the settings name, else the one it has. CBZs before
    #Webcomics, since a library from before Webcomics may have made a shelf of that name beside it; and a new
    #library with neither is given Webcomics. the reader, with no settings, finds the same one
    named = named or shelves()[0]
    if named:
        return named
    for name in (SHELF, NEW_SHELF):
        if os.path.isdir(os.path.join(library, name)):
            return name
    return NEW_SHELF


def layout(folder):
    #(library, pages tree, shelf) for a comic laid out as Uncompressed/<comic> beside a CBZs shelf, or
    #(None, None, None) for one that is not. the pages tree is Uncompressed, or Uncompressed/<folder> for a
    #comic filed under one of the other shelves' folders, and the shelf its archives go in matches it
    parts = os.path.abspath(folder).replace('\\', '/').split('/')
    named, extra = shelves()
    #the last part is the comic itself and the first is the drive or root, so neither can be the tree
    for at in range(len(parts) - 2, 0, -1):
        if parts[at].lower() != PAGES_TREE:
            continue
        default = default_shelf(os.path.dirname(os.sep.join(parts[:at + 1])), named)
        found = os.sep.join(parts[:at] + default.split('/'))
        #the default shelf being there is what says the library is laid out this way; another shelf
        #can be named before anything is on it, and its folder made by the first archive put there
        if not os.path.isdir(found):
            continue
        library = os.sep.join(parts[:at + 1])
        #a folder below Uncompressed with the comic below it, not a comic of the shelf's name
        if at + 1 < len(parts) - 1 and parts[at + 1].lower() in extra:
            _, named = extra[parts[at + 1].lower()]
            return (os.path.dirname(library), os.sep.join(parts[:at + 2]),
                    os.sep.join(parts[:at] + named.split('/')))
        return os.path.dirname(library), library, found
    return None, None, None


def shelf(folder):
    #where this library keeps this comic's archives: (pages tree, shelf), or (None, None)
    _, tree, found = layout(folder)
    return tree, found


def on_other_shelf(folder):
    #a comic filed on a shelf other than the default, whose archives the reader cannot find by this rule
    _, tree, _ = layout(folder)
    return bool(tree) and os.path.basename(tree).lower() != PAGES_TREE


def named_path(folder, given):
    #what a comic's settings name its archive: what was given, and for a comic on another shelf, where this
    #rule puts it when nothing was. the reader has none of the updater's settings, so this rule would send
    #it to the default shelf
    if given or not on_other_shelf(folder):
        return given
    return os.path.relpath(default_path(folder), library_root(folder)).replace(os.sep, "/")


def library_root(folder, root=None):
    #the folder a comic's settings name its archives from, when no one has said: the one holding its
    #Uncompressed tree, since output and cbz_path are kept relative to the library. the folder above the
    #comic was guessed before, which for Uncompressed/<comic> is Uncompressed itself - its archive looked for
    #at Uncompressed/CBZs/..., not found, and taken for one that was never there. nor is it the folder above
    #the pages tree, which for a comic on another shelf is Uncompressed
    if root:
        return root
    library, _, _ = layout(folder)
    if library:
        return library
    return os.path.dirname(os.path.abspath(folder))


def resolved(path, folder, root=None):
    #a path out of a comic's settings, as a place on disk
    if not path or os.path.isabs(path):
        return path
    return os.path.join(library_root(folder, root), path.replace('/', os.sep))


def default_path(folder):
    #where a comic's archive goes when nothing says. a library that keeps its pages under an Uncompressed
    #folder and its archives in a matching CBZs tree gets them filed there, so the plain command puts a new
    #comic where the reader is already looking rather than among the loose pages.
    folder = os.path.abspath(folder)
    beside = folder + '.cbz'
    if os.path.exists(beside):
        #an archive already sitting next to its folder keeps its place. filing it somewhere new would
        #start a second archive and leave the reader pointed at one that quietly stops growing.
        return beside
    tree, found = shelf(folder)
    if found:
        below = os.path.relpath(folder, tree)
        return os.path.join(found, below) + '.cbz'
    return beside


def expected(folder, names, sizes=None, drawn=None):
    #what an archive of these files should hold, as entry name to size: the file itself, or its stand-in,
    #which is drawn the same way every time, so its size is what says it is already there. sizes, when given,
    #is every file's size from one listing of the folder, so a comic of thousands is not asked file by file.
    #drawn, a standin.Sizes, knows the stand-ins' sizes without drawing them
    wanted = {}
    for name in names:
        lines = held_otherwise(folder, name)
        if lines:
            wanted[entry_name(folder, name)] = drawn.of(lines) if drawn is not None else len(stand_in(lines))
        else:
            wanted[name] = sizes[name] if sizes and name in sizes else os.path.getsize(os.path.join(folder, name))
    return wanted


def opened(cbz):
    #an archive by its path, or one already open, which is used as it is and left open: a pack asks several
    #things of each chapter's archive, and every opening reads its whole directory again - eighty-odd times
    #a run on a comic cut every so many pages, for archives that turn out to be as they should be
    return contextlib.nullcontext(cbz) if isinstance(cbz, zipfile.ZipFile) else zipfile.ZipFile(cbz)


def held(cbz):
    #what an archive holds of the comic's folder, as entry name to size: leaving out folders, and the
    #ComicInfo, which is written for the archive and is no file of the comic's
    with opened(cbz) as zf:
        return {info.filename: info.file_size for info in zf.infolist()
                if not info.filename.endswith('/') and info.filename != comicinfo.NAME}


def page_order(entries, prefix):
    #the entries a reader turns through as pages, in the order it reads them: pictures directly under the
    #prefix, ordered the way the comic's folder is. a ComicInfo numbers its pages in this order
    names = {entry[len(prefix):]: entry for entry in entries
             if entry.startswith(prefix) and '/' not in entry[len(prefix):] and PAGE_TYPES.search(entry)
             and not mac_leftover(entry)}
    return [names[name] for name in reading_order(None, list(names))]


def standins(folder, names, prefix=''):
    #the entries that are a stand-in for a page no reader can show, so ComicInfo can say they are not story
    return {prefix + entry_name(folder, name) for name in names if held_otherwise(folder, name)}


def head_of(zf, info):
    #the first bytes of an entry, for measuring it, without reading the whole page
    def read(n):
        with zf.open(info) as f:
            return f.read(n)
    return read


def described(zf, prefix):
    #each page as the archive's ComicInfo already says it is, by entry, so a page is measured once and not
    #every time the archive is added to. only believed where the ComicInfo describes as many pages as there
    #are, and each is still the size it said: a ComicInfo some other tool wrote, or one older than a page
    #replaced by hand, is not taken on trust
    try:
        said = comicinfo.pages_said(zf.read(comicinfo.NAME))
    except KeyError:
        return {}
    entries = page_order([info.filename for info in zf.infolist() if not info.is_dir()], prefix)
    if len(said) != len(entries):
        return {}
    return {entry: each for entry, each in zip(entries, said) if each["size"] == zf.getinfo(entry).file_size}


def info_for(about, facts, prefix):
    #the ComicInfo for an archive whose pages are `facts`, entry to page(), however many other files it holds
    return comicinfo.build(about, [facts[entry] for entry in page_order(list(facts), prefix)])


def write(cbz, folder, names, prefix='', about=None):
    #an archive written afresh from these files, in this order, each as itself or as its stand-in, then the
    #ComicInfo saying what it is - `about`, or the whole comic when it says nothing - and the metadata last,
    #so a scrape adding to it later can take both back and write them again after its pages. written aside
    #and moved into place, so a run stopped halfway leaves the old archive, or none, rather than half of a
    #new one.
    parent = os.path.dirname(cbz)
    if parent:
        os.makedirs(parent, exist_ok=True)
    spare = cbz + ".packing"
    facts = {}
    try:
        #images are already compressed, so storing them saves the cpu for no meaningful size difference
        with zipfile.ZipFile(spare, 'w', zipfile.ZIP_STORED) as zf:
            for name in [name for name in names if name != METADATA_FILE]:
                entry, made = archive_entry(folder, name)
                path = os.path.join(folder, name)
                if made is not None:
                    zf.writestr(prefix + entry, made)
                    facts[prefix + entry] = comicinfo.page(len(made), comicinfo.dimensions(made), True)
                elif PAGE_TYPES.search(name):
                    #a page is read once, both to measure and to store, rather than opened twice on a share
                    with open(path, 'rb') as f:
                        body = f.read()
                    zf.writestr(zipfile.ZipInfo.from_file(path, prefix + entry), body)
                    facts[prefix + entry] = comicinfo.page(len(body), comicinfo.measure(lambda n: body[:n]), False)
                else:
                    zf.write(path, prefix + entry)
            zf.writestr(comicinfo.NAME, info_for(about or comicinfo.about_comic(folder), facts, prefix))
            if METADATA_FILE in names:
                zf.write(os.path.join(folder, METADATA_FILE), prefix + METADATA_FILE)
        os.replace(spare, cbz)
    except (OSError, zipfile.BadZipFile):
        if os.path.exists(spare):
            try:
                os.remove(spare)
            except OSError:
                pass
        raise
    return len(names)


def append(cbz, folder, pages, superseded=(), about=None, changed=()):
    #adds to an archive the pages it does not hold yet. a zip keeps its entries in the order they were
    #written and rewrites only the directory at the end, so appending leaves every existing byte where it
    #is and a sync has to carry no more than the new pages. the ComicInfo and the metadata are written
    #again, last, and anything named in `superseded` - a page whose filename was replaced - leaves the
    #directory; a page named in `changed` is written again on the end in place of the copy it held. an
    #archive with nothing to add, whose ComicInfo already says what it should, is left untouched rather
    #than having its directory rewritten, which would make a sync re-checksum the whole file for no reason
    change = planned(cbz, folder, pages, superseded, about or comicinfo.about_comic(folder), changed=changed)
    if change["renewed"]:
        print("Wrote {0} changed page(s) into the archive again: {1}".format(
            len(change["renewed"]), ", ".join(change["renewed"][:3])))
    if change["added"] or change["stale"] or change["retold"]:
        apply(cbz, folder, change, metadata=True)
    return len(change["added"])


def update(folder, archive=None, superseded=(), changed=()):
    #a comic's one archive brought up to its folder after a run: written afresh if there is none, and
    #otherwise given only the pages it does not hold yet, on the end. (archive, pages added), or (None, 0)
    #for a folder with nothing in it. whatever did the scraping, the archive is kept the same way
    archive = os.path.abspath(archive) if archive else default_path(folder)
    on_disk = sorted(f for f in os.listdir(folder) if os.path.isfile(os.path.join(folder, f)))
    pages = [f for f in on_disk if f != METADATA_FILE]
    if not pages:
        return None, 0
    #a page no reader can show - a recording, a note saying where the video is - goes in as a drawn page
    #saying so, named for the file with a png on the end so it falls where the page belongs. the file
    #itself stays in the folder, which is the copy that keeps everything.
    drawn = [name for name in pages if held_otherwise(folder, name)]
    if drawn:
        print("{0} page(s) no reader can show, which the archive gets a stand-in for: {1}{2}".format(
            len(drawn), drawn[:3], "..." if len(drawn) > 3 else ""))
    if not os.path.exists(archive):
        #the metadata goes in last, as it does when one is added to, so its bytes can be reclaimed later
        write(archive, folder, pages + [name for name in on_disk if name == METADATA_FILE])
        return archive, len(pages)
    return archive, append(archive, folder, pages, superseded, changed=changed)


def retag(cbz, folder, names, about, dry_run=False):
    #brings a chapter archive's ComicInfo up to what it should say - a label put right, the comic marked
    #ended - without writing its pages again: the new ComicInfo goes on the end, as an append's does.
    #True when it said something else
    change = planned(cbz, folder, names, (), about, adding=False)
    if not change["retold"]:
        return False
    if not dry_run:
        apply(cbz, folder, change, metadata=False)
    return True


def planned(cbz, folder, pages, superseded, about, adding=True, changed=()):
    #what adding to an archive would change: the files it does not hold yet, the superseded entries to
    #forget, the ComicInfo it should end up with, and whether that says anything the one it has does not
    with opened(cbz) as zf:
        prefix = archive_prefix(zf, folder)
        existing = set(zf.namelist())
        #a page held otherwise counts as present when its stand-in is there, not when the file is. not
        #adding, the archive is described as it is, whatever the folder holds that it does not
        added = [name for name in pages if prefix + entry_name(folder, name) not in existing] if adding else []
        #a page whose filename was replaced has to leave the archive under its old name too, or the comic
        #shows that page twice for good
        stale = [prefix + name for name in superseded if prefix + name in existing]
        #a page saved again under its own name with other bytes: its old entry leaves the directory, as a
        #superseded one does, and the page is written again under the same name
        renewed = [name for name in changed if prefix + entry_name(folder, name) in existing] if adding else []
        stale += [prefix + entry_name(folder, name) for name in renewed]
        known = described(zf, prefix)
        drawn = standins(folder, pages, prefix)
        facts = {}
        for entry in page_order([name for name in existing if name not in stale], prefix):
            if entry in known:
                facts[entry] = dict(known[entry], standin=known[entry]["standin"] or entry in drawn)
            else:
                #measured from the archive itself, so a comic whose loose pages are gone is described too
                info = zf.getinfo(entry)
                facts[entry] = comicinfo.page(info.file_size, comicinfo.measure(head_of(zf, info)), entry in drawn)
        try:
            had = zf.read(comicinfo.NAME)
        except KeyError:
            had = None
    for name in added + renewed:
        entry, made = archive_entry(folder, name)
        if made is not None:
            facts[prefix + entry] = comicinfo.page(len(made), comicinfo.dimensions(made), True)
        elif PAGE_TYPES.search(name):
            path = os.path.join(folder, name)

            def read(n, path=path):
                with open(path, 'rb') as f:
                    return f.read(n)
            facts[prefix + entry] = comicinfo.page(os.path.getsize(path), comicinfo.measure(read), False)
    info = info_for(about, facts, prefix)
    return {"prefix": prefix, "added": added, "renewed": renewed, "stale": stale, "info": info,
            "retold": info != had}


def apply(cbz, folder, change, metadata):
    prefix = change["prefix"]
    with zipfile.ZipFile(cbz, 'a', zipfile.ZIP_STORED) as zf:
        meta_name = prefix + METADATA_FILE
        #a metadata file already at the top, beside pages under a folder, is written again where it is,
        #rather than a second copy put under the folder
        if prefix and meta_name not in zf.NameToInfo and METADATA_FILE in zf.NameToInfo:
            meta_name = METADATA_FILE
        internals = all(hasattr(zf, attr) for attr in ('filelist', 'NameToInfo', 'start_dir'))
        rewritten = {prefix + entry_name(folder, name) for name in change.get("renewed", [])}
        if internals:
            for name in change["stale"]:
                gone = zf.NameToInfo.get(name)
                if gone is None:
                    continue
                #the bytes stay where they are and simply stop being referenced, which no reader looks
                #at; only the directory has to forget the name
                zf.filelist.remove(gone)
                del zf.NameToInfo[name]
                if name not in rewritten:
                    print("Removed the superseded {0} from the archive.".format(name))
            #the ComicInfo and the metadata are written again after everything else, so the old copies
            #leave the directory or the archive would hold each twice. they are always written last, so
            #their bytes can usually be reclaimed: whatever of them comes after every entry staying is
            #written over. in an archive built elsewhere they may sit anywhere, and those few bytes are
            #simply left unreferenced, which no reader ever looks at.
            renewed = [comicinfo.NAME] + ([meta_name] if metadata else [])
            going = [zf.NameToInfo[name] for name in renewed if name in zf.NameToInfo]
            for info in going:
                zf.filelist.remove(info)
                del zf.NameToInfo[info.filename]
            staying = max((info.header_offset for info in zf.filelist), default=-1)
            after = [info.header_offset for info in going if info.header_offset > staying]
            if after:
                zf.start_dir = min(after)
        for name in change["added"] + change.get("renewed", []):
            entry, made = archive_entry(folder, name)
            if made is None:
                zf.write(os.path.join(folder, name), prefix + entry)
            else:
                zf.writestr(prefix + entry, made)
        #where nothing could be taken out of the directory, a second ComicInfo would only be a duplicate
        if internals or comicinfo.NAME not in zf.NameToInfo:
            zf.writestr(comicinfo.NAME, change["info"])
        if metadata and os.path.isfile(os.path.join(folder, METADATA_FILE)):
            zf.write(os.path.join(folder, METADATA_FILE), meta_name)
