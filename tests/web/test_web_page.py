#the web page's own handling, in a real browser: a pasted list filling the add table, the settings dialog
#opening and closing, and the element path lists reordered by button and by drag without jumping about.
import json
import time

import pytest

from conftest import console_errors, open_page, wait_until

pytestmark = [pytest.mark.browser, pytest.mark.slow]

#the shape a reader keeps their list in: folder | archive | address, one comic a line
PASTE = ("ComicName | ComicName/ComicName.cbz | https://example.com/comic\n"
         "ComicSeries/ComicA | ComicSeries/ComicA.cbz | https://example.com/series/comic_a\n"
         "ComicSeries/ComicB | ComicSeries/ComicB.cbz | https://example.com/series/comic_b")


@pytest.fixture
def page(web, browser):
    started = web()
    browser.set_window_size(1350, 1000)
    open_page(browser, started.base + "/")
    return started


def test_a_pasted_list_fills_the_add_table(page, browser):
    browser.execute_script("""
      const cell = document.querySelector('[data-add-field="folder"]');
      const data = new DataTransfer();
      data.setData('text/plain', arguments[0]);
      cell.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    """, PASTE)
    time.sleep(0.6)
    rows = browser.execute_script("return addRows")
    assert len(rows) == 3, rows
    assert rows[0]["folder"] == "ComicName" and rows[0]["cbz"] == "ComicName/ComicName.cbz", rows[0]
    assert rows[2]["url"] == "https://example.com/series/comic_b", rows[2]


def test_the_colours_chosen_in_the_settings_hold_on_this_device(page, browser):
    #dark chosen over a light device has to reach the select's own list too, which once kept the device's
    #colours and showed light text on a light list; and the choice is back before the page draws on reload
    script = browser.execute_script
    choose = "const s = document.getElementById('theme'); s.value = arguments[0]; s.dispatchEvent(new Event('change'))"
    looks = ("const root = getComputedStyle(document.documentElement);"
             "return [document.documentElement.dataset.theme || null, root.colorScheme.trim(),"
             " root.getPropertyValue('--bg').trim(), getComputedStyle(document.querySelector('option')).backgroundColor]")
    try:
        script("openSettings('colours')")
        script(choose, "dark")
        theme, scheme, bg, option = script(looks)
        assert (theme, scheme, bg) == ("dark", "dark", "#161615"), (theme, scheme, bg)
        assert option == "rgb(31, 31, 29)", option
        open_page(browser, page.base + "/")
        assert script("return [document.documentElement.dataset.theme, document.getElementById('theme').value]") \
            == ["dark", "dark"]
        script(choose, "light")
        assert script(looks)[:2] == ["light", "light"]
        script(choose, "system")
        assert script(looks)[0] is None
        assert script("return localStorage.getItem('zcm-updater-theme')") is None
    finally:
        #the browser's profile is kept for later tests, which expect the device's own colours
        script("localStorage.removeItem('zcm-updater-theme')")


def test_add_comics_keeps_its_ticks_as_the_defaults_and_nothing_else(config, page, browser):
    #the server writes only what it is sent, so keeping the defaults sends the other settings back as they were
    #read, not as half typed in the dialog; and the dialog's Save, which no longer shows them, keeps them as kept
    script = browser.execute_script
    on_disk = lambda: json.loads((config / "ComicScraper.json").read_text(encoding="utf-8"))
    script("openSettings('running')")
    wait_until(lambda: script("return !document.getElementById('cfg-save').disabled"), why="the settings were never read")
    script("document.getElementById('c-max_depth').value = '5'; document.getElementById('cfg-save').click()")
    wait_until(lambda: "Saved" in script("return document.getElementById('cfg-msg').textContent"), why="never saved")
    script("document.getElementById('c-timeout').value = '99'; document.getElementById('set-close').click()")

    script("for (const [id, on] of [['prefix', true], ['cbz', false], ['direction', false]]) "
           "document.getElementById(id).checked = on;"
           "document.getElementById('increment').value = '3'; document.getElementById('add-keep').click()")
    wait_until(lambda: "Kept" in script("return document.getElementById('add-msg').textContent"), why="never kept")
    kept = on_disk()
    assert kept["max_depth"] == 5 and kept["timeout"] != 99, kept
    assert {key: kept["add_defaults"][key] for key in ("prefix", "cbz", "direction_check", "increment")} == \
        {"prefix": True, "cbz": False, "direction_check": False, "increment": 3}, kept["add_defaults"]

    script("openSettings('running')")
    wait_until(lambda: script("return document.getElementById('settings').open"))
    script("document.getElementById('c-jobs').value = '2'; document.getElementById('cfg-save').click()")
    wait_until(lambda: on_disk()["jobs"] == 2, why="the second save never landed")
    assert on_disk()["add_defaults"] == kept["add_defaults"]


def test_the_element_lists_reorder_by_button_and_by_drag(page, browser):
    #the settings dialog opens and closes on the way, as it did when these were only looked at
    browser.execute_script("document.getElementById('open-settings').click()")
    time.sleep(0.3)
    browser.execute_script("document.getElementById('set-close').click()")

    browser.execute_script("document.getElementById('open-elements').click()")
    #the lists arrive by fetch once the dialog opens
    wait_until(lambda: browser.execute_script("return typeof paths !== 'undefined' && paths.image "
                                              "&& paths.image.length && document.querySelectorAll("
                                              "'[data-list=\"image\"] [data-move=\"up\"]').length"),
               why="the element lists never arrived")
    #the links back to the first page are a list of their own, drawn like the other two
    assert browser.execute_script("return document.querySelectorAll('[data-list=\"first\"] .ep').length "
                                  "=== paths.first.length && paths.first.length > 0"), "no first page list"
    #a row well down the list, so moving it happens somewhere a re-render could scroll away from
    at = browser.execute_script("return Math.min(8, paths.image.length - 1)")
    assert at >= 1, "the image list is too short to move a row up"
    browser.execute_script("document.querySelector('[data-list=\"image\"]').scrollTop = 200")
    time.sleep(0.4)
    before = browser.execute_script(
        "return [document.querySelector('[data-list=\"image\"]').scrollTop, paths.image[arguments[0]].xpath]", at)
    browser.execute_script(
        "document.querySelectorAll('[data-list=\"image\"] [data-move=\"up\"]')[arguments[0]].click()", at)
    time.sleep(0.4)
    after = browser.execute_script(
        "return [document.querySelector('[data-list=\"image\"]').scrollTop, paths.image[arguments[0] - 1].xpath]", at)
    assert before[1] == after[1], "moving a row up did not move it: {0} {1}".format(before, after)
    assert abs(before[0] - after[0]) < 5, "the list scrolled back ({0} -> {1})".format(before[0], after[0])

    #and a drag, from one row onto another
    dragged = browser.execute_script("""
      const list = document.querySelector('[data-list="next"]');
      const rows = list.querySelectorAll('.ep');
      const from = rows[0], onto = rows[3];
      const was = paths.next[0].xpath;
      const data = new DataTransfer();
      from.dispatchEvent(new DragEvent('dragstart', { dataTransfer: data, bubbles: true }));
      onto.dispatchEvent(new DragEvent('dragover', { dataTransfer: data, bubbles: true, cancelable: true }));
      onto.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
      return [was, paths.next[3].xpath];
    """)
    assert dragged[0] == dragged[1], "the dragged row did not land where it was dropped: {0}".format(dragged)

    browser.set_window_size(430, 1200)
    open_page(browser, page.base + "/")
    time.sleep(1)
    errors = console_errors(browser)
    assert not errors, errors
