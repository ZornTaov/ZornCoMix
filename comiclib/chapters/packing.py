#one archive per chapter, written from the folder, and the single archive written afresh. every page goes
#in exactly one chapter, and each archive is checked against the folder before anything is given up.
import os
import posixpath
import re
import shutil
import zipfile

from comiclib import cbz, comicinfo
from comiclib.cbz import COVER_ENDINGS, shelf
from comiclib.chapters.align import place_recovered, recovered_files
from comiclib.chapters.index import joined_pages
from comiclib.chapters.numbering import name_part, numbered
from comiclib.library import find_comics
from comiclib.metadata import METADATA_FILE as metadata_file, now_stamp as time_stamp, read as read_metadata
from comiclib.metadata import record_moves
from comiclib.metadata import write as write_metadata
from comiclib.pages import SET_ASIDE, listing as folder_pages, mac_leftover, sizes as file_sizes
from comiclib.standin import Sizes, entry_name, held_otherwise


def tidy_name(text):
    #a label becomes part of a filename, so anything a filesystem or a reader would choke on goes
    text = re.sub(r'[<>:"/\\|?*\x00-\x1f]', ' ', text or "")
    text = re.sub(r'\s+', ' ', text).strip(' .')
    return text[:70].strip() or "Chapter"


def plain(text):
    #the same name however its words are joined or punctuated: a shelf folder named My_Comic is the folder of
    #My Comic, and of My Comic!!, whose marks were left off it - read as another comic's, it was given a second
    #My_Comic inside it. only ascii marks go, since what other scripts write their vowels with is no letter to
    #python, and a name that is nothing but marks is kept as it is
    return re.sub(r'[\s!-/:-@\[-`{-~]+', ' ', text).strip().lower() or text.strip().lower()


def chapter_folder(folder, metadata, root=None, given=None):
    #the comic's own folder inside the archive shelf: a reader that dislikes loose .cbz files in a shelf
    #is happy with one folder per comic. a comic whose single archive already sits in a folder of its own
    #name is given that folder, rather than another one nested inside it.
    if given:
        return given
    #where its chapters were packed before, or moved to since: the archives are there, and packing again
    #anywhere else would write every chapter a second time beside the first
    recorded = (metadata.get("chapters") or {}).get("folder")
    if recorded:
        full = cbz.resolved(recorded, folder, root)
        if os.path.isdir(full):
            return full
    single = (metadata.get("settings") or {}).get("cbz_path")
    if single:
        full = cbz.resolved(single, folder, root)
    else:
        #a comic adopted or uploaded with no archive named is filed by the same rule a scrape files its single
        #archive by: under Uncompressed, so on the CBZs shelf beside it. going straight to a folder beside the
        #pages put a comic's chapters among the loose pages, where no reader looks for them
        tree, found = shelf(folder)
        if not found:
            return os.path.abspath(folder) + "_chapters"
        full = os.path.join(found, os.path.relpath(os.path.abspath(folder), tree)) + ".cbz"
    name =os.path.basename(os.path.abspath(folder))
    if plain(os.path.basename(os.path.dirname(full))) == plain(name):
        return os.path.dirname(full)
    return full[:-4] if full.lower().endswith(".cbz") else full


def chapter_lead(folder, chapter):
    #the part of a chapter's archive name before its label: the comic and the chapter's number
    return "{0} - c{1} - ".format(os.path.basename(os.path.abspath(folder)),
                                  name_part(chapter.get("called") or chapter["number"]))


def chapter_file(folder, chapter):
    #named by the chapter's own number where its label says one (numbering.numbered), and by its place in
    #the comic otherwise
    return chapter_lead(folder, chapter) + tidy_name(chapter["label"]) + ".cbz"


def relabelled(folder, chapter, on_shelf, current):
    #this chapter's archives under a label it had before: the comic and the number the same, and a label
    #after them that no chapter has now. a label put right on the web page names a new archive, and the
    #one under the old label was left beside it holding the same pages
    lead = chapter_lead(folder, chapter)
    return [name for name in on_shelf
            if name.startswith(lead) and name.lower().endswith(".cbz") and name not in current]


def place_file(folder, chapter):
    #the name a chapter's archive had before archives were named by the chapter's own number
    return "{0} - c{1:03d} - {2}.cbz".format(os.path.basename(os.path.abspath(folder)),
                                             chapter["number"], tidy_name(chapter["label"]))


def renames_to_numbers(folder, shelf, chapters):
    #the chapter archives under a name their chapter no longer has - still named by their place from before
    #chapters were named by their number, or by a label since put right - and the cover beside each, as
    #(from, to, what). only those two shapes of name are looked for: a file on the shelf that is neither is
    #nobody's to rename. a name already taken is said and left
    planned, taken, left = [], [], []
    #the shelf as it names its files, from one listing: asking for each ending in each case finds one file
    #twice on a share that ignores case, and the second rename of it fails. and asked by name, such a share
    #says "Chapter 2" is there when only "chapter 2" is
    try:
        on_shelf = os.listdir(shelf)
    except OSError:
        return planned
    #every name a chapter has now, or had by its place: a file under one of them is that chapter's already
    current = {chapter_file(folder, chapter) for chapter in chapters} | \
              {place_file(folder, chapter) for chapter in chapters}
    for chapter in chapters:
        new = os.path.join(shelf, chapter_file(folder, chapter))
        old = os.path.join(shelf, place_file(folder, chapter))
        if new == old or not os.path.exists(old):
            before = relabelled(folder, chapter, on_shelf, current)
            if os.path.basename(new) in on_shelf:
                left.extend(before)
                continue
            #two archives left at one number are nobody's to choose between
            if len(before) != 1:
                left.extend(before)
                continue
            old = os.path.join(shelf, before[0])
        #the same name in another case is the file itself, on a share that ignores case
        if os.path.exists(new) and os.path.basename(old).lower() != os.path.basename(new).lower():
            taken.append((old, new))
            continue
        planned.append((old, new, "chapter archive"))
        old_stem, new_stem = os.path.splitext(os.path.basename(old))[0], os.path.splitext(new)[0]
        for name in on_shelf:
            stem, ending = os.path.splitext(name)
            if stem == old_stem and ending.lower() in COVER_ENDINGS and (
                    stem.lower() == os.path.basename(new_stem).lower() or not os.path.exists(new_stem + ending)):
                planned.append((os.path.join(shelf, name), new_stem + ending, "cover"))
    for old, new in taken:
        print("WARNING: {0} is no longer its chapter's name, and {1} is already there, so neither was touched. "
              "Move one of them aside and pack again.".format(os.path.basename(old), os.path.basename(new)))
    if left:
        print("WARNING: {0} archive(s) on the shelf are under a label no chapter has now, and were left alone "
              "beside the chapter's own: {1}. Delete them once the chapter's own archive is checked.".format(
                  len(left), ", ".join(sorted(left)[:6]) + (" ..." if len(left) > 6 else "")))
    return planned


def named_by_numbers(folder, shelf, chapters, args):
    #the chapter archives still named by their place renamed to their number, or in a dry run said. where
    #each chapter's archive is to be found now, by the name it should have - in a dry run nothing was
    #renamed, so it is still under the old one - or None when a rename failed and every one was put back
    renames = renames_to_numbers(folder, shelf, chapters)
    if renames:
        print("  {0} {1} chapter archive(s) to the names their chapters have now".format(
            "would rename" if args.dry_run else "renaming", sum(what == "chapter archive" for _, _, what in renames)))
        if args.dry_run:
            for source, target, what in renames:
                if what == "chapter archive":
                    print("    {0} -> {1}".format(os.path.basename(source), os.path.basename(target)))
        elif not rename_to_numbers(folder, shelf, renames, args.root):
            return None
    return {target: source for source, target, _ in renames} if args.dry_run else {}


def library_of(folder, metadata):
    #the library a comic sits in, from the place its settings name it by within that library
    named = ((metadata.get("settings") or {}).get("output") or "").strip("/")
    full = os.path.abspath(folder).replace(os.sep, "/")
    if named and full.lower().endswith("/" + named.lower()):
        return full[:-len(named) - 1].replace("/", os.sep)
    return None


def rename_to_numbers(folder, shelf, planned, root):
    #renames, never copies or rewrites: an archive of a thousand pages is a moment either way, and a sync
    #carries a rename as one. each goes into the comic's moves, which the reader follows to carry a
    #chapter's place, settings and cover from its old name to its new one. one that fails puts back every
    #one made before it
    done = []
    try:
        for source, target, _ in planned:
            os.rename(source, target)
            done.append((source, target))
    except OSError as error:
        for source, target in reversed(done):
            try:
                os.rename(target, source)
            except OSError:
                print("ERROR: {0} could not be put back from {1}; rename it back by hand.".format(source, target))
        print("ERROR: renaming the chapter archives failed ({0}), so they were put back as they were. If a "
              "reader has one open, close it and pack again.".format(error))
        return False
    metadata = read_metadata(folder)
    base = root or library_of(folder, metadata)
    if base is None:
        print("WARNING: the chapter archives were renamed, but where this comic's library starts is not known, "
              "so a reader keeps its place under the old names. Pack with --root <the library> next time.")
        return True

    def relative(path):
        return os.path.relpath(path, base).replace(os.sep, '/')
    here = relative(folder)
    #the comic's own folder, where it is: the reader finds a comic's moves by the folder named in the last
    #of them, and a rename on the shelf moves no pages
    record_moves(metadata, [{"what": "pages", "from": here, "to": here}] +
                 [{"what": what, "from": relative(source), "to": relative(target)} for source, target, what in planned])
    write_metadata(folder, metadata)
    for source, target, what in planned:
        if what == "chapter archive":
            print("  renamed {0} to {1}".format(os.path.basename(source), os.path.basename(target)))
    return True


def chapter_contents(folder, chapters, pages):
    #which files belong to which chapter, in reading order. a page the comic has and this folder does not
    #simply is not there; the pages either side of it still sit in the right chapter.
    by_page = {page["n"]: page for page in pages}
    parcels, otherwise = [], []
    for chapter in chapters:
        names = []
        for n in range(chapter["start_page"], chapter["end_page"] + 1):
            name = (by_page.get(n) or {}).get("file")
            if not name:
                continue
            #a page held as a video, as flash, or as a note saying where it lives now stays in the
            #parcel: the packing puts a stand-in in the archive where it belongs, saying where to go
            if held_otherwise(folder, name):
                otherwise.append(name)
            names.append(name)
        parcels.append((chapter, names))
    if otherwise:
        print("  {0} page(s) no reader can show, which the archives get a stand-in for: {1}{2}".format(
            len(otherwise), otherwise[:3], "..." if len(otherwise) > 3 else ""))
    #a page the site no longer serves cannot be in `pages`, because the walk never saw it. it still has
    #to end up in a chapter, or packing would refuse to write around it. that includes one held as a
    #video or a note: put back by hand, it is as much a page as any picture, and leaving it out of this
    #listing left it in no chapter at all while the check for strays could still see it.
    held = folder_pages(folder, others=True)
    recovered = recovered_files(folder)
    if parcels and recovered:
        placed = place_recovered(held, parcels, recovered, pages)
        if placed:
            print("  {0} page(s) the site no longer serves, put back by hand, kept where they read: "
                  "{1}{2}".format(len(placed), placed[:3], "..." if len(placed) > 3 else ""))
    #pages saved since the chapters were worked out belong to the chapter still being published, which is
    #the last one. they are added in the order they were saved, which is the order they came out.
    if parcels:
        known = {name for _, names in parcels for name in names}
        last_known = max((at for at, name in enumerate(held) if name in known), default=-1)
        fresh = [name for name in held[last_known + 1:] if name not in known]
        if fresh:
            parcels[-1][1].extend(fresh)
            print("  {0} page(s) saved since the chapters were worked out join chapter {1}".format(
                len(fresh), parcels[-1][0]["number"]))
    return parcels


def verdict(held, wanted):
    #what a chapter's archive needs, from what it holds and what it should, both as entry name to size.
    #an archive only needs writing again if what it holds is not what it should hold - and not even then
    #when all that is wrong is pages it does not hold yet: everything it holds is one of its pages at the
    #size it should be. those go on the end, as a single archive's new pages do, rather than the chapter
    #being written again whole - which a sync would carry whole - for one new page. a page changed, or one
    #moved to another chapter, still has the chapter written afresh. every archive is asked, not only the
    #last: a page put in by hand, or a lost one fetched again, shifts every page after it, and the chapters
    #after it with them
    if held == wanted:
        return "keep"
    if len(held) < len(wanted) and all(wanted.get(entry) == size for entry, size in held.items()):
        return "add"
    return "write"


def pack(folder, args):
    metadata = read_metadata(folder)
    if (metadata.get("settings") or {}).get("cbz") is False and not args.force:
        print("{0} is set to keep no archives (cbz is off in its settings), so nothing was written. Turn "
              "that on, or pass --force to write them anyway.".format(folder))
        return 0
    chapters = numbered(metadata.get("chapters"))
    if not chapters:
        print("ERROR: no chapters worked out for {0} yet. Run: chapters.py chapters {0} --archive ...".format(folder))
        return 2
    #a comic cut by size may never have been walked, its filenames saying which page is which instead, and
    #a plugin's comic never is: every page it takes in is numbered as it is taken
    pages = joined_pages(folder, args, numbered=(metadata.get("chapters") or {}).get("source") in ("every", "plugin"))
    if pages is None:
        return 2
    shelf = chapter_folder(folder, metadata, args.root, args.cbz_folder)
    parcels = chapter_contents(folder, chapters, pages)
    held = {name for _, names in parcels for name in names}
    print("  listing what is in the comic's folder ...", flush=True)
    on_disk = set(folder_pages(folder, others=True))
    astray = sorted(on_disk - held)
    if astray:
        print("ERROR: {0} file(s) belong to no chapter, so nothing was written: {1}{2}".format(
            len(astray), astray[:5], "..." if len(astray) > 5 else ""))
        return 1

    print("{0}: {1} chapter(s) into {2}".format(folder, len(parcels), shelf))
    #archives named by their place before chapters were named by their own number take their new names
    #first, so what they hold is compared and kept rather than every one written again
    still_at = named_by_numbers(folder, shelf, chapters, args)
    if still_at is None:
        return 1
    print("  looking at what the archives already hold ...", flush=True)
    sizes = file_sizes(folder)
    drawn = Sizes((metadata.get("chapters") or {}).get("standins"))
    todo, short, retold = [], [], {}
    #what each archive left as it is was found to hold, so the check after need not read it again
    kept_held = {}
    for at, (chapter, names) in enumerate(parcels, 1):
        path = os.path.join(shelf, chapter_file(folder, chapter))
        path = still_at.get(path, path)
        #opened once for everything asked of it
        try:
            with zipfile.ZipFile(path) as zf:
                held = cbz.held(zf)
                how = verdict(held, cbz.expected(folder, names, sizes, drawn))
                if how == "keep":
                    kept_held[path] = held
                    #the pages are right but the ComicInfo may not be - a label put right, the comic marked
                    #ended, or an archive packed before ComicInfo described its pages. that goes on the end of
                    #the archive rather than the chapter being written again, which a sync would carry whole
                    change = cbz.planned(zf, folder, names, (), comicinfo.about_chapter(
                        folder, metadata, chapter, len(parcels)), adding=False)
                    if change["retold"]:
                        retold[chapter["number"]] = (path, change)
        except (OSError, zipfile.BadZipFile):
            how = "write"
        if how == "add":
            short.append((chapter, names))
        elif how == "write":
            todo.append((chapter, names))
        if at % 10 == 0 and at < len(parcels):
            print("    looked at {0} of {1}".format(at, len(parcels)), flush=True)
    print("  {0} to write, {1}{2} already as they should be{3}".format(
        len(todo), "{0} to add pages to, ".format(len(short)) if short else "", len(parcels) - len(todo) - len(short),
        ", {0} of them with a ComicInfo to bring up to date".format(len(retold)) if retold else ""))
    #only what is to change: a comic cut every hundred pages gains a page to its last archive most days, and a
    #row for each of the eighty kept beside it read as eighty archives being worked on
    changing = [(chapter, names) for chapter, names in parcels if (chapter, names) in todo
                or (chapter, names) in short or chapter["number"] in retold]
    for chapter, names in changing[:100]:
        mark = "write" if (chapter, names) in todo else "add  " if (chapter, names) in short else "info "
        print("  {0} c{1:<7} {2:<44} {3:>4} page(s)  {4}".format(
            mark, name_part(chapter.get("called") or chapter["number"]), tidy_name(chapter["label"])[:44],
            len(names), chapter_file(folder, chapter)[:60]))
    if args.dry_run:
        print("Nothing was written. Run it again without --dry-run.")
        return 0

    written = 0
    for chapter, names in todo:
        path = os.path.join(shelf, chapter_file(folder, chapter))
        print("  writing {0} ({1} page(s)) ...".format(os.path.basename(path), len(names)), flush=True)
        #a page no reader can show goes in as a page saying where the real one is, named so it falls where
        #the page belongs - the same stand-in the single archive of a comic not in chapters gets
        cbz.write(path, folder, names, about=comicinfo.about_chapter(folder, metadata, chapter, len(parcels)))
        written += 1
        print("  wrote {0} ({1} page(s))".format(os.path.basename(path), len(names)), flush=True)
    print("Wrote {0} chapter archive(s).".format(written))
    for chapter, names in short:
        path = os.path.join(shelf, chapter_file(folder, chapter))
        change = cbz.planned(path, folder, names, (), comicinfo.about_chapter(folder, metadata, chapter, len(parcels)))
        cbz.apply(path, folder, change, metadata=False)
        print("  added {0} page(s) to {1}".format(len(change["added"]), os.path.basename(path)), flush=True)
    for path, change in retold.values():
        cbz.apply(path, folder, change, metadata=False)
    if retold:
        print("Brought the ComicInfo of {0} chapter archive(s) up to date.".format(len(retold)))

    kept = verify_chapters(folder, shelf, parcels, drawn, sizes=sizes, held=kept_held, on_disk=on_disk)
    if kept is not True:
        return 1
    metadata = read_metadata(folder)
    block = metadata.setdefault("chapters", {})
    #kept relative to the library, as every path in the settings is, so the library can move - but whole for a
    #shelf on another drive, which no relative path reaches
    try:
        block["folder"] = os.path.relpath(shelf, cbz.library_root(folder, args.root)).replace(os.sep, '/')
    except ValueError:
        block["folder"] = shelf
    block["packed"] = time_stamp()
    if drawn.used:
        block["standins"] = drawn.used
    else:
        block.pop("standins", None)
    #nothing is turned off here: a comic that has chapters is one mirror_base leaves alone, and whether it
    #has archives at all is the one cbz setting, the same switch as for a comic with no chapters
    write_metadata(folder, metadata)
    #each chapter's banner from the chapter list, beside its archive as its cover, where it has none yet.
    #one that cannot be fetched is said and left for the next pack: the archives are written either way
    from comiclib.chapters.banners import save_banners
    save_banners(folder, [chapter for chapter, _ in parcels], shelf, referer=block.get("source_url"))

    if args.replace:
        return drop_single(folder, metadata, args, shelf)
    return 0


def verify_chapters(folder, shelf, parcels, drawn=None, sizes=None, held=None, on_disk=None):
    #every page has to be in exactly one chapter archive, at the size it is on disk, before the single
    #archive that holds them all can be given up. a pack hands over what it already knows - every file's size
    #from its one listing of the folder, the listing itself, and what each archive it left alone holds - so
    #only the archives it wrote to are read again, and no page is asked its size a second time
    seen, trouble = {}, []
    for chapter, names in parcels:
        path = os.path.join(shelf, chapter_file(folder, chapter))
        try:
            has = (held or {}).get(path)
            if has is None:
                has = cbz.held(path)
        except (OSError, zipfile.BadZipFile) as error:
            trouble.append("c{0:03d}: {1}".format(chapter["number"], error))
            continue
        for name in names:
            #a page held as something no reader can show is in the archive as its stand-in, so that is
            #what has to be there and at the size the drawing comes to
            (entry, size), = cbz.expected(folder, [name], sizes, drawn).items()
            if has.get(entry) != size:
                trouble.append("c{0:03d}: {1} is {2} in the archive, {3} on disk".format(
                    chapter["number"], entry, has.get(entry), size))
            if name in seen:
                trouble.append("{0} is in both c{1:03d} and c{2:03d}".format(name, seen[name], chapter["number"]))
            seen[name] = chapter["number"]
    missing = sorted(set(folder_pages(folder, others=True) if on_disk is None else on_disk) - set(seen))
    for name in missing[:5]:
        trouble.append("{0} is in no chapter archive".format(name))
    if trouble:
        print("Checked the chapter archives and found {0} problem(s):".format(len(trouble)))
        for line in trouble[:10]:
            print("  {0}".format(line))
        return False
    print("Checked: all {0} page(s) are in exactly one chapter archive, at the size they are on disk.".format(
        len(seen)))
    return True


def keep_extras(full, folder, keep_in):
    #a single archive another scraper made can hold more than the pages: a copy of the script that made it,
    #a readme. the chapter archives are checked against the folder, so anything the folder never had would
    #go with the single archive. it is written out beside the chapter archives first, where a reader skips
    #it and it stays with its comic. False, with the archive left alone, when that cannot be done cleanly
    #what the reader took out of the comic and set aside - an older version of a page, a commentary picture -
    #is kept already, in the folder's ".set aside", and is no more an extra than a page is
    aside = os.path.join(folder, SET_ASIDE)
    places = [folder] + ([aside] if os.path.isdir(aside) else [])
    on_disk = {name for place in places for name in os.listdir(place)}
    #a page no reader can show - a video, a note of where a page lives - is held in an archive as the picture
    #standing in for it, under a name the folder does not have, and is as much the page as the file is
    on_disk |= {entry_name(folder, name) for name in os.listdir(folder) if held_otherwise(folder, name)}
    #a page renamed since the archive was made - given back the site's own name - is in the folder under
    #another name, so a picture whose name is not here is only an extra if no page here has its bytes. the
    #size says which pages could be, and the bytes are compared only for those
    by_size = {}
    for place in places:
        for name in os.listdir(place):
            try:
                by_size.setdefault(os.path.getsize(os.path.join(place, name)), []).append(os.path.join(place, name))
            except OSError:
                continue

    def renamed_page(zf, info):
        #any kind of page: a page held as flash or video is renamed with the rest, and taking it for an
        #extra would write a copy of it out beside the chapter archives
        candidates = by_size.get(info.file_size) or []
        if not candidates:
            return False
        held = zf.read(info)
        for path in candidates:
            if os.path.isfile(path):
                with open(path, "rb") as f:
                    if f.read() == held:
                        return True
        return False

    try:
        with zipfile.ZipFile(full) as zf:
            #the ComicInfo was written for the single archive, and each chapter archive has its own. what a
            #mac zipped beside the pages is its own finder data, and written out it would be a '._0001.jpg'
            #on the shelf for any reader to take for a page
            extras = [info for info in zf.infolist()
                      if not info.is_dir() and info.filename != comicinfo.NAME and not mac_leftover(info.filename)
                      and posixpath.basename(info.filename) not in on_disk
                      and not renamed_page(zf, info)]
            names = [posixpath.basename(info.filename) for info in extras]
            clash = sorted({name for name in names
                            if names.count(name) > 1 or os.path.exists(os.path.join(keep_in, name))})
            if clash:
                print("{0} holds {1} that the folder does not, and {2} would not be the only file of that "
                      "name in {3}, so the archive was kept. Take what you want out of it by hand.".format(
                          full, ", ".join(names[:5]), ", ".join(clash[:3]), keep_in))
                return False
            for info, name in zip(extras, names):
                target = os.path.join(keep_in, name)
                with zf.open(info) as source, open(target + ".writing", "wb") as out:
                    shutil.copyfileobj(source, out)
                os.replace(target + ".writing", target)
                print("Kept {0} from it, which no page is: now {1}".format(info.filename, target))
    except (OSError, zipfile.BadZipFile) as error:
        print("Could not look inside {0} ({1}), so it was kept.".format(full, error))
        return False
    return True


def drop_single(folder, metadata, args, shelf=None):
    full = cbz.resolved((metadata.get("settings") or {}).get("cbz_path"), folder, args.root)
    if not full or not os.path.exists(full):
        return 0
    if not keep_extras(full, folder, shelf or os.path.dirname(full)):
        return 1
    size = os.path.getsize(full)
    os.remove(full)
    print("Removed {0} ({1:.0f} MB); the chapter archives hold every page it held.".format(full, size / 1e6))
    shelve_cover(folder, full, shelf or os.path.dirname(full), args.root)
    return 0


def shelve_cover(folder, single, shelf, root=None):
    #the picture beside the single archive under its name was the comic's cover, which with that archive gone
    #no reader takes it for. it becomes the cover of the folder its chapters are in - the picture itself, byte
    #for byte under its own ending - unless that folder has one already, which was chosen since
    #by the folder's own listing, so a picture is found, and recorded, under the name it has - Tiny.PNG - on a
    #filesystem that minds case and on one that does not
    where, stem = os.path.split(os.path.splitext(single)[0])
    picture = next((os.path.join(where, name) for name in sorted(os.listdir(where))
                    if os.path.splitext(name)[0] == stem and os.path.splitext(name)[1].lower() in COVER_ENDINGS
                    and os.path.isfile(os.path.join(where, name))), None)
    if picture is None or any(os.path.exists(os.path.join(shelf, name + ending))
                              for name in cbz.FOLDER_COVERS for ending in COVER_ENDINGS):
        return None
    target = os.path.join(shelf, "cover" + os.path.splitext(picture)[1].lower())
    try:
        os.rename(picture, target)
    except OSError as error:
        print("WARNING: {0} could not become the chapters' folder cover ({1}); rename it to {2} by hand.".format(
            picture, error, os.path.basename(target)))
        return None
    print("  {0} is the cover of the chapters' folder now, as {1}.".format(os.path.basename(picture),
                                                                           os.path.basename(target)))
    #a cover the reader wrote there follows the rename, as it follows a chapter archive's
    metadata = read_metadata(folder)
    base = root or library_of(folder, metadata)
    if base is not None:
        here = os.path.relpath(folder, base).replace(os.sep, '/')
        record_moves(metadata, [{"what": "pages", "from": here, "to": here},
                                {"what": "cover", "from": os.path.relpath(picture, base).replace(os.sep, '/'),
                                 "to": os.path.relpath(target, base).replace(os.sep, '/')}])
        write_metadata(folder, metadata)
    return target


def single_archive(folder, args):
    #the comic's one archive: --cbz, or where its settings say, against the library root
    archive = args.cbz
    if not archive:
        metadata = read_metadata(folder)
        archive = (metadata.get("settings") or {}).get("cbz_path")
        if archive and args.root and not os.path.isabs(archive):
            archive = os.path.join(args.root, archive)
    return archive if archive and os.path.exists(archive) else None


def standins(folder, args):
    #chapters.py standins: the stand-ins a comic's one archive holds brought up to how they are drawn now -
    #a video's page drawn the video's shape, say - each written again on the end in place of the old one, and
    #nothing else in the archive moved, so a sync carries a few small pictures rather than the whole comic.
    #a comic kept in chapters has its stand-ins brought up to date by pack, which checks every one
    chapters = read_metadata(folder).get("chapters") or {}
    if chapters.get("list") or chapters.get("every") or chapters.get("each_address") or chapters.get("source_url"):
        print("{0} is kept in chapters: chapters.py pack brings their stand-ins up to date.".format(folder))
        return 0
    archive = single_archive(folder, args)
    if not archive:
        print("No archive found to bring up to date; pass --cbz with its path.")
        return 1
    names = sorted(f for f in os.listdir(folder) if os.path.isfile(os.path.join(folder, f)))
    with zipfile.ZipFile(archive) as zf:
        prefix = cbz.archive_prefix(zf, folder)
        held = set(zf.namelist())
        stale = []
        for name in names:
            entry, made = cbz.archive_entry(folder, name)
            #a stand-in the archive does not hold yet is a page missing, which the next update adds
            if made is not None and prefix + entry in held and zf.read(prefix + entry) != made:
                stale.append(name)
    if not stale:
        print("{0}: every stand-in is as it is drawn now.".format(archive))
        return 0
    print("{0}: {1} stand-in(s) drawn differently now: {2}{3}".format(
        archive, len(stale), ", ".join(stale[:6]), "..." if len(stale) > 6 else ""))
    if args.dry_run:
        print("Nothing was written. Run it again without --dry-run.")
        return 0
    cbz.append(archive, folder, stale, changed=stale)
    print("  {0} holds them as they are drawn now.".format(archive))
    return 0


def repack(folder, args):
    #a zip cannot replace an entry in place, so the archive is written afresh beside the old one and
    #swapped in only once it is complete and holds every page
    archive = single_archive(folder, args)
    if not archive:
        print("No archive found to repack; pass --cbz with its path.")
        return 1
    on_disk = sorted(f for f in os.listdir(folder) if os.path.isfile(os.path.join(folder, f)))
    #the metadata last, as a scrape writes it, so a later scrape adding to this archive can reclaim it
    names = [f for f in on_disk if f != metadata_file] + [f for f in on_disk if f == metadata_file]
    with zipfile.ZipFile(archive) as zf:
        prefix = cbz.archive_prefix(zf, folder)
    spare = archive + ".repacking"
    print("Repacking {0} ({1} file(s)) ...".format(archive, len(names)))
    #through the same packing as every other archive, so a page no reader can show goes in as its
    #stand-in here too, rather than as a video no reader can open
    cbz.write(spare, folder, names, prefix)
    wanted = {prefix + entry: size for entry, size in cbz.expected(folder, names).items()}
    if cbz.held(spare) != wanted:
        os.remove(spare)
        print("ERROR: the new archive does not hold every file as it is on disk, so the old one was left "
              "alone.")
        return 1
    shutil.move(spare, archive)
    print("  {0} now holds every page as it is on disk.".format(archive))
    return 0


def retell(folder, args):
    #a ComicInfo for archives packed before every archive carried one, or one brought up to what the comic
    #says now. given a library rather than a comic, every comic in it. only ever written on the end of an
    #archive, so a library's worth of archives syncs as a few kilobytes each, not as every page again
    if os.path.isfile(os.path.join(folder, metadata_file)):
        return retell_one(folder, args)
    comics = [comic for comic in find_comics(folder) if not comic.skipped]
    if not comics:
        print("ERROR: {0} is neither a comic nor a library holding any.".format(folder))
        return 2
    args.root = args.root or folder
    worst = 0
    for comic in comics:
        worst = max(worst, retell_one(comic.folder, args))
    return worst


def retell_one(folder, args):
    metadata = read_metadata(folder)
    settings = metadata.get("settings") or {}
    if settings.get("cbz") is False:
        return 0
    if (metadata.get("chapters") or {}).get("folder"):
        return retell_chapters(folder, metadata, args)
    archive = cbz.resolved(settings.get("cbz_path"), folder, args.root) or cbz.default_path(folder)
    if not os.path.exists(archive):
        return 0
    names = sorted(name for name in file_sizes(folder) if name != metadata_file)
    try:
        told = cbz.retag(archive, folder, names, comicinfo.about_comic(folder, metadata), dry_run=args.dry_run)
    except (OSError, zipfile.BadZipFile) as error:
        print("Could not look inside {0} ({1}), so it was left alone.".format(archive, error))
        return 1
    if told:
        print("{0}: ComicInfo {1}.".format(archive, "would be written" if args.dry_run else "written"))
    return 0


def retell_chapters(folder, metadata, args):
    #each chapter archive's ComicInfo brought up to what the comic says, on its end, and nothing else. this
    #used to pack the comic, which also wrote again whole any chapter whose pages had moved on - a change
    #of who drew the comic is no reason to. a chapter with pages still to add is the next pack's to do
    chapters = numbered(metadata.get("chapters"))
    shelf = chapter_folder(folder, metadata, args.root, args.cbz_folder)
    #an archive still named by its place is renamed first, as packing would: a rename writes nothing
    still_at = named_by_numbers(folder, shelf, chapters, args)
    if still_at is None:
        return 1
    #only to say which entries are stand-ins: the pages the ComicInfo describes are what each archive holds
    names = sorted(name for name in os.listdir(folder) if name != metadata_file)
    told, absent, worst = 0, 0, 0
    for chapter in chapters:
        path = os.path.join(shelf, chapter_file(folder, chapter))
        path = still_at.get(path, path)
        if not os.path.exists(path):
            absent += 1
            continue
        try:
            if cbz.retag(path, folder, names, comicinfo.about_chapter(folder, metadata, chapter, len(chapters)),
                         dry_run=args.dry_run):
                told += 1
        except (OSError, zipfile.BadZipFile) as error:
            print("Could not look inside {0} ({1}), so it was left alone.".format(path, error))
            worst = 1
    print("{0}: ComicInfo {1} in {2} of {3} chapter archive(s){4}.".format(
        folder, "would be written" if args.dry_run else "written", told, len(chapters) - absent,
        "; {0} chapter(s) have no archive yet, which packing writes".format(absent) if absent else ""))
    return worst
