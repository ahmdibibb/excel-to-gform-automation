import argparse
import re
import sys
import time
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import quote, urlsplit

from playwright.sync_api import Error, sync_playwright

from form_config import load_form_config


ROOT = Path(__file__).resolve().parent
PROFILE = ROOT / ".browser-profile"
FORM_ID, FORM_BASE_URL = load_form_config()
FORM_PATH = f"/forms/d/e/{FORM_ID}"
FORM_URL = f"{FORM_BASE_URL}?hl=id"
RESPONSE_PATH = f"{FORM_PATH}/formResponse"
SUBMIT_NAME = re.compile(r"^(Kirim|Submit)$", re.I)


def is_form_url(url):
    parts = urlsplit(url)
    path = re.sub(r"^/forms/u/[0-9]+/", "/forms/", parts.path)
    return (
        parts.scheme == "https"
        and parts.netloc == "docs.google.com"
        and path == f"{FORM_PATH}/viewform"
    )


def active_email(page):
    if not is_form_url(page.url):
        return None
    field = page.locator("form [data-user-email-address]")
    if field.count() != 1:
        return None
    email = (field.get_attribute("data-user-email-address", timeout=2000) or "").strip()
    return email if re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email) else None


def is_blocked_login(url, body):
    parts = urlsplit(url)
    if parts.hostname != "accounts.google.com":
        return False
    return "/rejected" in parts.path or any(
        message in body.casefold()
        for message in (
            "this browser or app may not be secure",
            "this browser or app isn't secure",
            "browser atau aplikasi ini mungkin tidak aman",
            "browser atau aplikasi ini tidak aman",
            "access blocked",
            "akses diblokir",
            "your account has been disabled",
            "akun anda telah dinonaktifkan",
        )
    )


@contextmanager
def browser(*, block_submit):
    PROFILE.mkdir(mode=0o700, exist_ok=True)
    with sync_playwright() as playwright:
        context = playwright.chromium.launch_persistent_context(
            str(PROFILE), headless=False, locale="id-ID", service_workers="block"
        )
        try:
            if block_submit:
                context.route(
                    re.compile(r"/formResponse(?:[/?#]|$)"), lambda route: route.abort()
                )
            yield context
        finally:
            context.close()


def setup_login(switch):
    with browser(block_submit=True) as context:
        page = context.pages[0] if context.pages else context.new_page()
        page.goto(FORM_URL, wait_until="domcontentloaded")
        if switch or (is_form_url(page.url) and not active_email(page)):
            action = "AccountChooser" if switch else "ServiceLogin"
            page.goto(
                f"https://accounts.google.com/{action}?continue={quote(FORM_URL, safe='')}",
                wait_until="domcontentloaded",
            )
        print(
            "Login atau pilih akun di jendela Chromium. Setelah form menampilkan akun "
            "yang benar dan verifikasi muncul di terminal, tutup jendela.",
            flush=True,
        )
        verified = None
        while context.pages:
            try:
                for tab in context.pages:
                    if urlsplit(tab.url).hostname == "accounts.google.com":
                        body = tab.locator("body").inner_text(timeout=1000)
                        if is_blocked_login(tab.url, body):
                            raise RuntimeError("Google memblokir login. Setup dihentikan.")
                        continue
                    email = active_email(tab)
                    submit = tab.get_by_role("button", name=SUBMIT_NAME)
                    if email and email != verified and submit.count() == 1 and submit.is_enabled():
                        verified = email
                        local, domain = email.rsplit("@", 1)
                        print(f"Akun form terverifikasi: {local[:1]}***@{domain}", flush=True)
            except Error:
                # The user can navigate or close a tab while its DOM is being read.
                pass
            time.sleep(0.3)
        if not verified:
            raise RuntimeError("Jendela ditutup sebelum akun Google terverifikasi.")


def main():
    parser = argparse.ArgumentParser(description="Login Google secara manual untuk Google Form.")
    parser.add_argument("--switch", action="store_true", help="Buka pemilih akun Google.")
    args = parser.parse_args()
    try:
        setup_login(args.switch)
    except (RuntimeError, Error) as error:
        print(f"Setup login gagal: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
