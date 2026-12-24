#the one queue every job goes through - an update, a check, working out chapters, adding comics - whoever
#asked for it: the page, the schedule or an update-now file. one at a time, so two never collide.
import collections
import itertools
import json
import os
import re
import subprocess
import sys
import threading
import time
import traceback
import zipfile

from comiclib import cbz, moving, pluginfetch, plugins
from comiclib.batch import (chapter_step, kill_tree, own_group, run_batch, select_comics, stopped_code,
                            with_config)
from comiclib.chapters.index import index_path, numbering_trouble, set_aside, set_aside_pages
from comiclib.cookies import as_args
from comiclib.exits import USAGE
from comiclib.library import Comic, find_comics
from comiclib.metadata import METADATA_FILE, settings_to_argv, write_json
from comiclib.pages import holds_nothing
from comiclib.paths import config_folder
from comiclib.web.edits import rewind_command
from comiclib.web.uploads import Refused, mark_queued, place
from comiclib.web.views import chapters_label, comicinfo_label, find_comic, job_view, move_label, rewind_label
from comiclib.web.views import number_label, walk_label

#how far back the page's Recent list reaches. it is kept in the config folder, so a restart - which a
#restart file makes routine - does not empty it; and capped by count too, against a week of something
#queued over and over
recent_days = 7
recent_most = 1000


def recent_path():
    return os.path.join(config_folder(), "recent.json")


def load_recent():
    #what finished in the last week, newest first, as the page was shown it when it finished
    path = recent_path()
    try:
        with open(path, "r", encoding="utf-8") as f:
            held = json.load(f)
    except FileNotFoundError:
        return []
    except (OSError, ValueError) as error:
        print("WARNING: could not read {0}, so Recent starts empty: {1}".format(path, error), flush=True)
        return []
    return within_week(held if isinstance(held, list) else [])


def within_week(entries):
    since = time.time() - recent_days * 86400
    return [entry for entry in entries
            if isinstance(entry, dict) and (entry.get("finished") or 0) >= since][:recent_most]


class LogTee:
    #everything update_comics prints still goes to the real output, so the container log is unchanged,
    #and the recent lines are also kept for the page to show. print writes its text and its newline as two
    #calls, so a line is gathered per thread and passed on whole: one shared buffer let a request queueing a
    #job and the worker starting another print at once, and the log showed "Queued: ...Checking ..."
    def __init__(self, stream, keep=3000):
        self.stream = stream
        self.lines = collections.deque(maxlen=keep)
        self.seq = 0
        #per thread: what the page has not yet got a whole line of, and what the real output has not been sent
        self.partial = {}
        self.unsent = {}
        self.lock = threading.Lock()

    def write(self, text):
        me = threading.get_ident()
        with self.lock:
            *finished, partial = (self.partial.pop(me, "") + text).split("\n")
            for line in finished:
                self.seq += 1
                self.lines.append((self.seq, time.time(), line))
            unsent = self.unsent.pop(me, "") + text
            cut = unsent.rfind("\n") + 1
            if cut:
                self.stream.write(unsent[:cut])
            #kept only while a line is half written: the server starts a thread for every request
            if partial:
                self.partial[me] = partial
            if unsent[cut:]:
                self.unsent[me] = unsent[cut:]
        return len(text)

    def flush(self):
        #a print with no newline still reaches the real output when it asks to be flushed
        with self.lock:
            rest = self.unsent.pop(threading.get_ident(), "")
            if rest:
                self.stream.write(rest)
        self.stream.flush()

    def since(self, seq):
        with self.lock:
            return [line for line in self.lines if line[0] > seq], self.seq

    def __getattr__(self, name):
        return getattr(self.stream, name)


class Job:
    counter = itertools.count(1)

    def __init__(self, kind, label, work):
        self.id = next(Job.counter)
        self.kind = kind
        self.label = label
        self.work = work
        self.created = time.time()
        self.started = None
        self.finished = None
        self.comics = []
        self.result = None
        self.error = None
        self.cancel = threading.Event()
        #what a check job found, read back by the page
        self.check = None
        #for a job that is one long step rather than a list of comics: the step running, and the last line
        #it said, so the page has something to show for a walk of thousands of pages
        self.process = None
        self.doing = None
        #why working out chapters stopped short of doing anything, and what the reader can choose to do
        #about it, which the page offers in the comic's editor
        self.decide = None
        #what a job that is not about scraping did, in a sentence, for Recent: an upload put in the library
        self.outcome = None


class Runner:
    #one job at a time, whoever asked for it: the page, the schedule or an update-now file
    def __init__(self, args):
        self.args = args
        self.waiting = []
        self.current = None
        #what the page shows under Recent: each job as it was shown the moment it finished, newest first
        self.recent = load_recent()
        self.saving = threading.Lock()
        #numbered on from the last week's, so a job from before a restart and one after never share a
        #number - the page tells finished jobs apart by it
        Job.counter = itertools.count(max([entry.get("id") for entry in self.recent
                                           if isinstance(entry.get("id"), int)] or [0]) + 1)
        self.next_run = None
        self.changed = threading.Condition()
        #set while the process is about to exit for a restart: a job queued then waits rather than starting
        #a scrape the exit would cut off part way
        self.closed = False
        threading.Thread(target=self.loop, daemon=True, name="jobs").start()

    def close_if_idle(self):
        #closed in the same step that finds nothing running and nothing waiting, so nothing slips in between
        with self.changed:
            if self.current is not None or self.waiting:
                return False
            self.closed = True
            return True

    def reopen(self):
        with self.changed:
            self.closed = False
            self.changed.notify_all()

    def submit(self, job):
        with self.changed:
            self.waiting.append(job)
            self.changed.notify_all()
        print("Queued: {0}".format(job.label), flush=True)
        return job

    def loop(self):
        while True:
            with self.changed:
                while not self.waiting or self.closed:
                    self.changed.wait()
                job = self.waiting.pop(0)
                self.current = job
            job.started = time.time()
            try:
                job.result = job.work(job)
            except Exception as error:
                job.error = "{0}: {1}".format(type(error).__name__, error)
                print("ERROR: {0} failed: {1}".format(job.label, job.error), flush=True)
                traceback.print_exc(file=sys.stdout)
            job.finished = time.time()
            try:
                view = job_view(job)
            except Exception as error:
                #a summary that will not build is no reason for the queue to stop: the job ran either way
                view = {"id": job.id, "kind": job.kind, "label": job.label, "started": job.started,
                        "finished": job.finished, "error": job.error or "could not summarise: {0}".format(error)}
            with self.changed:
                self.current = None
            self.remember(view)

    def remember(self, view):
        #added to Recent and written out at once, so a restart a moment later still shows it
        with self.changed:
            self.recent = within_week([view] + self.recent)
            kept = list(self.recent)
        with self.saving:
            try:
                write_json(recent_path(), kept, indent=None)
            except OSError as error:
                print("WARNING: could not save Recent to {0}: {1}".format(recent_path(), error), flush=True)

    def note(self, kind, label):
        #something that happened that was not a job - a restart - shown under Recent among the jobs
        at = time.time()
        self.remember({"id": next(Job.counter), "kind": kind, "label": label, "created": at,
                       "started": at, "finished": at})

    def stop(self):
        job = self.current
        if job is None:
            return False
        job.cancel.set()
        for comic in list(job.comics):
            if comic.process is not None and comic.code is None:
                comic.stopped = True
                kill_tree(comic.process)
        if job.process is not None and job.process.poll() is None:
            kill_tree(job.process)
        print("Stopping: {0}".format(job.label), flush=True)
        return True

    def drop(self, job_id):
        with self.changed:
            before = len(self.waiting)
            self.waiting = [job for job in self.waiting if job.id != job_id]
            return len(self.waiting) != before

    def submit_update(self, names, why, asked=False):
        #asked: started by somebody pressing Update on the page, rather than by the clock, a file or an edit
        names = list(names or [])

        def work(job):
            chosen = with_config(self.args)
            chosen.only = names or None
            chosen.dry_run = False
            chosen.cancel = job.cancel
            comics, runnable = select_comics(chosen)
            job.comics = runnable
            if not runnable:
                return 0
            #the limit is there so one comic that hangs does not hold up every comic behind it. one comic
            #asked for by itself has none behind it, and may have hundreds of pages to catch up on: cut off
            #every half hour, it had to be started again by hand until it was done. it runs until it is done,
            #as a new comic does, and can be stopped here. counted after the names are matched, since one
            #name can be a wildcard for a whole group
            if asked and names and len(runnable) == 1:
                chosen.timeout = 0
            return run_batch(comics, runnable, chosen)

        if not names:
            label = "{0}: every comic".format(why)
        elif len(names) <= 3:
            label = "{0}: {1}".format(why, ", ".join(names))
        else:
            label = "{0}: {1} comics".format(why, len(names))
        return self.submit(Job("update", label, work))

    def submit_check(self, url, cookies=None):
        #a browser is heavy enough that this waits its turn like everything else. cookies are a site's, for
        #getting past its age gate as a comic given them would
        def work(job):
            command = [sys.executable, self.args.script, "--check"] + as_args(cookies) + [url]
            print("Checking {0}".format(url), flush=True)
            try:
                done = subprocess.run(command, cwd=self.args.root, capture_output=True, text=True,
                                      errors="replace", timeout=180,
                                      env=dict(os.environ, PYTHONUNBUFFERED="1"))
                output = (done.stdout or "") + (done.stderr or "")
            except subprocess.SubprocessError as error:
                job.check = {"error": str(error)}
                return 1
            for line in output.splitlines():
                if line.startswith("CHECK-JSON "):
                    job.check = json.loads(line[len("CHECK-JSON "):])
                    break
                print(line, flush=True)
            else:
                job.check = {"error": "the check said nothing useful", "output": output[-1500:]}
            return done.returncode

        return self.submit(Job("check", "Check {0}".format(url), work))

    def submit_chapterize(self, comic, listing, walk, every=None, choices=None):
        choices = choices or {}

        def work(job):
            args = with_config(self.args)
            script = os.path.join(os.path.dirname(os.path.abspath(args.script)), "chapters.py")
            steps = []
            #only a size can be cut from filenames: a chapter at each address needs the addresses, so that
            #comic is walked like any other
            if every and every != EACH_ADDRESS and walk == "start":
                #what the reader chose when this stopped short last time, done first and said out loud
                cache = index_path(comic.folder, args.root)
                if choices.get("discard_walk"):
                    for old, new in set_aside(cache):
                        print("{0}: moved {1} aside as {2}, as asked".format(
                            comic.name, os.path.basename(old), os.path.basename(new)), flush=True)
                if choices.get("set_aside"):
                    moved, refused = set_aside_pages(comic.folder, choices["set_aside"])
                    for name, where in moved:
                        print("{0}: set {1} aside, in {2}".format(comic.name, name, where), flush=True)
                    for name, why in refused:
                        print("{0}: left {1} where it is: {2}".format(comic.name, name, why), flush=True)
                if choices.get("walk"):
                    print("{0}: walking it, as asked".format(comic.name), flush=True)
                    steps.append(["index"])
                else:
                    #cutting by size needs only which file is which page, and numbered filenames say that
                    #already: a comic of thousands of pages is spared an hour of walking, and its site the
                    #load. when they cannot say, the reader decides what happens next rather than this
                    #walking on its own: a walk can be an hour, can fail on a site whose first-page link is
                    #broken, and leaves a record behind that then stands in the way of the numbers
                    job.doing = "reading the page numbers in its filenames ..."
                    print("{0}: reading the page numbers in its filenames ...".format(comic.name), flush=True)
                    trouble = numbering_trouble(comic.folder, cache)
                    if trouble:
                        trouble["comic"] = comic.name
                        trouble["every"] = every
                        job.decide = trouble
                        print("  they cannot say which page is which: {0}. Nothing was walked or changed; the "
                              "comic's editor says what can be done about it.".format(trouble["why"]), flush=True)
                        return USAGE
                    print("  every file carries its page number, so it is cut from those without walking",
                          flush=True)
            elif walk:
                #nothing records which page is which yet, so the comic is walked once, downloading nothing.
                #a record that stops short is carried on from its last page rather than walked again
                steps.append(["index"])
            else:
                steps.append(["align"])
            if every:
                steps.append(cut_step(every))
            else:
                steps.append(["chapters", "--archive", listing, "--save"] if listing
                             else ["chapters", "--urls", "--save"])
            if (comic.metadata.get("settings") or {}).get("cbz") is not False:
                steps.append(["pack", "--replace"])
            for step in steps:
                if job.cancel.is_set():
                    break
                print("{0}: {1} ...".format(comic.name, step[0]), flush=True)
                job.doing = "{0} ...".format(step[0])
                #read as it arrives, not all at the end: walking a comic of thousands of pages takes the
                #best part of an hour, and held back until it finished it looked like nothing was happening
                job.process = subprocess.Popen(
                    [sys.executable, script, step[0], comic.folder, "--root", args.root] + step[1:],
                    stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace",
                    env=dict(os.environ, PYTHONUNBUFFERED="1"), **own_group())
                for line in job.process.stdout:
                    print("  " + line.rstrip(), flush=True)
                    if line.strip():
                        job.doing = "{0}: {1}".format(step[0], line.strip())
                code = job.process.wait()
                if job.cancel.is_set():
                    break
                if code != 0:
                    print("{0}: {1} stopped there. The pages are untouched.".format(comic.name, step[0]),
                          flush=True)
                    return code
            if job.cancel.is_set():
                #a walk stopped part way keeps every page it recorded, and the next one carries on from there
                print("{0}: stopped. The pages are untouched, and working the chapters out again carries on "
                      "from where it got to.".format(comic.name), flush=True)
                return stopped_code
            return 0

        return self.submit(Job("chapters", chapters_label(comic.name), work))

    def submit_add(self, entries, options):
        comics, listings, cuts = [], {}, {}
        for folder, cbz_path, url, listing in entries:
            settings = {
                "url": url,
                "output": folder,
                "cbz_path": cbz_path,
                "increment": options["increment"],
                "prefix": options["prefix"],
                "javascript": options["javascript"],
                "waittime": options["waittime"],
                #one switch: whether this comic keeps archives at all. a comic with chapters keeps one
                #per chapter instead of one of the lot, which mirror_base leaves to chapters.py
                "cbz": options["cbz"],
                "direction_check": options["direction_check"],
            }
            comic = Comic(os.path.join(self.args.root, *folder.split("/")), {}, self.args.root)
            comic.argv = settings_to_argv(settings)
            if options["prime"]:
                comic.argv.insert(0, "--prime")
            if listing or options.get("every"):
                #a comic that is going to be split into chapters records which page is which as it is
                #scraped, so it never has to be walked afterwards. a row's own chapter list wins over
                #cutting by size, since a comic's chapters come from one or the other
                comic.argv.insert(0, "--keep-index")
                if listing:
                    listings[comic.name] = listing
                else:
                    cuts[comic.name] = options["every"]
            comics.append(comic)

        def work(job):
            chosen = with_config(self.args)
            chosen.cancel = job.cancel
            #a comic with a chapter list, or one to be cut by size, is told so before it is scraped, not
            #after: a scrape that does not know builds the single archive it will never want, and then
            #something has to go and delete it
            for comic in comics:
                if listings.get(comic.name) or cuts.get(comic.name):
                    remember_chapters(comic, listings.get(comic.name), cuts.get(comic.name), make_folder=True)
            #a new comic can be thousands of pages, so only priming keeps the usual limit. a stalled page
            #still ends on its own through mirror_base's page timeout, and anything else can be stopped here
            if not options["prime"]:
                chosen.timeout = 0
            job.comics = comics
            code = run_batch(comics, comics, chosen, "Priming" if options["prime"] else "Scraping")
            for comic in comics:
                listing, every = listings.get(comic.name), cuts.get(comic.name)
                if not (listing or every):
                    continue
                if holds_nothing(comic.folder):
                    #a comic that saved nothing leaves nothing behind but the note we just wrote, which
                    #would otherwise make the folder look like a comic that is already in the library
                    try:
                        os.remove(os.path.join(comic.folder, METADATA_FILE))
                        os.rmdir(comic.folder)
                    except OSError:
                        pass
                    continue
                #however the scrape ended, short of being stopped by hand, as an update packs: a first scrape
                #of hundreds of pages that failed on its last one left every page before it unpacked, and an
                #update finding nothing new never came back to them
                if comic.stopped:
                    continue
                #a primed comic has one page and no chapters to find yet, so where they come from is written
                #down and the chapters are worked out by the update that fetches the rest
                remember_chapters(comic, listing, every)
                if not options["prime"]:
                    split_into_chapters(comic, listing, chosen, options["cbz"], every)
            return code

        verb = "Prime" if options["prime"] else "Scrape"
        label = "{0} {1}".format(verb, comics[0].name if len(comics) == 1 else "{0} new comics".format(len(comics)))
        return self.submit(Job("add", label, work))

    def submit_plugin_add(self, plugin, entries, keep_archives):
        #comics another program scrapes, through a plugin: each one's metadata written first, since that
        #program knows nothing of it, and then each run the way an update runs it. entries are (folder,
        #archive, the plugin's settings for it)
        comics = []
        for folder, cbz_path, values in entries:
            settings = plugins.comic_settings(plugin, values, folder, cbz_path, keep_archives)
            comic = Comic(os.path.join(self.args.root, *folder.split("/")), {"settings": settings}, self.args.root)
            comic.argv = [comic.name]
            comic.start = (values, folder, cbz_path)
            comics.append(comic)

        def work(job):
            chosen = with_config(self.args)
            chosen.cancel = job.cancel
            #a new comic can be long, as with any added: it runs until it is done, and can be stopped here
            chosen.timeout = 0
            for comic in comics:
                values, folder, cbz_path = comic.start
                try:
                    comic.metadata = plugins.start_comic(comic.folder, plugin, values, folder, cbz_path,
                                                         keep_archives)
                except (plugins.PluginError, OSError) as error:
                    comic.skipped = str(error)
            job.comics = [comic for comic in comics if not comic.skipped]
            code = run_batch(comics, job.comics, chosen, "Scraping")
            for comic in job.comics:
                #a comic that took nothing in leaves only the metadata just written, which would make the
                #folder look like a comic already in the library and refuse it being added again
                if not comic.ok and holds_nothing(comic.folder):
                    try:
                        os.remove(os.path.join(comic.folder, METADATA_FILE))
                        os.rmdir(comic.folder)
                    except OSError:
                        pass
            return code

        label = "Scrape {0} with {1}".format(
            comics[0].name if len(comics) == 1 else "{0} new comics".format(len(comics)), plugin.title)
        return self.submit(Job("add", label, work))


    def submit_plugin(self, action, target, ref=None):
        #a plugin installed from its repository, updated from it, or removed: in the queue, so a plugin is
        #never pulled or deleted out from under a comic its program is scraping. what git and pip say goes
        #to the log, and the page lists the plugins again once it is done
        def say(line):
            print(line, flush=True)
            if line.strip():
                job.doing = line.strip()

        def work(job):
            try:
                if action == "install":
                    name = pluginfetch.install(target, ref, say)
                    job.outcome = "installed as {0}".format(name)
                elif action == "update":
                    job.outcome = "updated" if pluginfetch.update(target, say) else "already up to date"
                else:
                    args = with_config(self.args)
                    in_use = [comic.name for comic in find_comics(args.root, args.max_depth)
                              if (comic.metadata.get("settings") or {}).get("scraper") == target]
                    pluginfetch.remove(target, in_use, say)
                    job.outcome = "removed"
            except (pluginfetch.FetchError, plugins.PluginError, OSError) as error:
                job.error = str(error)
                print("ERROR: {0}: {1}".format(job.label, error), flush=True)
                return 1
            return 0

        label = {"install": "Install plugin from {0}", "update": "Update plugin {0}",
                 "remove": "Remove plugin {0}"}[action].format(target)
        job = Job("plugin", label, work)
        return self.submit(job)

    def submit_place(self, chosen):
        #an upload put into the library: in the queue like everything else, so it never unpacks into a folder
        #a scrape is writing to, or replaces a comic part way through being updated

        def every_pages(folder, every):
            remember_chapters(Comic(folder, {}, self.args.root), None, every)

        def work(job):
            try:
                job.outcome = place(chosen, with_config(self.args), every_pages, job.cancel)
            except (Refused, OSError, zipfile.BadZipFile) as error:
                job.error = str(error)
                print("ERROR: {0}: {1}".format(job.label, error), flush=True)
                #offered again, so it can be tried another way rather than uploaded afresh
                mark_queued(self.args.root, chosen["id"], False)
                return 1
            print("{0}: {1}".format(job.label, job.outcome), flush=True)
            return 0

        mark_queued(self.args.root, chosen["id"], True)
        return self.submit(Job("upload", "Upload {0}".format(chosen["pages_at"]), work))

    def submit_move(self, name, into, rename=None):
        #a comic moved to another folder or given another name: in the queue, so it is never renamed out from
        #under a scrape. it is looked up and planned again when its turn comes, since the library may have
        #changed while it waited
        def work(job):
            args = with_config(self.args)
            comic = find_comic(args, name)
            try:
                if comic is None:
                    raise moving.Refused("there is no comic named {0} any more".format(name))
                planned = moving.plan(comic.folder, args.root, into, args.max_depth, rename)
                for line in moving.carry_out(planned):
                    print("{0}: {1}".format(name, line), flush=True)
            except (moving.Refused, OSError, ValueError) as error:
                job.error = str(error)
                print("ERROR: {0}: {1}".format(job.label, error), flush=True)
                return 1
            job.outcome = "now {0}".format(planned["to"])
            print("{0}: {1}".format(job.label, job.outcome), flush=True)
            if planned["retell"]:
                #its archives still say the old name inside, which is what a reader goes by. a job of its own,
                #so one that fails leaves a comic renamed, not a rename that looks to have failed
                self.submit_comicinfo(planned["to"])
            return 0

        return self.submit(Job("move", move_label(name), work))

    def submit_comicinfo(self, name):
        #every archive of a comic brought up to what its metadata says it is: its one archive, or each chapter's,
        #a ComicInfo put on the end of each that says anything new. through chapters.py, so the page and the
        #command line write the same; in the queue, so no scrape is appending to an archive while it does
        def work(job):
            args = with_config(self.args)
            comic = find_comic(args, name)
            if comic is None:
                job.error = "there is no comic named {0} any more".format(name)
                print("ERROR: {0}: {1}".format(job.label, job.error), flush=True)
                return 1
            script = os.path.join(os.path.dirname(os.path.abspath(args.script)), "chapters.py")
            job.process = subprocess.Popen(
                [sys.executable, script, "comicinfo", comic.folder, "--root", args.root],
                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace",
                env=dict(os.environ, PYTHONUNBUFFERED="1"), **own_group())
            told = 0
            for line in job.process.stdout:
                print("  " + line.rstrip(), flush=True)
                if line.strip():
                    job.doing = line.strip()
                #what the single archive and the chapter archives each say once written
                found = re.search(r"ComicInfo written\.$|ComicInfo written in (\d+) of", line)
                if found:
                    told += int(found.group(1) or 1)
            code = job.process.wait()
            if job.cancel.is_set():
                return stopped_code
            job.outcome = ("{0} archive(s) brought up to date".format(told) if told
                           else "every archive already said it") if code == 0 else None
            if code != 0:
                job.error = "chapters.py comicinfo stopped with exit code {0}; its output is in the log".format(code)
            return code

        return self.submit(Job("comicinfo", comicinfo_label(name), work))

    def submit_rewind(self, name, given):
        #a comic taken back to an earlier page: in the queue, so no scrape is adding pages while they are taken
        #off. through chapters.py, so the page and the command line go back the same way; planned again when
        #its turn comes, since an update queued ahead of it may have saved more
        def work(job):
            args = with_config(self.args)
            comic = find_comic(args, name)
            if comic is None:
                job.error = "there is no comic named {0} any more".format(name)
                print("ERROR: {0}: {1}".format(job.label, job.error), flush=True)
                return 1
            command, problem = rewind_command(args, comic, given)
            if problem:
                job.error = problem
                return USAGE
            job.process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                                           errors="replace", env=dict(os.environ, PYTHONUNBUFFERED="1"),
                                           **own_group())
            said = []
            for line in job.process.stdout:
                print("  " + line.rstrip(), flush=True)
                if line.strip():
                    job.doing = line.strip()
                    said.append(line.strip())
            code = job.process.wait()
            if code == 0:
                job.outcome = next((line[len("Done: "):] for line in said
                                    if line.startswith("Done: the next update starts")), "went back")
            else:
                errors = [line for line in said if line.startswith("ERROR")]
                job.error = errors[0][len("ERROR: "):] if errors else "chapters.py rewind stopped with exit code {0}; its output " \
                                                     "is in the log".format(code)
            return code

        return self.submit(Job("rewind", rewind_label(name), work))

    def submit_walk(self, name):
        #a comic's record of which page is which made again from its first page: the old one set aside, the comic
        #walked downloading nothing, and lined up. for a record nothing else can put right - one begun part way,
        #or one a scrape folded several pictures of an address into one line of - since a walk only ever adds
        #to the end. in the queue, so no scrape adds to the record while it is being made again
        def work(job):
            args = with_config(self.args)
            comic = find_comic(args, name)
            if comic is None:
                job.error = "there is no comic named {0} any more".format(name)
                print("ERROR: {0}: {1}".format(job.label, job.error), flush=True)
                return 1
            script = os.path.join(os.path.dirname(os.path.abspath(args.script)), "chapters.py")
            job.process = subprocess.Popen(
                [sys.executable, script, "index", comic.folder, "--root", args.root, "--restart"],
                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace",
                env=dict(os.environ, PYTHONUNBUFFERED="1"), **own_group())
            said = []
            for line in job.process.stdout:
                print("  " + line.rstrip(), flush=True)
                if line.strip():
                    job.doing = line.strip()
                    said.append(line.strip())
            code = job.process.wait()
            if job.cancel.is_set():
                print("{0}: stopped. The old record is kept aside, and walking again carries on from where this "
                      "got to.".format(name), flush=True)
                return stopped_code
            walked = next((line.split(",")[0] for line in reversed(said) if " pages walked" in line), None)
            if code in (0, 1) and walked:
                #1 is lined up but not settled, which is an answer: the Pages dialog says what stands in the way
                job.outcome = "{0}; {1}".format(walked, "settled" if code == 0 else "not settled yet")
                return 0
            errors = [line for line in said if line.startswith("ERROR")]
            job.error = errors[0][len("ERROR: "):] if errors else \
                "chapters.py index stopped with exit code {0}; its output is in the log".format(code)
            return code or 1

        return self.submit(Job("walk", walk_label(name), work))

    def submit_number(self, name):
        #a comic saved without page numbers given them: lined up afresh, since pages may have come since, its
        #files renamed, and its archives written again under the new names. in the queue, so no scrape is
        #saving a page while they are renamed
        def work(job):
            args = with_config(self.args)
            comic = find_comic(args, name)
            if comic is None:
                job.error = "there is no comic named {0} any more".format(name)
                print("ERROR: {0}: {1}".format(job.label, job.error), flush=True)
                return 1
            script = os.path.join(os.path.dirname(os.path.abspath(args.script)), "chapters.py")

            def run(step, stoppable=True):
                print("{0}: {1} ...".format(name, step[0]), flush=True)
                process = subprocess.Popen([sys.executable, script, step[0], comic.folder, "--root", args.root]
                                           + step[1:], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                                           errors="replace", env=dict(os.environ, PYTHONUNBUFFERED="1"), **own_group())
                #renaming is over in moments, and killed part way leaves files under names that are no page's
                job.process = process if stoppable else None
                said = []
                for line in process.stdout:
                    print("  " + line.rstrip(), flush=True)
                    if line.strip():
                        job.doing = "{0}: {1}".format(step[0], line.strip())
                        said.append(line.strip())
                return process.wait(), said

            #not settling is an answer too: names in no order never do, and renumber has the record to go by
            run(["align"])
            if job.cancel.is_set():
                return stopped_code
            code, said = run(["renumber"], stoppable=False)
            if code != 0:
                errors = [line for line in said if line.startswith("ERROR")]
                job.error = errors[0][len("ERROR: "):] if errors else \
                    "chapters.py renumber stopped with exit code {0}; its output is in the log".format(code)
                return code
            step = archive_step(comic, args)
            if step:
                code = stopped_code if job.cancel.is_set() else run(step)[0]
                if code != 0 or job.cancel.is_set():
                    job.error = "the files are numbered, but the archive still has the old names; press Number the " \
                                "files again to write it"
                    return code or stopped_code
            renamed = next((line.split(" ")[0] for line in said if line.endswith("file(s) renamed.")), None)
            job.outcome = "{0} file(s) numbered".format(renamed) if renamed else "every file was numbered already"
            return 0

        return self.submit(Job("number", number_label(name), work))


#a comic to have a chapter at each of its addresses, given where a size to cut at would go: either is the
#one way the comic is cut, so the add and chapterize jobs carry them in one slot and only the steps differ
EACH_ADDRESS = "address"


def cut_step(every):
    #the chapters.py step that cuts a comic the way the slot says
    if every == EACH_ADDRESS:
        return ["chapters", "--each-address", "--save"]
    return ["chapters", "--every", str(every), "--save"]


def archive_step(comic, args):
    #the chapters.py step that writes a comic's archives again after its files were renamed, or None for a
    #comic that keeps none
    settings = comic.metadata.get("settings") or {}
    if settings.get("cbz") is False:
        return None
    if (comic.metadata.get("chapters") or {}).get("list"):
        return ["pack"]
    archive = cbz.resolved(settings.get("cbz_path"), comic.folder, args.root) or cbz.default_path(comic.folder)
    return ["repack", "--cbz", archive] if os.path.isfile(archive) else None


def remember_chapters(comic, listing, every=None, make_folder=False):
    #so a later run knows where this comic's chapters are listed, or how many pages go in each part,
    #whoever starts it
    path = os.path.join(comic.folder, METADATA_FILE)
    try:
        with open(path, "r", encoding="utf-8") as f:
            metadata = json.load(f)
    except (OSError, ValueError):
        if not make_folder:
            return
        #nothing there yet: the comic is about to be scraped for the first time
        os.makedirs(comic.folder, exist_ok=True)
        metadata = {}
    block = metadata.setdefault("chapters", {})
    if listing:
        if block.get("source_url") == listing:
            return
        block["source"] = "archive"
        block["source_url"] = listing
        said = "chapters will be read from {0}".format(listing)
    elif every == EACH_ADDRESS:
        if block.get("each_address"):
            return
        block["source"], block["each_address"] = "address", True
        said = "will have a chapter for each of its addresses"
    else:
        if block.get("every") == every:
            return
        #the same shape the edit form writes, so a comic cut from the start and one set to be cut later
        #are one kind of comic to everything that reads it
        block["source"], block["every"] = "every", every
        said = "will be cut into parts of {0} pages".format(every)
    block.setdefault("list", [])
    write_json(path, metadata)
    print("  {0}: {1}".format(comic.name, said), flush=True)


def split_into_chapters(comic, listing, args, keeps_archives=True, every=None):
    #a new comic that was given a chapter list, or a size to cut it at: line up what was just saved, work
    #the chapters out, and write one archive per chapter. every step says what it did, and none of them
    #touches the pages themselves.
    script = os.path.join(os.path.dirname(os.path.abspath(args.script)), "chapters.py")
    if not os.path.exists(script):
        return
    #a comic added from part way in keeps no index, since one begun there would number its pages wrong.
    #cut by size, its numbered filenames say which page is which instead, and there is nothing to line up
    steps = ([["align"]] if not every or every == EACH_ADDRESS or os.path.exists(index_path(comic.folder, args.root))
             else [])
    steps.append(cut_step(every) if every else ["chapters", "--archive", listing, "--save"])
    #--replace because a comic kept in chapters keeps no single archive: the one the scrape just built
    #is given up as soon as every page is checked to be in a chapter
    if keeps_archives:
        steps.append(["pack", "--replace"])
    #each step said as it starts and how long it took, and what it is saying shown under Running now as it
    #goes, the way an update's chapter steps are: a comic of thousands of pages packs for minutes, and run
    #silently until each step was over, it looked like the job had hung. its output goes in the scrape's log
    started = time.time()
    if comic.log is not None:
        comic.log.reopen()
    try:
        for step in steps:
            done = chapter_step(comic, args, [sys.executable, script, step[0], comic.folder, "--root", args.root]
                                + step[1:], step[0])
            said = (done.stdout or "").strip().splitlines()
            print("  {0}: {1}".format(step[0], said[-1][:120] if said else "exit {0}".format(done.returncode)),
                  flush=True)
            if done.returncode != 0:
                print("  {0} stopped there, so its chapters were not written. The pages are saved either "
                      "way.".format(comic.name), flush=True)
                return
    finally:
        comic.doing = None
        if comic.log is not None:
            comic.log.close("chapters worked out in {0:.0f}s".format(time.time() - started))
