import json
import shutil
import tempfile
import time
import unittest
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from form_config import load_form_config


ROOT = Path(__file__).resolve().parent
FORM_ID, FORM_BASE_URL = load_form_config()
FORM_URL = f"{FORM_BASE_URL}?hl=id"
RECEIPT_URL = FORM_URL.replace("viewform?hl=id", "formResponse")
AGAIN_URL = f"https://docs.google.com/forms/u/1/d/e/{FORM_ID}/viewform?usp=form_confirm&authuser=1"
ACCOUNT = "uji@example.com"
SCHEMA = {
    "name": "Template uji browser",
    "collect_email": True,
    "require_exact_question_count": True,
    "fields": [
        {
            "key": "order_id", "label": "Order ID", "question": "Order ID",
            "headers": ["Order ID"], "control": "text",
            "value_type": "identifier", "required": True,
        },
        {
            "key": "item_name", "label": "Item name", "question": "Item name",
            "headers": ["Item name"], "control": "text",
            "value_type": "text", "required": True,
        },
        {
            "key": "case_id", "label": "Case ID", "question": "Case ID",
            "headers": ["Case ID"], "control": "text",
            "value_type": "identifier", "required": True,
        },
        {
            "key": "person_id", "label": "Person ID",
            "question": "Person ID (Isi dengan 0, jika belum ada)",
            "question_aliases": ["Person ID"], "headers": ["Person ID"],
            "control": "text", "value_type": "identifier", "required": True,
        },
        {
            "key": "unit_id", "label": "Unit ID",
            "question": "Unit ID (Isi dengan 0, jika belum ada)",
            "question_aliases": ["Unit ID"], "headers": ["Unit ID"],
            "control": "text", "value_type": "identifier", "required": True,
        },
        {
            "key": "notes_1", "label": "Notes 1", "question": "Error notes 1",
            "control": "textarea", "value_type": "text", "required": False,
            "fixed_value": "",
        },
        {
            "key": "notes_2", "label": "Notes 2", "question": "Error notes 2",
            "control": "textarea", "value_type": "text", "required": False,
            "fixed_value": "",
        },
        {
            "key": "confirmation", "label": "Confirmation", "question": "Confirmation",
            "control": "checkbox", "value_type": "text", "required": True,
            "fixed_value": "Yes",
        },
        {
            "key": "status_error", "label": "Status",
            "question": "Is there an input error?", "control": "radio",
            "value_type": "text", "required": True, "fixed_value": "No",
        },
    ],
}
ANSWERS = {
    "order_id": "001",
    "item_name": "Item uji",
    "case_id": "CASE-02",
    "person_id": "000123456789123456789",
    "unit_id": "0002",
}
ROW_VALUES = {
    **ANSWERS,
    "status_error": "No",
    "notes_1": "",
    "notes_2": "",
    "confirmation": "Yes",
}


def prepared(rows, *, schema=None, sheet="Uji", range_=None):
    if range_ is None:
        range_ = [rows[0]["row"], rows[-1]["row"]]
    return {
        "version": 3, "sheet": sheet, "range": range_,
        "schema": schema or SCHEMA, "rows": rows,
    }


def receipt_markup(again_url):
    return ('<p>Your response has been recorded.</p>'
            f'<a href="{again_url}">Submit another response</a>')


def question(title, control):
    return f'<div role="listitem"><h3 role="heading" aria-level="3">{title}</h3>{control}</div>'


def audit_entries(logs, stage):
    prefix = f"[gform-autofill] {stage} "
    return [json.loads(line[len(prefix):]) for line in logs if line.startswith(prefix)]


def form_markup(*, delayed_choices=False, hydrate=False, email_selected=False,
                email_label=False, email_lost_clicks=0, email_replace_on_click=False,
                email_keyboard=False, visibility_raf=False, include_email=True):
    delay = 200 if delayed_choices else 0
    disabled = "true" if hydrate else "false"
    checked = "true" if email_selected else "false"
    fields = "".join(question(title, f'<input id="{key}" type="text" required>')
                     for key, title in {
                         "B": "Order ID",
                         "C": "Item name",
                         "D": "Case ID",
                         "E": "Person ID (Isi dengan 0, jika belum ada)",
                         "F": "Unit ID (Isi dengan 0, jika belum ada)",
                     }.items())
    radio = '<div id="no" role="radio" aria-label="No" aria-checked="false" tabindex="0">No</div>'
    confirmation = (
        '<div id="confirm" role="checkbox" aria-label="Yes" '
        'aria-checked="false" tabindex="0">Yes</div>'
    )
    email_control = (
        f'<div id="email" role="checkbox" aria-label="Rekam alamat email" '
        f'aria-checked="{checked}" tabindex="0">Rekam alamat email</div>'
    )
    email_block = (
        f'<label for="email" id="email-label">{email_control}'
        f'<span>Rekam alamat email</span></label>'
        if email_label else email_control
    )
    account_block = (
        f'<div data-user-email-address="{ACCOUNT}">{email_block}</div>'
        if include_email else ""
    )
    return f"""<!doctype html><html lang="id"><body>
      <form method="POST" action="/forms/d/e/{FORM_ID}/formResponse">
        {account_block}
        {fields}
        {question("Is there an input error?", radio)}
        {question("Error notes 1", '<textarea id="note1">isi lama</textarea>')}
        {question("Error notes 2", '<textarea id="note2">isi lama</textarea>')}
        {question("Confirmation", confirmation)}
        <div id="send" role="button" aria-label="Submit" aria-disabled="{disabled}" tabindex="0">Submit</div>
        <div id="submit-alert" role="alert"></div>
      </form>
      <script>
        if ({str(hydrate).lower()}) {{
          setTimeout(() => document.getElementById('send').setAttribute('aria-disabled', 'false'), 450);
        }}
        const form = document.querySelector('form');
        const toggle = (node) => node.setAttribute(
          'aria-checked', String(node.getAttribute('aria-checked') !== 'true'),
        );
        const simulatedVisibility = () =>
          globalThis.__gformSimulatedVisibility ?? document.visibilityState;
        const toggleAfterVisibility = (node) => {{
          const commit = () => {{
            if (simulatedVisibility() !== 'visible') {{
              requestAnimationFrame(commit);
              return;
            }}
            toggle(node);
          }};
          requestAnimationFrame(commit);
        }};
        let lostClicks = {email_lost_clicks if include_email else 0};
        let replacedEmail = false;
        if ({str(bool(include_email and email_label)).lower()}) {{
          document.getElementById('email-label').addEventListener('click', (event) => {{
            if (event.target !== event.currentTarget) return;
            document.getElementById('email').dispatchEvent(
              new MouseEvent('click', {{bubbles: true, detail: 1}}),
            );
          }});
        }}
        if ({str(bool(include_email and email_keyboard)).lower()}) {{
          form.addEventListener('keydown', (event) => {{
            if (event.target.id !== 'email') return;
            if (event.key !== ' ' && event.code !== 'Space') return;
            event.preventDefault();
            toggle(event.target);
          }});
        }}
        form.addEventListener('click', (event) => {{
          const control = event.target.closest('#email, #no, #confirm');
          if (!control) return;
          if (control.id === 'email' && lostClicks > 0) {{
            lostClicks -= 1;
            return;
          }}
          const id = control.id;
          if ({delay}) {{
            control.replaceWith(control.cloneNode(true));
            setTimeout(() => toggle(document.getElementById(id)), {delay});
          }} else if ({str(visibility_raf).lower()}) {{
            toggleAfterVisibility(control);
          }} else {{
            toggle(control);
          }}
          if ({str(bool(include_email and email_replace_on_click)).lower()} && control.id === 'email' && !replacedEmail) {{
            replacedEmail = true;
            const replacement = control.cloneNode(true);
            replacement.setAttribute('aria-checked', 'false');
            control.replaceWith(replacement);
          }}
        }});
        document.getElementById('send').onclick = () => {{
          document.body.dataset.clicked = 'true';
          if (document.body.dataset.hold === 'true') {{
            document.getElementById('submit-alert').textContent = 'Rejected locally: {ACCOUNT}';
            return;
          }}
          if (document.body.dataset.accept === 'navigation') {{
            location.assign('/forms/d/e/{FORM_ID}/formResponse');
            return;
          }}
          history.pushState(null, '', '/forms/d/e/{FORM_ID}/formResponse');
          document.querySelector('form').hidden = true;
          if (document.body.dataset.accept === 'true') {{
            document.querySelector('form').remove();
            const receipt = document.createElement('p');
            receipt.textContent = 'Tanggapan Anda telah direkam.';
            document.body.append(receipt);
          }}
        }};
      </script>
    </body></html>"""


class ExtensionBrowserTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        folder = tempfile.TemporaryDirectory()
        cls.addClassCleanup(folder.cleanup)
        cls.folder = Path(folder.name)
        extension = cls.folder / "extension"
        shutil.copytree(ROOT / "chrome-extension", extension)
        manifest_path = extension / "manifest.json"
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        # Playwright cannot click Chrome's toolbar action. Grant only the synthetic
        # routed page in this test copy; test_extension.mjs checks the real manifest.
        manifest["host_permissions"] = ["https://docs.google.com/*"]
        manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
        playwright = sync_playwright().start()
        cls.addClassCleanup(playwright.stop)
        if not Path(playwright.chromium.executable_path).is_file():
            raise unittest.SkipTest("Chromium Playwright belum terpasang untuk tes browser lokal.")
        cls.context = playwright.chromium.launch_persistent_context(
            str(cls.folder / "profile"),
            channel="chromium",
            headless=True,
            args=[f"--disable-extensions-except={extension}", f"--load-extension={extension}"],
            service_workers="allow",
        )
        cls.addClassCleanup(cls.context.close)
        worker = cls.context.service_workers[0] if cls.context.service_workers else (
            cls.context.wait_for_event("serviceworker", timeout=10000)
        )
        cls.worker = worker
        cls.origin = "/".join(worker.url.split("/")[:3])
        cls.requests = []

        def offline_route(route):
            cls.requests.append((route.request.method, route.request.url))
            if route.request.method == "GET" and route.request.url == FORM_URL:
                route.fulfill(status=200, content_type="text/html", body=form_markup())
            elif route.request.method == "GET" and route.request.url == RECEIPT_URL:
                route.fulfill(status=200, content_type="text/html",
                              body=receipt_markup(FORM_URL))
            else:
                route.abort()

        cls.context.route("https://**/*", offline_route)
        cls.context.route("http://**/*", offline_route)

    def setUp(self):
        self.worker.evaluate("() => chrome.storage.local.clear()")
        self.page = self.context.new_page()
        self.addCleanup(self.page.close)
        self.page.goto(FORM_URL)
        tab = self.worker.evaluate(
            """async (url) => (await chrome.tabs.query({url})).find(tab => tab.url === url).id""",
            FORM_URL,
        )
        self.form_tab_id = tab
        self.panel = self.context.new_page()
        self.addCleanup(self.panel.close)
        self.panel.goto(f"{self.origin}/index.html?tab={tab}")
        expect(self.panel.locator("#status")).to_have_text("Pilih prepared_data.json untuk memulai.")
        fixture = self.folder / "prepared_data.json"
        fixture.write_text(
            json.dumps(prepared([{"row": 2, "values": ROW_VALUES}])), encoding="utf-8",
        )
        self.panel.locator("#file").set_input_files(fixture)

    def test_dry_run_checks_account_and_form_without_filling_or_submitting(self):
        self.panel.get_by_role("button", name="Dry Run").click()
        expect(self.panel.locator("#status")).to_contain_text("Dry Run selesai")
        expect(self.panel.locator("#account")).to_contain_text(ACCOUNT)
        expect(self.panel.locator("#preview-head")).to_contain_text("Order ID")
        expect(self.panel.get_by_role("cell", name=ANSWERS["person_id"])).to_be_visible()
        expect(self.panel.get_by_role("button", name="Start", exact=True)).to_be_disabled()
        expect(self.page.locator("#B")).to_have_value("")
        expect(self.page.locator("body")).not_to_have_attribute("data-clicked", "true")
        self.assertFalse(any(method == "POST" for method, _ in self.requests))

    def test_form_without_email_collection_skips_email_checkbox_and_account(self):
        schema = {**SCHEMA, "collect_email": False}
        state = {"accept": False}

        def form_route(route):
            body = form_markup(include_email=False)
            if state["accept"]:
                body = body.replace("document.body.dataset.accept === 'navigation'", "true")
            route.fulfill(status=200, content_type="text/html", body=body)

        self.page.route(FORM_URL, form_route)
        self.page.reload()
        fixture = prepared([{"row": 2, "values": ROW_VALUES}], schema=schema)
        self.panel.locator("#file").set_input_files({
            "name": "no-email.json", "mimeType": "application/json",
            "buffer": json.dumps(fixture).encode("utf-8"),
        })
        self.panel.get_by_role("button", name="Dry Run").click()
        expect(self.panel.locator("#status")).to_contain_text("Dry Run selesai")
        expect(self.panel.locator("#account")).to_contain_text("Form tidak mewajibkan akun Google")
        self.panel.get_by_role("button", name="Test Auto-fill", exact=True).click(timeout=3000)
        expect(self.panel.locator("#status")).to_contain_text("9/9 field cocok", timeout=12000)
        expect(self.page.locator("#B")).to_have_value(ANSWERS["order_id"])
        expect(self.page.locator("#no")).to_have_attribute("aria-checked", "true")
        expect(self.page.locator("#confirm")).to_have_attribute("aria-checked", "true")

        state["accept"] = True
        self.page.reload()
        self.panel.get_by_role("button", name="Dry Run").click()
        expect(self.panel.locator("#status")).to_contain_text("Dry Run selesai")
        self.panel.locator("#permission").check()
        self.panel.once("dialog", lambda dialog: dialog.accept("KIRIM 1"))
        self.panel.get_by_role("button", name="Start", exact=True).click()
        expect(self.panel.locator("#status")).to_have_text(
            "1 respons terkonfirmasi.", timeout=12000)
        storage = self.worker.evaluate("() => chrome.storage.local.get(null)")
        records = [entry for key, entry in storage.items() if key.startswith("result:")]
        self.assertEqual([entry["status"] for entry in records], ["confirmed"])
        self.assertFalse(any(method == "POST" for method, _ in self.requests))

    def test_test_autofill_fills_and_reports_dom_replacement_without_submit(self):
        self.page.evaluate("""() => {
            document.querySelector('#no').addEventListener('click', (event) => {
                event.stopPropagation();
                const replacement = event.target.cloneNode(true);
                event.target.replaceWith(replacement);
                setTimeout(() => replacement.setAttribute('aria-checked', 'true'), 100);
            }, {once: true});
        }""")
        logs = []
        self.page.on("console", lambda event: logs.append(event.text))
        self.panel.get_by_role("button", name="Dry Run").click()
        expect(self.panel.locator("#status")).to_contain_text("Dry Run selesai")
        self.panel.get_by_role("button", name="Test Auto-fill", exact=True).click(timeout=3000)
        expect(self.panel.locator("#status")).to_contain_text("10/10 field cocok")
        expect(self.page.locator("#B")).to_have_value(ANSWERS["order_id"])
        expect(self.page.locator("#email")).to_have_attribute("aria-checked", "true")
        expect(self.page.locator("#no")).to_have_attribute("aria-checked", "true")
        expect(self.page.locator("#confirm")).to_have_attribute("aria-checked", "true")
        expect(self.page.locator("#note2")).to_have_value("")
        expect(self.page.locator("body")).not_to_have_attribute("data-clicked", "true")
        self.page.locator("#send").click()
        expect(self.page.locator("body")).not_to_have_attribute("data-clicked", "true")
        self.assertEqual(self.page.url, FORM_URL)
        self.panel.get_by_role("button", name="Dry Run").click()
        expect(self.panel.locator("#status")).to_contain_text("Muat ulang tab Google Form")
        expect(self.panel.get_by_role("button", name="Start", exact=True)).to_be_disabled()
        self.assertEqual(self.worker.evaluate("() => chrome.storage.local.get(null)"), {})
        audit = "\n".join(line for line in logs if "[gform-autofill]" in line)
        self.assertIn('"sameControl":false', audit)
        self.assertIn('"ariaChecked":true', audit)
        self.assertNotIn(ACCOUNT, audit)
        self.assertNotIn(ANSWERS["person_id"], audit)
        self.assertFalse(any(method == "POST" for method, _ in self.requests))

    def test_test_autofill_needs_no_submit_control_and_reports_invalid_options(self):
        self.panel.get_by_role("button", name="Dry Run").click()
        expect(self.panel.locator("#status")).to_contain_text("Dry Run selesai")
        self.page.evaluate("""() => {
            document.querySelector('#send').remove();
            document.querySelector('#no').addEventListener('click', (event) => event.stopPropagation());
        }""")
        self.panel.get_by_role("button", name="Test Auto-fill", exact=True).click(timeout=3000)
        expect(self.panel.locator("#status")).to_contain_text("Status (unchecked)", timeout=16000)
        expect(self.page.locator("#C")).to_have_value(ANSWERS["item_name"])
        expect(self.page.locator("#confirm")).to_have_attribute("aria-checked", "true")
        self.assertEqual(self.worker.evaluate("() => chrome.storage.local.get(null)"), {})
        self.assertFalse(any(method == "POST" for method, _ in self.requests))

    def test_test_autofill_waits_and_reports_when_email_clicks_never_change_state(self):
        # Reproduces the reported pattern: every click is delivered, aria-checked never changes.
        self.page.route(FORM_URL, lambda route: route.fulfill(
            status=200, content_type="text/html",
            body=form_markup(email_label=True, email_lost_clicks=99)))
        self.page.reload()
        logs = []
        self.page.on("console", lambda event: logs.append(event.text))
        self.panel.get_by_role("button", name="Dry Run").click()
        expect(self.panel.locator("#status")).to_contain_text("Dry Run selesai")
        self.panel.get_by_role("button", name="Test Auto-fill", exact=True).click(timeout=3000)
        expect(self.panel.locator("#status")).to_contain_text(
            "Gagal: email Google (unchecked)", timeout=16000)
        expect(self.page.locator("#email")).to_have_attribute("aria-checked", "false")
        results = [entry for entry in audit_entries(logs, "field-result")
                   if entry["field"] == "email Google"]
        self.assertEqual([entry["attempt"] for entry in results], [1, 2, 3])
        self.assertEqual([entry["interaction"] for entry in results],
                         ["control", "label", "keyboard"])
        self.assertTrue(all(entry["interactions"] == 1 for entry in results))
        self.assertTrue(all(entry["ariaCheckedAfter"] is False for entry in results))
        self.assertGreaterEqual(results[0]["elapsedMs"], 2500)
        self.assertEqual(len(results[0]["transitions"]), 1)
        self.assertEqual(results[0]["transitions"][0]["state"], "unchecked")
        clicks = [entry for entry in audit_entries(logs, "option-click")
                  if entry["field"] == "email Google"]
        self.assertEqual([(entry["attempt"], entry["target"], entry.get("forwarded", False))
                          for entry in clicks],
                         [(1, "control", False), (2, "label", False),
                          (2, "control", True), (3, "keyboard", False)])
        self.assertNotIn(ACCOUNT, "\n".join(logs))
        self.assertNotIn(ANSWERS["person_id"], "\n".join(logs))
        self.assertFalse(any(method == "POST" for method, _ in self.requests))
        self.assertEqual(self.worker.evaluate("() => chrome.storage.local.get(null)"), {})
        self.assertFalse(self.page.evaluate("() => document.body.dataset.clicked === 'true'"))

    def test_test_autofill_recovers_when_email_is_replaced_unchecked_after_click(self):
        self.page.route(FORM_URL, lambda route: route.fulfill(
            status=200, content_type="text/html",
            body=form_markup(email_label=True, email_replace_on_click=True)))
        self.page.reload()
        logs = []
        self.page.on("console", lambda event: logs.append(event.text))
        self.panel.get_by_role("button", name="Dry Run").click()
        expect(self.panel.locator("#status")).to_contain_text("Dry Run selesai")
        self.panel.get_by_role("button", name="Test Auto-fill", exact=True).click(timeout=3000)
        expect(self.panel.locator("#status")).to_contain_text("10/10 field cocok", timeout=12000)
        expect(self.page.locator("#email")).to_have_attribute("aria-checked", "true")
        results = [entry for entry in audit_entries(logs, "field-result")
                   if entry["field"] == "email Google"]
        self.assertEqual(results[0]["attempt"], 1)
        self.assertTrue(any(sample["replaced"] for sample in results[0]["transitions"]))
        self.assertTrue(any(entry["attempt"] == 2 and entry["after"] == "matched" for entry in results))
        self.assertFalse(any(method == "POST" for method, _ in self.requests))

    def test_test_autofill_never_toggles_a_selected_option(self):
        self.page.route(FORM_URL, lambda route: route.fulfill(
            status=200, content_type="text/html",
            body=form_markup(email_selected=True)))
        self.page.reload()
        self.page.evaluate("""() => {
            window.clicks = {email: 0, no: 0};
            document.querySelector('#email').addEventListener('click', () => window.clicks.email += 1);
            document.querySelector('#no').addEventListener('click', () => window.clicks.no += 1);
        }""")
        self.panel.get_by_role("button", name="Dry Run").click()
        expect(self.panel.locator("#status")).to_contain_text("Dry Run selesai")
        self.panel.get_by_role("button", name="Test Auto-fill", exact=True).click(timeout=3000)
        expect(self.panel.locator("#status")).to_contain_text("10/10 field cocok")
        expect(self.page.locator("#email")).to_have_attribute("aria-checked", "true")
        expect(self.page.locator("#no")).to_have_attribute("aria-checked", "true")
        expect(self.page.locator("#confirm")).to_have_attribute("aria-checked", "true")
        self.assertEqual(self.page.evaluate("() => window.clicks"), {"email": 0, "no": 1})

    def test_matching_receipt_requires_recorded_confirmation(self):
        result = self.panel.evaluate(
            """async ({id, schema, email, values}) => {
                const {operateForm} = await import('./form.mjs');
                const tabId = Number(new URL(location.href).searchParams.get("tab"));
                const execute = async (mode, account = null) =>
                    (await chrome.scripting.executeScript({
                        target: {tabId}, func: operateForm, args: [id, schema, mode, account, values],
                    }))[0].result;
                const wrong = await execute('submit', 'other@example.com');
                const simulatedClick = await execute('submit', email);
                const withoutMessage = await execute('receipt');
                const [{result: filled}] = await chrome.scripting.executeScript({
                    target: {tabId}, func: () => [
                        document.querySelector('#E').value,
                        document.querySelector('#no').getAttribute('aria-checked'),
                        document.querySelector('#confirm').getAttribute('aria-checked'),
                        document.querySelector('#email').getAttribute('aria-checked'),
                        document.querySelector('#note1').value,
                        document.querySelector('#note2').value,
                    ],
                });
                await chrome.scripting.executeScript({target: {tabId}, func: () => {
                    document.querySelector("form").remove();
                    const receipt = document.createElement('p');
                    receipt.textContent = 'Tanggapan Anda telah direkam.';
                    document.body.append(receipt);
                }});
                return {wrong, simulatedClick, withoutMessage, filled, receipt: await execute('receipt')};
            }""",
            {"id": FORM_ID, "schema": SCHEMA, "email": ACCOUNT, "values": ROW_VALUES},
        )
        self.assertIn("Akun Google berubah", result["wrong"]["error"])
        self.assertEqual(result["simulatedClick"], {"clickObserved": True})
        self.assertIs(result["withoutMessage"], False)
        self.assertIs(result["receipt"], True)
        self.assertEqual(
            result["filled"],
            [ANSWERS["person_id"], "true", "true", "true", "", ""],
        )
        self.assertFalse(any(method == "POST" for method, _ in self.requests))

    def test_approval_and_local_receipt_prevent_repeat_in_new_panel(self):
        self.page.evaluate("document.body.dataset.accept = 'navigation'")
        self.panel.get_by_role("button", name="Dry Run").click()
        expect(self.panel.locator("#status")).to_contain_text("Dry Run selesai")
        self.panel.locator("#permission").check()
        self.panel.once("dialog", lambda dialog: dialog.dismiss())
        self.panel.get_by_role("button", name="Start", exact=True).click()
        expect(self.panel.locator("#status")).to_have_text("Pengiriman dibatalkan.")
        expect(self.page.locator("body")).not_to_have_attribute("data-clicked", "true")
        self.panel.once("dialog", lambda dialog: dialog.accept("KIRIM 1"))
        self.panel.get_by_role("button", name="Start", exact=True).click()
        expect(self.panel.locator("#status")).to_have_text("1 respons terkonfirmasi.")

        new_panel = self.context.new_page()
        self.addCleanup(new_panel.close)
        new_panel.goto(self.panel.url)
        new_panel.locator("#file").set_input_files(self.folder / "prepared_data.json")
        expect(new_panel.locator("#summary")).to_have_text("0 siap, 1 dilewati.")
        expect(new_panel.get_by_role("button", name="Start", exact=True)).to_be_disabled()
        with new_panel.expect_download() as event:
            new_panel.get_by_role("button", name="Ekspor hasil CSV").click()
        csv = Path(event.value.path()).read_text(encoding="utf-8")
        self.assertIn('"2","Uji","confirmed"', csv)
        self.assertNotIn(ANSWERS["person_id"], csv)
        self.assertFalse(any(method == "POST" for method, _ in self.requests))

    def load_two_response_fixture(self, again_url=AGAIN_URL):
        self.page.evaluate("document.body.dataset.accept = 'navigation'")
        self.page.route(RECEIPT_URL, lambda route: route.fulfill(
            status=200, content_type="text/html", body=receipt_markup(again_url),
        ))
        fixture = prepared(
            [{"row": row, "values": {**ROW_VALUES, "case_id": f"CASE-0{row}"}}
             for row in (5, 6)],
            range_=[5, 6],
        )
        self.panel.locator("#file").set_input_files({
            "name": "fixture.json", "mimeType": "application/json",
            "buffer": json.dumps(fixture).encode("utf-8"),
        })

    def test_next_response_uses_receipt_link_and_keeps_the_account_scoped_url(self):
        self.load_two_response_fixture()
        opened = []

        def next_response(route):
            opened.append(route.request.url)
            route.fulfill(status=200, content_type="text/html", body=form_markup().replace(
                "document.body.dataset.accept === 'navigation'", "true",
            ))

        self.page.route(AGAIN_URL, next_response)
        self.page.route(FORM_URL, lambda route: route.fulfill(
            status=200, content_type="text/html",
            body='<div role="dialog"><h2>Login untuk melanjutkan</h2></div>',
        ))
        self.start_approved_fixture(count=2)
        expect(self.panel.locator("#status")).to_have_text("2 respons terkonfirmasi.")
        self.assertEqual(opened, [AGAIN_URL])
        self.assertEqual(self.page.url, RECEIPT_URL)
        self.assertFalse(any(method == "POST" for method, _ in self.requests))

    def test_invalid_receipt_link_pauses_without_opening_alternate_url(self):
        wrong_url = "https://example.invalid/viewform"
        self.load_two_response_fixture(wrong_url)
        requests_before = len(self.requests)
        fallback = []

        def abort_fallback(route):
            fallback.append(route.request.url)
            route.abort()

        self.page.route(FORM_URL, abort_fallback)
        self.start_approved_fixture(count=2)
        expect(self.panel.locator("#status")).to_contain_text("Tautan Submit another response tidak tersedia")
        self.assertEqual(self.page.url, RECEIPT_URL)
        self.assertEqual(fallback, [])
        self.assertFalse(any(url == wrong_url or method == "POST"
                             for method, url in self.requests[requests_before:]))

    def test_login_required_pauses_batch_and_resume_rechecks_same_account(self):
        self.load_two_response_fixture()
        login_prompt = form_markup().replace(
            f'data-user-email-address="{ACCOUNT}"', 'data-user-email-address=""',
        ).replace("</body>", """
          <div role="dialog"><h2>Login untuk melanjutkan</h2>
            <button id="login" type="button" onclick="this.closest('[role=dialog]').remove()">LOGIN</button>
          </div></body>""")
        for url in (FORM_URL, AGAIN_URL):
            self.page.route(url, lambda route: route.fulfill(
                status=200, content_type="text/html", body=login_prompt,
            ))
        self.start_approved_fixture(count=2)
        expect(self.panel.locator("#status")).to_contain_text("Login secara manual di tab Google Form")
        expect(self.page.get_by_role("dialog")).to_be_visible()
        expect(self.page.locator("#B")).to_have_value("")
        before = self.worker.evaluate("() => chrome.storage.local.get(null)")
        records = {item["row"]: item for key, item in before.items() if key.startswith("result:")}
        self.assertEqual(records[5]["status"], "confirmed")
        self.assertEqual(records[6]["status"], "failed_before_submit")

        self.page.get_by_role("button", name="LOGIN").click()
        self.page.locator("[data-user-email-address]").evaluate(
            "(element) => element.setAttribute('data-user-email-address', 'other@example.com')",
        )
        self.panel.get_by_role("button", name="Dry Run").click()
        expect(self.panel.locator("#status")).to_contain_text("Dry Run selesai: 1 siap")
        expect(self.panel.get_by_role("button", name="Resume", exact=True)).to_be_disabled()

        self.page.locator("[data-user-email-address]").evaluate(
            "(element, email) => element.setAttribute('data-user-email-address', email)", ACCOUNT,
        )
        self.page.evaluate("document.body.dataset.accept = 'navigation'")
        self.panel.get_by_role("button", name="Dry Run").click()
        expect(self.panel.locator("#account")).to_contain_text(ACCOUNT)
        self.panel.locator("#permission").check()
        self.panel.once("dialog", lambda dialog: dialog.accept("KIRIM 1"))
        self.panel.get_by_role("button", name="Resume", exact=True).click()
        expect(self.panel.locator("#status")).to_have_text("1 respons terkonfirmasi.")
        after = self.worker.evaluate("() => chrome.storage.local.get(null)")
        confirmed = {item["row"]: item for key, item in after.items() if key.startswith("result:")}
        self.assertEqual(confirmed[5], records[5])
        self.assertEqual(confirmed[6]["status"], "confirmed")
        self.assertFalse(any(method == "POST" for method, _ in self.requests))

    def start_approved_fixture(self, count=1):
        self.panel.get_by_role("button", name="Dry Run").click()
        expect(self.panel.locator("#status")).to_contain_text("Dry Run selesai")
        self.panel.locator("#permission").check()
        self.panel.once("dialog", lambda dialog: dialog.accept(f"KIRIM {count}"))
        self.panel.get_by_role("button", name="Start", exact=True).click()

    def test_required_validation_failure_is_visible_before_any_click(self):
        self.page.evaluate("""() => document.querySelector('#C').addEventListener('input', (event) => {
            event.target.setCustomValidity('Synthetic validation rejection');
        })""")
        logs = []
        self.page.on("console", lambda event: logs.append(event.text))
        self.start_approved_fixture()
        expect(self.panel.locator("#status")).to_contain_text("Validasi sebelum klik gagal: Item name")
        expect(self.page.locator("#C")).to_have_value(ANSWERS["item_name"])
        expect(self.page.locator("body")).not_to_have_attribute("data-clicked", "true")
        self.assertEqual(self.page.url, FORM_URL)
        self.assertTrue(any("blocked-before-click" in log for log in logs))
        self.assertFalse(any(ACCOUNT in log for log in logs))
        storage = self.worker.evaluate("() => chrome.storage.local.get(null)")
        records = [item for key, item in storage.items() if key.startswith("result:")]
        self.assertEqual([record["status"] for record in records], ["failed_before_submit"])
        expect(self.panel.locator("#summary")).to_have_text("1 siap, 0 dilewati.")
        self.assertTrue(any('"field":"Item name","state":"invalid"' in log for log in logs))

    def test_unselected_options_can_be_retried_after_proven_no_submit_click(self):
        self.page.evaluate("""() => {
            window.blockEmail = (event) => {
                if (event.target.closest('#email')) event.stopPropagation();
            };
            document.addEventListener('click', window.blockEmail, true);
            document.querySelector('#email').setAttribute('aria-checked', 'false');
            document.body.dataset.accept = 'true';
        }""")
        self.start_approved_fixture()
        expect(self.panel.locator("#status")).to_contain_text("Validasi sebelum klik gagal: email Google", timeout=16000)
        expect(self.page.locator("body")).not_to_have_attribute("data-clicked", "true")
        expect(self.panel.locator("#pending")).to_be_hidden()
        expect(self.panel.locator("#summary")).to_have_text("1 siap, 0 dilewati.")

        self.page.evaluate("document.removeEventListener('click', window.blockEmail, true)")
        self.panel.get_by_role("button", name="Dry Run").click()
        expect(self.panel.locator("#status")).to_contain_text("Dry Run selesai")
        self.panel.locator("#permission").check()
        self.panel.once("dialog", lambda dialog: dialog.accept("KIRIM 1"))
        self.panel.get_by_role("button", name="Resume", exact=True).click()
        expect(self.panel.locator("#status")).to_have_text("1 respons terkonfirmasi.")
        self.assertFalse(any(method == "POST" for method, _ in self.requests))

    def test_retries_radio_through_its_label_when_first_click_does_not_select(self):
        self.page.evaluate("""() => {
            const radio = document.querySelector('#no');
            const label = document.createElement('label');
            label.htmlFor = radio.id;
            radio.replaceWith(label);
            label.append(radio, document.createTextNode('No'));
            document.addEventListener('click', (event) => {
                if (event.target === radio) event.stopPropagation();
            }, true);
            label.addEventListener('click', (event) => {
                if (event.target === label) {
                    setTimeout(() => radio.setAttribute('aria-checked', 'true'), 100);
                }
            });
            document.body.dataset.accept = 'navigation';
        }""")
        logs = []
        self.page.on("console", lambda event: logs.append(event.text))
        self.start_approved_fixture()
        expect(self.panel.locator("#status")).to_have_text("1 respons terkonfirmasi.", timeout=10000)
        self.assertTrue(any('"field":"Status"' in line and '"interaction":"label"' in line
                            for line in logs if "field-check" in line))
        self.assertTrue(any('"field":"Status"' in line and '"ariaCheckedBefore":false' in line
                            and '"ariaCheckedAfter":true' in line for line in logs))
        self.assertNotIn(ACCOUNT, "\n".join(logs))
        self.assertNotIn(ANSWERS["person_id"], "\n".join(logs))
        self.assertFalse(any(method == "POST" for method, _ in self.requests))

    def test_retries_only_fields_reset_after_initial_fill(self):
        self.page.evaluate("""() => {
            const original = document.querySelector('#D');
            document.querySelector('#no').addEventListener('click', () => {
                const replacement = original.cloneNode(true);
                replacement.value = '';
                original.replaceWith(replacement);
                document.querySelector('#note2').value = 'reset';
            }, {once: true});
            document.body.dataset.accept = 'navigation';
        }""")
        logs = []
        self.page.on("console", lambda event: logs.append(event.text))
        self.start_approved_fixture()
        expect(self.panel.locator("#status")).to_have_text("1 respons terkonfirmasi.")
        retries = [line for line in logs if "field-check" in line and '"attempt":2' in line]
        self.assertTrue(any('"field":"Case ID"' in line for line in retries))
        self.assertTrue(any('"field":"Notes 2"' in line for line in retries))
        self.assertFalse(any('"field":"Order ID"' in line or '"field":"email Google"' in line for line in retries))
        self.assertFalse(any(method == "POST" for method, _ in self.requests))

    def test_dry_run_rejects_two_matching_radios_within_the_same_question(self):
        self.page.locator("#no").evaluate("(control) => control.after(control.cloneNode(true))")
        self.panel.get_by_role("button", name="Dry Run").click()
        expect(self.panel.locator("#status")).to_contain_text("Tidak menemukan satu kontrol untuk Status")
        expect(self.panel.get_by_role("button", name="Start", exact=True)).to_be_disabled()
        expect(self.page.locator("body")).not_to_have_attribute("data-clicked", "true")

    def test_batch_waits_for_delayed_replaced_controls_and_next_form(self):
        loaded = []

        def next_form(route):
            next_response = bool(loaded)
            loaded.append(route.request.url)
            route.fulfill(
                status=200, content_type="text/html",
                body=form_markup(delayed_choices=True, hydrate=next_response,
                                 email_selected=next_response).replace(
                    "document.body.dataset.accept === 'navigation'", "true",
                ),
            )

        self.page.route(FORM_URL, next_form)
        self.page.reload()
        initial_log = []
        self.page.on("console", lambda event: initial_log.append(event.text))
        fixture = prepared([
            {"row": 4, "values": ROW_VALUES},
            {"row": 5, "values": {**ROW_VALUES, "case_id": "CASE-05"}},
        ], range_=[4, 5])
        self.panel.locator("#file").set_input_files({
            "name": "fixture.json", "mimeType": "application/json",
            "buffer": json.dumps(fixture).encode("utf-8"),
        })
        self.panel.get_by_role("button", name="Dry Run").click()
        expect(self.panel.locator("#status")).to_contain_text("Dry Run selesai: 2 siap")
        self.panel.locator("#permission").check()
        self.panel.once("dialog", lambda dialog: dialog.accept("KIRIM 2"))
        self.panel.get_by_role("button", name="Start", exact=True).click()
        expect(self.panel.locator("#status")).to_have_text("2 respons terkonfirmasi.")
        self.assertEqual(loaded, [FORM_URL, FORM_URL])
        storage = self.worker.evaluate("() => chrome.storage.local.get(null)")
        self.assertEqual(sorted((entry["row"], entry["status"]) for key, entry in storage.items()
                                if key.startswith("result:")),
                         [(4, "confirmed"), (5, "confirmed")])
        before = [line for line in initial_log if "[gform-submit] before-click " in line]
        self.assertEqual(len(before), 2)
        self.assertTrue(all('"emailChecked":true' in line and '"optionsChecked":true' in line for line in before))
        self.assertFalse(any(method == "POST" for method, _ in self.requests))

    def test_next_document_can_load_before_its_controls_exist(self):
        loaded = []

        def next_form(route):
            loaded.append(route.request.url)
            markup = form_markup().replace("document.body.dataset.accept === 'navigation'", "true")
            if len(loaded) == 2:
                time.sleep(0.3)  # Delay the synthetic navigation response itself.
                markup = markup.replace("</body>", """<script>
                    const input = document.getElementById('D');
                    const parent = input.parentElement;
                    input.remove();
                    setTimeout(() => parent.append(input), 4200);
                </script></body>""")
            route.fulfill(status=200, content_type="text/html", body=markup)

        self.page.route(FORM_URL, next_form)
        self.page.reload()
        logs = []
        self.panel.on("console", lambda event: logs.append(event.text))
        fixture = prepared(
            [{"row": row, "values": {**ROW_VALUES, "case_id": f"CASE-0{row}"}}
             for row in range(4, 7)],
            range_=[4, 6],
        )
        self.panel.locator("#file").set_input_files({
            "name": "fixture.json", "mimeType": "application/json",
            "buffer": json.dumps(fixture).encode("utf-8"),
        })
        self.panel.get_by_role("button", name="Dry Run").click()
        expect(self.panel.locator("#status")).to_contain_text("Dry Run selesai: 3 siap")
        self.panel.locator("#permission").check()
        self.panel.once("dialog", lambda dialog: dialog.accept("KIRIM 3"))
        self.panel.get_by_role("button", name="Start", exact=True).click()
        expect(self.panel.locator("#status")).to_have_text("3 respons terkonfirmasi.", timeout=12000)
        self.assertEqual(loaded, [FORM_URL] * 3)
        phases = [line.split()[1] for line in logs if '"row":5' in line]
        ordered = ["next-row-start", "navigation-start", "navigation-complete", "content-script-ready",
                   "account-check", "form-controls-check", "form-ready", "submit-start", "receipt-confirmed"]
        self.assertEqual(sorted(phases.index(stage) for stage in ordered),
                         [phases.index(stage) for stage in ordered])
        self.assertTrue(any('"row":5' in line and '"state":"waiting"' in line
                            for line in logs if "form-controls-check" in line))
        self.assertTrue(any('"row":5' in line and '"newDocument":true' in line
                            for line in logs if "content-script-ready" in line))
        self.assertNotIn(ACCOUNT, "\n".join(logs))
        self.assertNotIn(ANSWERS["person_id"], "\n".join(logs))
        self.assertFalse(any(method == "POST" for method, _ in self.requests))

    def test_next_form_timeout_names_disabled_control_without_retrying_submit(self):
        def blocked_next_form(route):
            markup = form_markup().replace('aria-label="Submit" aria-disabled="false"',
                                           'aria-label="Submit" aria-disabled="true"')
            route.fulfill(status=200, content_type="text/html", body=markup)

        self.page.evaluate("document.body.dataset.accept = 'navigation'")
        self.page.route(FORM_URL, blocked_next_form)
        logs = []
        self.panel.on("console", lambda event: logs.append(event.text))
        fixture = prepared([
            {"row": 4, "values": ROW_VALUES},
            {"row": 5, "values": {**ROW_VALUES, "case_id": "CASE-05"}},
        ], range_=[4, 5])
        self.panel.locator("#file").set_input_files({
            "name": "fixture.json", "mimeType": "application/json",
            "buffer": json.dumps(fixture).encode("utf-8"),
        })
        self.panel.get_by_role("button", name="Dry Run").click()
        expect(self.panel.locator("#status")).to_contain_text("Dry Run selesai: 2 siap")
        self.panel.locator("#permission").check()
        self.panel.once("dialog", lambda dialog: dialog.accept("KIRIM 2"))
        self.panel.get_by_role("button", name="Start", exact=True).click()
        expect(self.panel.locator("#status")).to_contain_text(
            "Baris 5 gagal sebelum Submit. Batas waktu kesiapan form terlampaui. "
            "Kontrol belum aktif: tombol Submit.",
            timeout=18000,
        )
        self.assertTrue(any('readiness-timeout {"row":5,"phase":"form-controls"}' in line for line in logs))
        self.assertFalse(any('submit-start {"row":5}' in line for line in logs))
        storage = self.worker.evaluate("() => chrome.storage.local.get(null)")
        self.assertEqual(sorted((entry["row"], entry["status"]) for key, entry in storage.items()
                                if key.startswith("result:")),
                         [(4, "confirmed"), (5, "failed_before_submit")])
        self.assertFalse(any(method == "POST" for method, _ in self.requests))

    def test_observed_click_without_navigation_stays_pending_and_reports_state(self):
        self.page.evaluate("document.body.dataset.hold = 'true'")
        logs = []
        self.page.on("console", lambda event: logs.append(event.text))
        self.panel.on("console", lambda event: logs.append(event.text))
        self.start_approved_fixture()
        expect(self.panel.locator("#status")).to_contain_text(
            "Klik teramati, tetapi halaman tetap di form", timeout=28000,
        )
        expect(self.panel.locator("#pending")).to_be_visible()
        expect(self.page.locator("body")).to_have_attribute("data-clicked", "true")
        self.assertEqual(self.page.url, FORM_URL)
        for stage in ("before-click", "after-click", "receipt-timeout"):
            self.assertTrue(any(stage in log for log in logs), stage)
        all_logs = "\n".join(logs)
        self.assertNotIn(ACCOUNT, all_logs)
        self.assertNotIn(ANSWERS["person_id"], all_logs)
        self.assertFalse(any(method == "POST" for method, _ in self.requests))

    def test_pending_identity_does_not_block_a_different_row(self):
        fixture = prepared([
            {"row": 2, "values": ROW_VALUES},
            {"row": 3, "values": {**ROW_VALUES, "case_id": "CASE-03"}},
            {"row": 4, "values": ROW_VALUES},
        ], range_=[2, 4])
        pending = {"row": 2, "sheet": "Uji", "status": "pending", "updated": "2026-12-22"}
        pending_key = self.panel.evaluate(
            """async ({fixture, pending}) => {
                const {normalizeImport} = await import('./batch.mjs');
                const {rows} = await normalizeImport(fixture);
                const key = `result:${rows[0].key}`;
                await chrome.storage.local.set({[key]: pending, job: {signature: 'old-run', paused: true}});
                return key;
            }""",
            {"fixture": fixture, "pending": pending},
        )
        self.panel.locator("#file").set_input_files({
            "name": "fixture.json", "mimeType": "application/json",
            "buffer": json.dumps(fixture).encode("utf-8"),
        })
        start = self.panel.get_by_role("button", name="Start", exact=True)
        self.panel.locator("#start-row").fill("4")
        self.panel.get_by_role("button", name="Dry Run").click()
        expect(self.panel.locator("#status")).to_contain_text("Dry Run selesai: 0 siap")
        self.panel.locator("#permission").check()
        expect(start).to_be_disabled()
        expect(self.panel.locator("#start-reason")).to_contain_text("Data berstatus pending")

        self.panel.locator("#start-row").fill("3")
        self.panel.locator("#end-row").fill("3")
        self.panel.get_by_role("button", name="Dry Run").click()
        expect(self.panel.locator("#status")).to_contain_text("Dry Run selesai: 1 siap")
        expect(self.panel.locator("#start-reason")).to_contain_text("Centang konfirmasi izin")
        self.panel.locator("#permission").check()
        expect(start).to_be_enabled()
        self.page.evaluate("document.body.dataset.accept = 'true'")
        self.panel.once("dialog", lambda dialog: dialog.accept("KIRIM 1"))
        start.click()
        expect(self.panel.locator("#status")).to_have_text("1 respons terkonfirmasi.")
        ledger = self.worker.evaluate("() => chrome.storage.local.get(null)")
        self.assertEqual(ledger[pending_key], pending)
        self.assertEqual(ledger["job"], {"signature": "old-run", "paused": True})
        self.assertEqual(
            sorted((item["row"], item["status"]) for key, item in ledger.items()
                   if key.startswith("result:")),
            [(2, "pending"), (3, "confirmed")],
        )
        expect(self.panel.locator("#pending-detail")).to_contain_text("baris 2")
        self.assertFalse(any(method == "POST" for method, _ in self.requests))

    def test_other_panel_holding_batch_lock_prevents_a_send(self):
        other_panel = self.context.new_page()
        self.addCleanup(other_panel.close)
        other_panel.goto(self.panel.url)
        other_panel.evaluate("""() => new Promise((acquired, reject) => {
            navigator.locks.request('gform-batch', () => new Promise((release) => {
                window.releaseFixtureLock = release;
                acquired();
            })).catch(reject);
        })""")
        self.start_approved_fixture()
        expect(self.panel.locator("#status")).to_contain_text("Panel lain sedang memproses form.")
        expect(self.page.locator("body")).not_to_have_attribute("data-clicked", "true")
        self.assertEqual(self.worker.evaluate("() => chrome.storage.local.get(null)"), {})
        other_panel.evaluate("window.releaseFixtureLock()")

    def install_visibility_simulation(self):
        self.worker.evaluate("""() => {
            if (globalThis.__gformVisibilitySim) return;
            globalThis.__gformVisibilitySim = true;
            chrome.tabs.onActivated.addListener(async ({tabId}) => {
                const tabs = await chrome.tabs.query({});
                await Promise.all(tabs.map((tab) => chrome.scripting.executeScript({
                    target: {tabId: tab.id},
                    world: 'MAIN',
                    func: (visible) => {
                        globalThis.__gformSimulatedVisibility = visible ? 'visible' : 'hidden';
                    },
                    args: [tab.id === tabId],
                }).catch(() => null)));
            });
        }""")

    def set_simulated_visibility(self, tab_id, visible):
        self.worker.evaluate(
            """async ([tabId, visible]) => {
                await chrome.scripting.executeScript({
                    target: {tabId},
                    world: 'MAIN',
                    func: (value) => { globalThis.__gformSimulatedVisibility = value; },
                    args: [visible ? 'visible' : 'hidden'],
                });
            }""",
            [tab_id, visible],
        )

    def focus_state(self):
        panel_id = self.panel.evaluate("async () => (await chrome.tabs.getCurrent()).id")
        form_id = self.form_tab_id
        state = self.worker.evaluate(
            """async ([panelId, formId]) => {
                const [panel, form] = await Promise.all([
                    chrome.tabs.get(panelId), chrome.tabs.get(formId),
                ]);
                return {panel: panel.active, form: form.active};
            }""",
            [panel_id, form_id],
        )
        return panel_id, form_id, state

    def wait_for_focus(self, panel_active=True, timeout=3):
        deadline = time.monotonic() + timeout
        state = None
        while time.monotonic() < deadline:
            _, _, state = self.focus_state()
            if state["panel"] == panel_active and state["form"] == (not panel_active):
                return state
            time.sleep(0.05)
        self.fail(f"Fokus tab tidak sesuai: {state}")

    def test_test_autofill_activates_form_tab_for_visibility_deferred_options(self):
        self.page.route(FORM_URL, lambda route: route.fulfill(
            status=200, content_type="text/html", body=form_markup(visibility_raf=True)))
        self.page.reload()
        self.install_visibility_simulation()
        self.set_simulated_visibility(self.form_tab_id, False)
        logs = []
        self.page.on("console", lambda event: logs.append(event.text))
        self.panel.bring_to_front()
        self.wait_for_focus(True)
        self.panel.get_by_role("button", name="Dry Run").click()
        expect(self.panel.locator("#status")).to_contain_text("Dry Run selesai")
        self.panel.get_by_role("button", name="Test Auto-fill", exact=True).click(timeout=3000)
        expect(self.panel.locator("#status")).to_contain_text("10/10 field cocok", timeout=12000)
        final = self.wait_for_focus(True)
        self.assertTrue(final["panel"])
        self.assertFalse(final["form"])
        results = [
            entry for entry in audit_entries(logs, "field-result")
            if entry["field"] in ("email Google", "Status")
        ]
        self.assertEqual(
            sorted((entry["field"], entry["attempt"], entry["after"]) for entry in results),
            sorted([("email Google", 1, "matched"), ("Status", 1, "matched")]),
        )
        self.assertFalse(any(entry["attempt"] in (2, 3) for entry in results))
        self.assertEqual(self.worker.evaluate("() => chrome.storage.local.get(null)"), {})
        self.assertFalse(any(method == "POST" for method, _ in self.requests))
        self.assertFalse(self.page.evaluate("() => document.body.dataset.clicked === 'true'"))

    def test_start_activates_form_tab_and_restores_panel_focus(self):
        self.page.route(FORM_URL, lambda route: route.fulfill(
            status=200, content_type="text/html",
            body=form_markup(visibility_raf=True).replace(
                "document.body.dataset.accept === 'navigation'", "true",
            )))
        self.page.reload()
        self.install_visibility_simulation()
        self.set_simulated_visibility(self.form_tab_id, False)
        logs = []
        self.page.on("console", lambda event: logs.append(event.text))
        self.panel.bring_to_front()
        self.wait_for_focus(True)
        self.start_approved_fixture()
        expect(self.panel.locator("#status")).to_have_text(
            "1 respons terkonfirmasi.", timeout=15000)
        final = self.wait_for_focus(True)
        self.assertTrue(final["panel"])
        self.assertFalse(final["form"])
        storage = self.worker.evaluate("() => chrome.storage.local.get(null)")
        self.assertEqual(
            sorted((entry["row"], entry["status"]) for key, entry in storage.items()
                   if key.startswith("result:")),
            [(2, "confirmed")],
        )
        self.assertTrue(any(
            "[gform-submit] before-click" in line and '"emailChecked":true' in line
            and '"optionsChecked":true' in line for line in logs
        ))
        self.assertFalse(any(method == "POST" for method, _ in self.requests))
