import re
from pathlib import Path


ROOT = Path(__file__).resolve().parent
CONFIG_PATH = ROOT / "chrome-extension" / "config.local.mjs"
EXAMPLE_PATH = ROOT / "chrome-extension" / "config.example.mjs"


def _read_export(text, name):
    match = re.search(rf'^export const {name} = "([^"]*)";\s*$', text, re.MULTILINE)
    if not match:
        raise RuntimeError(f"{name} tidak ditemukan di {CONFIG_PATH.name}.")
    return match.group(1)


def load_form_config():
    if not CONFIG_PATH.is_file():
        raise RuntimeError(
            f"Konfigurasi lokal belum tersedia. Salin {EXAMPLE_PATH.name} menjadi "
            f"{CONFIG_PATH.name} lalu isi FORM_ID dan FORM_URL."
        )
    text = CONFIG_PATH.read_text(encoding="utf-8")
    form_id = _read_export(text, "FORM_ID")
    form_url = _read_export(text, "FORM_URL")
    if not form_id or not form_url or "REPLACE_WITH" in form_id or "REPLACE_WITH" in form_url:
        raise RuntimeError(f"FORM_ID atau FORM_URL di {CONFIG_PATH.name} belum diisi.")
    return form_id, form_url
