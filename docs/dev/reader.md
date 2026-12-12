# The reader

`reader/` is its own program with its own image, dependencies and tests, sharing only `comiclib` -
imported, never copied, so it cannot disagree with the scraper about which page comes next.
`comicreader/` is a FastAPI server (`sources`: an archive or loose folder as a page list, kept from its
last good reading while the scraper appends to it; `library`: every comic as one stream of pages across
its chapter archives, and where the reader is up to by `page_key`, not by number; `store`: sqlite in its
data folder; `app`: the routes). `web/` is TypeScript built by Vite inside the image (the scraper's
`web_page/` stays build-free); the arithmetic - spreads, taps, keys, shelves - is in `layout.ts` and
`shelves.ts` so Vitest can test it without a browser. It mounts the library read-write, for covers chosen in it
and saved on the shelf, and for `editing`: what a comic is said to be - a scraped comic's metadata `info` and
its archives' ComicInfo, an archive from elsewhere's own ComicInfo - one comic at a time or a whole folder or
series (`describe_many`, `edit_many`: only the fields changed, every comic checked quiet before any is
written). Nothing else of the library is written.

The theme (`theme.ts`) is the one setting kept in the browser, not the server, so each device keeps its own;
`public/theme.js` repeats the few lines that read it, loaded from `<head>` so a chosen theme is there before the
first paint. The two share the `zcm-theme` key.

`comicreader/window.py` (`python -m comicreader.window`) is the reader as an app of its own, in a pywebview
window of the system's web engine (WebView2, WebKitGTK); `pywebview` is in `requirements-desktop.txt`, never
the image's. Local mode starts the same `create_app` on 127.0.0.1 at a free port and opens the window on it;
remote mode opens a reader running elsewhere; `--no-window` is the server alone on 127.0.0.1. Its settings
(`settings.json` in the platform's config folder) are chosen on a built-in page, opened first while they are
incomplete and by Ctrl+, after. The reader's page is the same as in a browser: what the app adds - the Ctrl+,
key, a script's `window.open` sent on (WebKitGTK leaves it unhandled), flash given to a native player where
32-bit WebKit cannot run Ruffle - it adds from outside. pywebview is imported only when a window is made.

The one thing the page has for the app alone is a page's right-click menu (`pagemenu.ts`), drawn only where
pywebview is, since its window turns the engine's own menu off. What a page served over http may not do is done by
`comicreader/handoff.py`, through the window's `js_api`: a picture on the clipboard as its file, and a still one's
pixels too (a moving picture's never, or a paste could take one frame of it), and a page given to a program named in
the settings' `send_to`. The page says only which comic and page; the address, the file and the command are worked
out on the app's side, so a reader running elsewhere never says what this machine runs. On Linux a copy is answered
by the app itself, so it goes when the app closes; every clipboard kind has to be offered in one call, since on
Wayland each call replaces the offer before.

Its suite runs apart: `cd reader && python -m pytest` (offline, a couple of seconds; `reader/pytest.ini`
makes it its own root) and `npm test` in `reader/web`. `tests/test_contract.py` there checks what it
relies on comiclib for, so **run it after any comiclib change**. Build with
`docker build -f reader/Dockerfile -t zcm-reader:local .` from the repo root.
