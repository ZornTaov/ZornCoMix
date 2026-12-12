#moving a comic to another folder of the library - in under its author's, say - or giving it another name, with
#everything that says where it lives moved alongside: its archive or its chapter archives on the CBZs shelf,
#the settings naming them, and its index, whose name is made from where the comic is. moving the pages folder
#alone left the archive filed under the old place, so packing wrote every chapter a second time beside the
#first and the index went unfound. a comic given another name has its archives named for it too, since packing
#looks for each chapter's archive by the comic's name. the folder an archive keeps its pages under stays as it
#is - an archive is read by whichever one folder that is - so no page is ever written again.
import os
import re

from comiclib import metadata as sidecar
from comiclib.cbz import NEW_SHELF, PAGES_TREE, SHELF, default_path, on_other_shelf, plain, shelf, shelves
from comiclib.chapters.index import alignment_path, index_path, set_aside
from comiclib.chapters.packing import chapter_folder
from comiclib.library import find_comics
from comiclib.metadata import METADATA_FILE
from comiclib.pages import PICTURE
from comiclib.paths import index_name

#the same fifty the editor keeps, since a move is shown among its edits
kept_edits = 50
#the endings a cover beside an archive is looked for under, as the reader looks for one
pictures = (".jpg", ".jpeg", ".png", ".webp", ".gif")


class Refused(Exception):
    #a move that would not leave the comic whole, said in a way that says what to do instead
    pass


def same(one, other):
    return os.path.normcase(os.path.abspath(one)) == os.path.normcase(os.path.abspath(other))


def within(path, folder):
    path, folder = os.path.normcase(os.path.abspath(path)), os.path.normcase(os.path.abspath(folder))
    return path == folder or path.startswith(folder.rstrip(os.sep) + os.sep)


def relative(path, root):
    return os.path.relpath(path, root).replace(os.sep, '/')


def full(path, root):
    return path if os.path.isabs(path) else os.path.join(root, path.replace('/', os.sep))


def filed_like(unit, folder, new_folder, called):
    #where an archive, or a folder of them, goes when its comic moves, under the name it is called by there -
    #or (None, why) for one that stays.
    #one beside the pages stays beside them, and one on the CBZs shelf in the place matching the pages' goes
    #to the place matching where they go. anything else was put where it is on purpose by someone, and a
    #move has no business guessing what they meant by it
    parent, new_parent = os.path.dirname(folder), os.path.dirname(new_folder)
    if same(os.path.dirname(unit), parent):
        return os.path.join(new_parent, called), None
    tree, found = shelf(folder)
    if (not found or not within(unit, found) or same(unit, found)
            or not same(os.path.join(tree, os.path.relpath(os.path.dirname(unit), found)), parent)):
        return None, "it is not filed in the place matching the pages'"
    new_tree, new_found = shelf(new_folder)
    if not new_found:
        return None, "the pages are leaving the {0} folder, so there is no place on the {1} shelf to match".format(
            PAGES_TREE.title(), os.path.basename(found))
    #normalised, since a comic going to the top of a shelf's folder is "." below it
    return os.path.normpath(os.path.join(new_found, os.path.relpath(new_parent, new_tree), called)), None


def own_folder(path, folder):
    #a folder is moved whole only when it is plainly this comic's: named after it, as the chapter shelf names
    #one. a folder of chapters recorded as an author's would otherwise take every other comic in it along
    name = os.path.basename(folder)
    return plain(os.path.basename(path)) in (plain(name), plain(name + "_chapters"))


#how packing names a chapter's archive, "<Comic> - c007 - <label>.cbz": a shelf folder holding its own
#name's chapters is that comic's, not a folder of comics
CHAPTER_FILE = re.compile(r"^(?P<series>.+?) - c\d+(?:\.\d+)?(?: - .*)?\.cbz$", re.I)


def clean_name(text):
    #a comic's new name, which is a folder's and the start of every archive's: nothing a filesystem the
    #library is shared to would refuse, and no dot in front, since such a folder is never looked in
    name = str(text or "").strip()
    if re.search(r'[<>:"/\\|?*\x00-\x1f]', name):
        raise Refused("a comic's name cannot have any of < > : \" / \\ | ? * in it; a folder to put it in goes "
                      "in the folder to move it into")
    if name.startswith(".") or name.endswith("."):
        raise Refused("a comic's name cannot start or end with a dot")
    return name


def renamed(base, old, new, loosely=True):
    #what a file or folder named after the comic is called once the comic is - its archive, its folder on the
    #shelf, a chapter's archive, or a cover beside one - or None for one that is not named after it. loosely
    #takes My_Comic for My Comic, as own_folder does, and is only for what is known to be this comic's
    if old == new:
        return None
    stem, ending = os.path.splitext(base)
    if ending.lower() not in (".cbz",) + pictures:
        stem, ending = base, ""
    if stem == old or (loosely and plain(stem) == plain(old)):
        return new + ending
    if not ending:
        return new + "_chapters" if plain(stem) == plain(old + "_chapters") else None
    if re.match(re.escape(old) + r" - c\d", stem):
        return new + stem[len(old):] + ending
    chapter = CHAPTER_FILE.match(stem + ".cbz") if loosely else None
    if chapter and plain(chapter.group("series")) == plain(old):
        return new + stem[len(chapter.group("series")):] + ending
    return None


def others_in(folder, old, new):
    #what a folder of the comic's name on the shelf holds that is not the comic's: an author's is sometimes
    #named as their comic is, and another comic's settings name its archives by that folder
    return [name for name in sorted(os.listdir(folder)) if not name.startswith(".")
            and (name.lower().endswith(".cbz") or os.path.isdir(os.path.join(folder, name)))
            and not renamed(name, old, new)]


def renames_inside(folder, old, new, own):
    #every file in a folder of the shelf that is named after the comic, as the rename giving it the new name,
    #and where the folder is the comic's own, a folder of its name inside that. what is inside a folder comes
    #before the folder, so each is still where it was when its turn comes
    steps = []
    if old == new:
        return steps
    with os.scandir(folder) as listing:
        entries = sorted(listing, key=lambda entry: entry.name)
    for entry in entries:
        called = renamed(entry.name, old, new, own)
        if not called:
            continue
        if entry.is_dir():
            #a folder in one shared with other comics is moved by what the comic says is its, never by name
            if not own:
                continue
            steps += renames_inside(entry.path, old, new, own)
            what = "folder"
        elif entry.name.lower().endswith(".cbz"):
            what = "chapter archive" if CHAPTER_FILE.match(entry.name) else "archive"
        else:
            what = "cover"
        if called != entry.name:
            steps.append((entry.path, os.path.join(folder, called), what))
    return steps


def taken(source, target):
    #something else is where this would go. a share that ignores case finds the thing itself under its name
    #in another case, which is no reason not to change the case
    return os.path.exists(target) and not (source.lower() == target.lower() and os.path.samefile(source, target))


def inside_library(root, folder):
    return os.path.join(root, *[part for part in str(folder or "").replace("\\", "/").split("/") if part])


def places(root, under, max_depth=5, shelf=None):
    #every folder a comic could be moved into, as the place its pages would go: each folder below the pages
    #folder, and each on the archive shelf as the pages folder matching it. an author whose archives are filed
    #on the shelf has no pages folder until a comic of theirs is moved there, and a list made from the comics
    #alone never offered one. a comic is never gone into, nor offered; nor is a folder of loose pages - a
    #comic not adopted yet - or a comic's own folder of chapter archives; nor anything so deep that a comic put
    #in it would be past where the library is searched. one listing a folder, never one of a comic's pages
    root = os.path.abspath(root)
    pages_at = inside_library(root, under)
    found = set()

    def visit(folder, depth, place, offered, pages=pages_at):
        try:
            with os.scandir(folder) as listing:
                entries = [entry for entry in listing if not entry.name.startswith(".")]
        except OSError:
            entries = None
        if entries is None:
            #another shelf named before anything is on it has no folder yet, and is still somewhere to go
            if place and same(folder, place) and not same(pages, pages_at):
                found.add(relative(pages, root))
            return
        here = os.path.join(pages, os.path.relpath(folder, place)) if place else folder
        if not offered(folder, entries, here):
            return
        found.add(relative(here, root))
        #a comic put in a folder sits one deeper than it, and has to be within the depth searched
        if depth + 2 > max_depth:
            return
        for entry in entries:
            if entry.is_dir() and not os.path.isfile(os.path.join(entry.path, METADATA_FILE)):
                visit(entry.path, depth + 1, place, offered, pages)

    def pages_folder(folder, entries, here):
        #pages straight inside it are a comic's, if not one tracked yet
        return not any(PICTURE.search(entry.name) and entry.is_file() for entry in entries)

    def shelf_folder(folder, entries, here):
        #a comic's own folder on the shelf - its archive, or its chapters, named as the folder is - is that
        #comic, whether or not it is tracked; as is one whose matching pages folder is a comic
        name = plain(os.path.basename(folder))

        def named_for(entry):
            chapter = CHAPTER_FILE.match(entry.name)
            stem = chapter.group("series") if chapter else os.path.splitext(entry.name)[0]
            return entry.name.lower().endswith(".cbz") and plain(stem) == name

        own = any(entry.is_file() and named_for(entry) for entry in entries)
        return not own and not os.path.isfile(os.path.join(here, METADATA_FILE))

    depth = 0 if same(pages_at, root) else len(relative(pages_at, root).split("/"))
    if os.path.isdir(pages_at) and not os.path.isfile(os.path.join(pages_at, METADATA_FILE)):
        visit(pages_at, depth, None, pages_folder)
    shelf_at = inside_library(root, shelf) if shelf else None
    if shelf_at and os.path.isdir(shelf_at) and not same(shelf_at, pages_at):
        visit(shelf_at, depth, shelf_at, shelf_folder)
        #every other shelf, as the folder under Uncompressed that files a comic on it: the shelf's own
        #folders are offered as its pages folders are, so a comic can be moved onto it whole
        for key, named in shelves()[1].values():
            visit(inside_library(root, named), depth + 1, inside_library(root, named), shelf_folder,
                  os.path.join(pages_at, key))
    found.discard(".")
    return sorted(found, key=str.lower)


def lift(folder, root, where):
    #a comic told to go where it is already: its pages have nowhere to go, but its chapter archives may be in a
    #folder of its name inside another of its name - My_Comic/My_Comic - and those come up into the outer one.
    #only out of a folder holding no other comic: an author's is sometimes named as their comic is
    metadata = sidecar.load(os.path.join(folder, METADATA_FILE))
    recorded = (metadata.get("chapters") or {}).get("folder")
    inner = full(recorded, root) if recorded else None
    outer = os.path.dirname(inner) if inner else None
    if not (inner and os.path.isdir(inner) and own_folder(inner, folder) and own_folder(outer, folder)):
        raise Refused("it is in {0} already".format(where))
    others = [name for name in os.listdir(outer) if not name.startswith(".")
              and not same(os.path.join(outer, name), inner)
              and (name.lower().endswith(".cbz") or os.path.isdir(os.path.join(outer, name)))]
    if others:
        raise Refused("it is in {0} already, and {1} holds other comics too ({2}), so its chapter archives stay "
                      "in a folder of their own".format(where, relative(outer, root), ", ".join(others[:3])))
    clash = sorted(name for name in os.listdir(inner) if os.path.exists(os.path.join(outer, name)))
    if clash:
        raise Refused("{0} is already there; move or rename that first".format(
            relative(os.path.join(outer, clash[0]), root)))
    settings = metadata.get("settings") or {}
    archive = full(settings["cbz_path"], root) if settings.get("cbz_path") else default_path(folder)
    moves = [(inner, outer, "chapter archives"), (folder, folder, "pages")]
    return {"folder": folder, "root": root, "name": relative(folder, root), "to": relative(folder, root),
            "new_folder": folder, "inside": [], "moves": moves, "stays": [], "metadata": metadata,
            "archive": archive, "archive_to": None, "chapters_to": outer, "index": None, "index_to": None,
            "missing": False, "retell": False}


def renames(moves):
    #each move as the renames that make it. pages staying where they are need none, though the move is written
    #down with them; a folder coming up into the one it is in is there already, so what is in it goes one by one
    for source, target, _ in moves:
        #exactly, since a name put in another case is the same place to a filesystem that ignores it
        if source == target:
            continue
        if same(os.path.dirname(source), target):
            for name in sorted(os.listdir(source)):
                yield os.path.join(source, name), os.path.join(target, name)
        else:
            yield source, target


def plan(folder, root, into, max_depth=5, rename=None):
    #what moving this comic into that folder of the library would do, or giving it another name, or both,
    #without doing any of it. into left out for a comic renamed is the folder it is in. raises Refused for a
    #move that cannot be made whole, before anything is touched
    folder, root = os.path.abspath(folder), os.path.abspath(root)
    old = os.path.basename(folder)
    name = clean_name(rename) or old
    if into is None and name != old:
        into = relative(os.path.dirname(folder), root)
    into = str(into or "").strip().strip('"').replace("\\", "/")
    parts = [part for part in into.split("/") if part not in ("", ".")]
    if ".." in parts or re.match(r"^[A-Za-z]:", into) or into.startswith("/"):
        raise Refused("the folder to move it into has to be inside the library, like {0}/SomeAuthor".format(
            PAGES_TREE.title()))
    new_folder = os.path.join(root, *parts, name)
    if same(new_folder, folder) and name == old:
        return lift(folder, root, "/".join(parts) or "the top of the library")
    if within(new_folder, folder) and not same(new_folder, folder):
        raise Refused("a comic cannot be moved into its own folder")
    if len(parts) + 1 > max_depth:
        raise Refused("the library is only searched {0} folders deep, so the comic would not be found there "
                      "again".format(max_depth))
    #nothing inside a comic is looked at as another comic, so one moved into another would vanish
    step = root
    for part in parts:
        step = os.path.join(step, part)
        if os.path.isfile(os.path.join(step, METADATA_FILE)):
            raise Refused("{0} is a comic of its own, and nothing inside a comic is found as another "
                          "one".format(relative(step, root)))

    metadata = sidecar.load(os.path.join(folder, METADATA_FILE))
    settings = metadata.get("settings") or {}
    moves, stays = [], []

    def add(source, target, what):
        #a folder of chapters holding the single archive too is moved once, with the archive inside it
        if any(within(source, held) for held, _, _ in moves):
            return
        moves[:] = [move for move in moves if not within(move[0], source)]
        moves.append((source, target, what))

    def aim(unit):
        #where an archive or a folder of them goes, or (None, why it stays) with no why for one that is
        #where and what it should be already. one filed in a place of its own keeps the place, but not the
        #comic's old name: packing would not find it under that
        base = os.path.basename(unit)
        called = renamed(base, old, name)
        if called and os.path.isdir(unit):
            others = others_in(unit, old, name)
            if others:
                return None, "it holds other comics too ({0}), so only what is this comic's is renamed".format(
                    ", ".join(others[:3]))
        target, why = filed_like(unit, folder, new_folder, called or base)
        if not target and called:
            target = os.path.join(os.path.dirname(unit), called)
        if target and os.path.normpath(target) == os.path.normpath(unit):
            return None, None if called else "it is not named after the comic"
        return target, why

    #the folders of archives to look in for names made from the comic's, and whether each is the comic's own
    look_in = {}
    #the single archive: where the settings say, or where the shelf rule puts it when they say nothing
    stored = settings.get("cbz_path")
    archive = full(stored, root) if stored else default_path(folder)
    archive_to = None
    if os.path.isfile(archive) or stored:
        unit, holder = archive, os.path.dirname(archive)
        if own_folder(holder, folder) and not filed_like(archive, folder, new_folder, old)[0]:
            #a single archive kept in a folder of the comic's own name on the shelf: the folder goes
            unit = holder
            if os.path.isdir(holder):
                look_in[holder] = True
        target, why = aim(unit)
        called = renamed(os.path.basename(archive), old, name)
        if unit == archive:
            archive_to = target
        elif target or called:
            archive_to = os.path.join(target or unit, called or os.path.basename(archive))
        if target:
            if os.path.exists(unit):
                add(unit, target, "archive" if unit == archive else "archive folder")
            if unit == archive:
                #a cover beside the archive under its name, which is where the reader writes one it was given
                #and where other readers look: left behind, it would be the cover of nothing
                stem = os.path.splitext(archive)[0]
                for ending in pictures + tuple(ending.upper() for ending in pictures):
                    if os.path.isfile(stem + ending):
                        add(stem + ending, os.path.splitext(target)[0] + ending, "cover")
        elif why and os.path.exists(unit):
            stays.append((unit, why))

    #the chapter archives, where packing recorded them or would look for them
    chapters = metadata.get("chapters") or {}
    held = chapter_folder(folder, metadata, root) if chapters.get("folder") or chapters.get("list") else None
    if held and not os.path.isdir(held):
        held = None
    if held:
        own = own_folder(held, folder)
        #in the archive's own folder, they go with it or stay in it, as that was settled
        settled = any(within(held, place) for place in look_in)
        look_in.setdefault(held, own)
        if not settled:
            target, why = aim(held) if own else (
                None, "it is not named after the comic, so it may hold more than this comic")
            if target:
                add(held, target, "chapter archives")
            elif why:
                stays.append((held, why))

    #what is named after the comic in those folders, the deepest folder first
    inside = []
    for place in sorted(look_in, key=len, reverse=True):
        known = {source for source, _, _ in inside}
        inside += [step for step in renames_inside(place, old, name, look_in[place]) if step[0] not in known]
    chapters_to = placed(held, moves, inside) if held else None
    if chapters_to == held:
        chapters_to = None

    if name != old and settings.get("cbz") is not False and not stored and not held and not os.path.isfile(archive):
        #no archive of its own yet: one already under the new name is another comic's, and the next update
        #would add this one's pages to it
        another = default_path(new_folder)
        if os.path.exists(another):
            raise Refused("{0} is already there, and this comic's pages would be added to it; move or rename that "
                          "first".format(relative(another, root)))

    #the pages last, so a move that fails part way has left the comic itself where it was
    moves.append((folder, new_folder, "pages"))
    wanted = set()
    for source, target, _ in inside + moves:
        if target in wanted or taken(source, target):
            raise Refused("{0} is already there; move or rename that first".format(relative(target, root)))
        wanted.add(target)

    #the index takes the name its new place gives it. left under the old place's, it was taken for a leftover
    #by a comic started there since - another copy of the same one, often - and set aside, and the comic that
    #had moved lost its record
    index = index_path(folder, root)
    index = index if os.path.isfile(index) else None
    index_to = os.path.join(os.path.dirname(index), index_name(new_folder)) if index else None
    if index and index_to != index and os.path.exists(index_to):
        #one there already is left from before and is set aside, unless it is the record of a comic that was
        #moved from there when an index kept its name
        for other in find_comics(root, max_depth):
            if not same(other.folder, folder) and (
                    (other.metadata.get("history") or {}).get("index_cache") == os.path.basename(index_to)):
                raise Refused("{0} used to be there, and its index still goes by that place's name. Move or rename "
                              "that one first, which gives its index a name of its own, or choose another "
                              "place".format(other.name))
    #an archive the settings name that is not there, for a comic not in chapters, whose one archive is given up
    #once they are packed. sorted into an author's folder by hand, most often, and never noticed on a comic
    #that has ended, which no update looks at: the pages would go, and the archive stay behind unsaid
    missing = stored and not held and settings.get("cbz") is not False and not os.path.isfile(archive)
    #the name is in every archive's ComicInfo too, which whoever carries this out brings up to date after
    archives = os.path.isfile(archive) or any(what == "chapter archive" for _, _, what in inside)
    return {"folder": folder, "root": root, "name": relative(folder, root), "to": relative(new_folder, root),
            "new_folder": new_folder, "inside": inside, "moves": moves, "stays": stays, "metadata": metadata,
            "archive": archive, "archive_to": archive_to, "chapters_to": chapters_to, "index": index,
            "index_to": index_to, "missing": bool(missing),
            "retell": name != old and settings.get("cbz") is not False and archives}


def describe(planned):
    #a line for each thing the move does, and whether it is something left behind, which wants noticing
    root = planned["root"]
    lines = [("{0}: {1} -> {2}".format(what, relative(source, root), relative(target, root)), False)
             for source, target, what in planned["moves"] if source != target]
    #a comic of hundreds of chapters is one line, by the first of them
    for what in ("folder", "archive", "chapter archive", "cover"):
        steps = [step for step in planned["inside"] if step[2] == what]
        if steps:
            lines.append(("{0}: {1} -> {2}{3}".format(
                what, relative(steps[0][0], root), os.path.basename(steps[0][1]),
                ", and {0} more like it".format(len(steps) - 1) if len(steps) > 1 else ""), False))
    lines += [("{0} stays where it is: {1}".format(relative(path, root), why), True)
              for path, why in planned["stays"]]
    if planned["missing"]:
        lines.append(("WARNING: no archive goes along, since there is none at {0}, where the settings say it is. If "
                      "it is somewhere else, put the archive path right first".format(
                          relative(planned["archive"], root)), True))
    if planned["index"] and planned["index"] != planned["index_to"]:
        lines.append(("index: {0} -> {1}, in the config folder".format(
            os.path.basename(planned["index"]), os.path.basename(planned["index_to"])), False))
    if planned["retell"]:
        lines.append(("ComicInfo: the new name is written on the end of each archive afterwards, and no page is "
                      "written again", False))
    return lines


def placed(path, moves, inside=()):
    #where a path ends up once the renames are made: those inside a folder first, then the folder's move
    for source, target, what in inside:
        if path == source or (what == "folder" and within(path, source)):
            path = os.path.normpath(os.path.join(target, os.path.relpath(path, source)))
    for source, target, _ in moves:
        if within(path, source):
            rest = os.path.relpath(path, source)
            return target if rest == "." else os.path.join(target, rest)
    return path


def make_folders(folder):
    #the folders that had to be made, outermost first, so a move undone can take them away again
    made = []
    while not os.path.isdir(folder):
        made.insert(0, folder)
        folder = os.path.dirname(folder)
    for each in made:
        os.mkdir(each)
    return made


def tidy(folder, root):
    #the folders a move left empty - an author's with nothing else in it - up to the shelf or the library.
    #rmdir removes nothing that holds anything, so a folder holding as much as a stray thumbnail stays. nor
    #does a shelf go, nor the folder under Uncompressed that files comics on one, the last comic moved off it
    default, extra = shelves()
    kept = {PAGES_TREE, (default or "").lower().split("/")[-1], SHELF.lower(), NEW_SHELF.lower()}
    kept.update(key for key in extra)
    kept.update(named.lower().split("/")[-1] for _, named in extra.values())
    while within(folder, root) and not same(folder, root) and os.path.basename(folder).lower() not in kept:
        try:
            os.rmdir(folder)
        except OSError:
            return
        folder = os.path.dirname(folder)


def carry_out(planned):
    #renames, never copies: within one library each is a moment however many pages it holds, and a copy cut
    #off part way would leave a comic in two halves. one that fails puts back every one made before it
    root, moves = planned["root"], planned["moves"]
    done, made = [], []
    try:
        steps = [(source, target) for source, target, _ in planned["inside"]] + list(renames(moves))
        index, index_to = planned["index"], planned["index_to"]
        if index and index != index_to:
            set_aside(index_to)
            steps += [(source, target) for source, target in (
                (index, index_to), (alignment_path(index), alignment_path(index_to))) if os.path.isfile(source)]
        for source, target in steps:
            made += make_folders(os.path.dirname(target))
            os.rename(source, target)
            done.append((source, target))
        sidecar.write(planned["new_folder"], moved_metadata(planned))
    except OSError as error:
        stuck = []
        for source, target in reversed(done):
            try:
                os.rename(target, source)
            except OSError:
                stuck.append("{0} is at {1}".format(relative(source, root), relative(target, root)))
        for each in reversed(made):
            try:
                os.rmdir(each)
            except OSError:
                pass
        if stuck:
            raise Refused("the move failed ({0}) and could not all be put back: {1}. Move those back by hand "
                          "before the next update".format(error, "; ".join(stuck)))
        raise Refused("the move failed and everything was put back where it was: {0}. If something has the "
                      "comic open - a reader, a file browser - close it and try again".format(error))
    for source, _ in done:
        tidy(os.path.dirname(source), root)
    return [line for line, _ in describe(planned)]


def moved_metadata(planned):
    #the metadata as it reads in its new place: every path in it that the move changed, and the move itself
    #among the edits, so the editor shows where the comic came from
    root, moves = planned["root"], planned["moves"]
    metadata = planned["metadata"]
    settings = dict(metadata.get("settings") or {})
    changed = {"folder": [planned["name"], planned["to"]]} if planned["name"] != planned["to"] else {}
    if settings.get("output"):
        settings["output"] = planned["to"]
    stored = settings.get("cbz_path")
    archive = planned["archive_to"] or planned["archive"]
    if stored:
        shown = archive if os.path.isabs(stored) else relative(archive, root)
        if shown != stored:
            settings["cbz_path"] = shown
    elif os.path.isfile(archive) and (not same(default_path(planned["new_folder"]), archive)
                                      or on_other_shelf(planned["new_folder"])):
        #an archive the shelf rule found, which the rule would not find from the new place: named outright.
        #so is one on a shelf other than the default, which the rule finds only with the updater's settings,
        #and the reader has none of them
        settings["cbz_path"] = relative(archive, root)
    if settings.get("cbz_path") != stored:
        changed["cbz_path"] = [stored, settings.get("cbz_path")]
    metadata["settings"] = settings

    chapters = metadata.get("chapters") or {}
    recorded = chapters.get("folder")
    if recorded and planned["chapters_to"]:
        now = placed(full(recorded, root), moves, planned["inside"])
        shown = now if os.path.isabs(recorded) else relative(now, root)
        if shown != recorded:
            chapters["folder"] = shown
            changed["chapters_folder"] = [recorded, shown]
    elif planned["chapters_to"] and on_other_shelf(planned["new_folder"]):
        #found by the shelf rule, which the reader cannot follow onto another shelf
        chapters["folder"] = relative(planned["chapters_to"], root)
        changed["chapters_folder"] = [None, chapters["folder"]]

    history = metadata.setdefault("history", {})
    if planned["index"]:
        #named in the comic as well, for a machine where its folder has another path and so another index name
        history["index_cache"] = os.path.basename(planned["index_to"])
    stamp = sidecar.now_stamp()
    metadata["updated"] = stamp
    history["edits"] = (history.get("edits") or [])[-(kept_edits - 1):] + [{"at": stamp, "changed": changed}]
    #every rename, as the reader reads it with metadata.before_moves: it keeps a comic's place and cover by
    #where the comic is, and this is how it finds them again under the new place. a file renamed in a folder
    #that moved goes ahead of the folder, from where it was to where it ended up, since the first step that
    #fits a path is the one followed
    folders = [step for step in planned["inside"] if step[2] == "folder"]
    files = [(source, placed(target, moves, folders), what) for source, target, what in planned["inside"]]
    sidecar.record_moves(metadata, [{"what": what, "from": relative(source, root), "to": relative(target, root)}
                                    for source, target, what in files + moves], stamp)
    return metadata
