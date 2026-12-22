import argparse
import csv
import json
import re
import sys
from collections import Counter
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path
from tempfile import NamedTemporaryFile
from xml.etree.ElementTree import ParseError
from zipfile import BadZipFile

from openpyxl import load_workbook
from openpyxl.utils import get_column_letter
from openpyxl.utils.exceptions import InvalidFileException

SCIENTIFIC = re.compile(r"[+-]?[0-9]+(?:[.,][0-9]+)?e[+-]?[0-9]+", re.I)
CONTROL = re.compile(r"[\x00-\x1f\x7f-\x9f\u2028\u2029]")
REPORT = Path("results.csv")
PREPARED = Path("prepared_data.json")
DEFAULT_SCHEMA = Path("form_schema.local.json")
EXAMPLE_SCHEMA = "form_schema.example.json"
CONTROLS = {"text", "textarea", "radio", "checkbox"}
VALUE_TYPES = {"text", "identifier"}


@dataclass
class RowResult:
    row: int
    status: str
    answers: dict[str, str] = field(default_factory=dict)
    duplicate_of: int | None = None
    detail: str = ""


def is_blank(value):
    return value is None or (isinstance(value, str) and not value.strip())


def _required_text(value, where):
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{where} harus berupa teks yang tidak kosong.")
    text = value.strip()
    if CONTROL.search(text):
        raise ValueError(f"{where} mengandung karakter kontrol.")
    return text


def _string_list(value, where, *, required=False):
    if value is None:
        value = []
    if not isinstance(value, list):
        raise ValueError(f"{where} harus berupa array string.")
    result = [_required_text(item, f"{where}[{index}]") for index, item in enumerate(value)]
    if required and not result:
        raise ValueError(f"{where} wajib berisi minimal satu header.")
    return result


def normalize_schema(raw):
    if not isinstance(raw, dict):
        raise ValueError("Skema harus berupa objek JSON.")
    if raw.get("version") != 1:
        raise ValueError("version skema harus 1.")
    collect_email = raw.get("collect_email", True)
    exact_count = raw.get("require_exact_question_count", True)
    if not isinstance(collect_email, bool):
        raise ValueError("collect_email harus boolean.")
    if not isinstance(exact_count, bool):
        raise ValueError("require_exact_question_count harus boolean.")
    name = raw.get("name", "")
    if not isinstance(name, str):
        raise ValueError("name harus berupa teks.")
    if CONTROL.search(name):
        raise ValueError("name mengandung karakter kontrol.")
    raw_fields = raw.get("fields")
    if not isinstance(raw_fields, list) or not raw_fields:
        raise ValueError("fields harus berupa array yang tidak kosong.")
    fields = []
    keys = set()
    for index, item in enumerate(raw_fields):
        where = f"fields[{index}]"
        if not isinstance(item, dict):
            raise ValueError(f"{where} harus berupa objek.")
        key = _required_text(item.get("key"), f"{where}.key")
        if key in keys:
            raise ValueError(f"{where}.key duplikat: {key}.")
        keys.add(key)
        label = _required_text(item.get("label"), f"{where}.label")
        question = _required_text(item.get("question"), f"{where}.question")
        aliases = _string_list(item.get("question_aliases"), f"{where}.question_aliases")
        headers = _string_list(item.get("headers"), f"{where}.headers")
        control = item.get("control")
        if control not in CONTROLS:
            raise ValueError(f"{where}.control harus salah satu dari: {', '.join(sorted(CONTROLS))}.")
        value_type = item.get("value_type", "text")
        if value_type not in VALUE_TYPES:
            raise ValueError(f"{where}.value_type harus salah satu dari: {', '.join(sorted(VALUE_TYPES))}.")
        required = item.get("required", True)
        if not isinstance(required, bool):
            raise ValueError(f"{where}.required harus boolean.")
        clean = {
            "key": key,
            "label": label,
            "question": question,
            "control": control,
            "value_type": value_type,
            "required": required,
        }
        if aliases:
            clean["question_aliases"] = aliases
        if "fixed_value" in item:
            fixed_value = item["fixed_value"]
            if not isinstance(fixed_value, str):
                raise ValueError(f"{where}.fixed_value harus berupa teks.")
            if CONTROL.search(fixed_value):
                raise ValueError(f"{where}.fixed_value mengandung karakter kontrol.")
            if required and not fixed_value.strip():
                raise ValueError(f"{where}.fixed_value wajib diisi karena required true.")
            if value_type == "identifier" and fixed_value.strip() and SCIENTIFIC.fullmatch(fixed_value.strip()):
                raise ValueError(f"{where}.fixed_value tidak boleh memakai notasi ilmiah.")
            clean["fixed_value"] = fixed_value
        else:
            if not headers:
                raise ValueError(f"{where}.headers wajib ada bila fixed_value tidak diisi.")
            clean["headers"] = headers
        fields.append(clean)
    schema = {
        "collect_email": collect_email,
        "require_exact_question_count": exact_count,
        "fields": fields,
    }
    if name.strip():
        schema["name"] = name.strip()
    return schema


def schema_metadata(schema):
    fields = []
    for field_spec in schema["fields"]:
        item = {
            "key": field_spec["key"],
            "label": field_spec["label"],
            "question": field_spec["question"],
            "control": field_spec["control"],
            "value_type": field_spec["value_type"],
            "required": field_spec["required"],
        }
        if field_spec.get("question_aliases"):
            item["question_aliases"] = list(field_spec["question_aliases"])
        if "fixed_value" in field_spec:
            item["fixed_value"] = field_spec["fixed_value"]
        fields.append(item)
    metadata = {
        "collect_email": schema["collect_email"],
        "require_exact_question_count": schema["require_exact_question_count"],
        "fields": fields,
    }
    if schema.get("name"):
        metadata["name"] = schema["name"]
    return metadata


def load_schema(path):
    path = Path(path)
    if not path.is_file():
        raise ValueError(
            f"Skema {path} tidak ditemukan. Salin {EXAMPLE_SCHEMA} menjadi {path} "
            "lalu sesuaikan fields dengan Excel dan Google Form Anda."
        )
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise ValueError(f"Skema {path} tidak dapat dibaca: {error}. Salin {EXAMPLE_SCHEMA} sebagai acuan.") from error
    try:
        return normalize_schema(raw)
    except ValueError as error:
        raise ValueError(f"Skema {path} tidak valid: {error} Salin {EXAMPLE_SCHEMA} sebagai acuan.") from error


def read_answer(cell, field_spec):
    value = cell.value
    if is_blank(value):
        if not field_spec["required"]:
            return ""
        raise ValueError("wajib diisi")
    if cell.data_type in {"f", "e"}:
        raise ValueError("formula atau error Excel; gunakan nilai teks")
    identifier = field_spec["value_type"] == "identifier"
    if isinstance(value, str):
        text = value.strip()
        if CONTROL.search(text):
            raise ValueError("harus berupa satu baris teks")
        if identifier and SCIENTIFIC.fullmatch(text):
            raise ValueError("notasi ilmiah; gunakan ID lengkap")
        return text
    if not identifier:
        raise ValueError("harus berupa teks")
    if type(value) not in {int, float} or not 0 <= value < 10**15 or value % 1:
        raise ValueError("ID numerik harus bilangan bulat nonnegatif dengan maksimal 15 digit")
    digits = str(int(value))
    if cell.number_format.casefold() == "general":
        return digits
    if re.fullmatch(r"0+", cell.number_format):
        return digits.zfill(len(cell.number_format))
    raise ValueError("format angka tidak didukung; gunakan teks atau format nol seperti 000000")


def normalized_header(value):
    return " ".join(re.findall(r"[^\W_]+", value.casefold())) if isinstance(value, str) else ""


def find_columns(sheet, row, schema):
    cells = next(sheet.iter_rows(min_row=row, max_row=row, values_only=True))
    headers = [normalized_header(value) for value in cells]
    columns = []
    errors = []
    used = {}
    for field_spec in schema["fields"]:
        if "fixed_value" in field_spec:
            continue
        accepted = {
            normalized_header(value)
            for value in [*field_spec.get("headers", []), field_spec["label"], field_spec["question"]]
        }
        accepted.discard("")
        matches = [index for index, header in enumerate(headers) if header in accepted]
        if len(matches) == 1:
            index = matches[0]
            if index in used:
                address = f"{get_column_letter(index + 1)}{row}"
                errors.append(f"{field_spec['label']} dan {used[index]} memakai kolom yang sama di {address}")
            else:
                used[index] = field_spec["label"]
                columns.append((index, field_spec))
        elif matches:
            addresses = ", ".join(f"{get_column_letter(index + 1)}{row}" for index in matches)
            errors.append(f"{field_spec['label']} ambigu di {addresses}")
        else:
            errors.append(f"{field_spec['label']} tidak ditemukan")
    if errors:
        raise ValueError(f"Header baris {row}: {'; '.join(errors)}.")
    return columns


def inspect_workbook(path, sheet_name, start, end, *, header_row=1, schema=None):
    if schema is None:
        schema = load_schema(DEFAULT_SCHEMA)
    elif (not isinstance(schema, dict) or "version" in schema or "fields" not in schema or
          any("required" not in item or "value_type" not in item for item in schema["fields"])):
        schema = normalize_schema(schema)
    with Path(path).open("rb") as stream:
        workbook = load_workbook(stream, read_only=True, data_only=False)
        try:
            sheets = {sheet.title: sheet for sheet in workbook.worksheets}
            if sheet_name not in sheets:
                raise ValueError(f"Sheet {sheet_name!r} tidak ditemukan. Pilihan: {', '.join(sheets)}.")
            sheet = sheets[sheet_name]
            if sheet.max_row is None or sheet.max_column is None:
                sheet.calculate_dimension(force=True)
            if not 1 <= start <= end <= sheet.max_row:
                raise ValueError(f"Rentang baris harus berada di antara 1 dan {sheet.max_row}.")
            if not 1 <= header_row < start:
                raise ValueError("Header harus berada sebelum baris data pertama.")
            columns = find_columns(sheet, header_row, schema)
            return inspect_rows(sheet.iter_rows(min_row=start, max_row=end), start, columns, schema)
        finally:
            workbook.close()


def inspect_rows(rows, start, columns, schema):
    results = []
    first_occurrence = {}
    for number, cells in enumerate(rows, start):
        if all(is_blank(cell.value) for cell in cells):
            results.append(RowResult(number, "blank"))
            continue
        answers = {}
        errors = []
        for index, field_spec in columns:
            try:
                answers[field_spec["key"]] = read_answer(cells[index], field_spec)
            except ValueError as error:
                address = f"{get_column_letter(index + 1)}{number}"
                errors.append(f"{address}: {error}")
        if errors:
            results.append(RowResult(number, "invalid", detail="; ".join(errors)))
            continue
        for field_spec in schema["fields"]:
            if "fixed_value" in field_spec:
                answers[field_spec["key"]] = field_spec["fixed_value"]
        identity = tuple(
            answers[field_spec["key"]]
            for field_spec in schema["fields"]
            if "fixed_value" not in field_spec
        )
        first_row = first_occurrence.setdefault(identity, number)
        if first_row != number:
            results.append(RowResult(number, "duplicate", answers, duplicate_of=first_row))
        else:
            results.append(RowResult(number, "ready", answers))
    return results


@contextmanager
def atomic_output(destination):
    with NamedTemporaryFile(
        dir=destination.parent,
        prefix=f"{destination.name}.",
        mode="w",
        encoding="utf-8",
        newline="",
        delete=False,
    ) as stream:
        temporary = Path(stream.name)
        try:
            yield stream
            stream.close()
            temporary.replace(destination)
        finally:
            temporary.unlink(missing_ok=True)


def write_report(destination, results):
    with atomic_output(destination) as stream:
        writer = csv.writer(stream)
        writer.writerow(["row", "status", "duplicate_of", "detail"])
        writer.writerows(
            (row.row, row.status, row.duplicate_of, row.detail) for row in results
        )


def export_prepared(destination, sheet, bounds, results, schema):
    if any(result.status == "invalid" for result in results):
        raise ValueError("Ekspor JSON dibatalkan karena ada baris tidak valid. Periksa results.csv.")
    rows = [
        {
            "row": result.row,
            "values": {
                field_spec["key"]: result.answers[field_spec["key"]]
                for field_spec in schema["fields"]
            },
        }
        for result in results
        if result.status == "ready"
    ]
    if not rows:
        raise ValueError("Ekspor JSON dibatalkan karena tidak ada baris siap.")
    with atomic_output(destination) as stream:
        json.dump(
            {
                "version": 3,
                "sheet": sheet,
                "range": bounds,
                "schema": schema_metadata(schema),
                "rows": rows,
            },
            stream,
            ensure_ascii=False,
            indent=2,
        )
        stream.write("\n")


def parse_range(value):
    match = re.fullmatch(r"([0-9]+):([0-9]+)", value)
    if not match:
        raise argparse.ArgumentTypeError("Gunakan format AWAL:AKHIR, contoh 2:100.")
    try:
        start, end = map(int, match.groups())
    except ValueError as error:
        raise argparse.ArgumentTypeError("Nomor baris tidak valid.") from error
    if not 1 <= start <= end <= 1_048_576:
        raise argparse.ArgumentTypeError("Rentang harus berurutan dan berada di baris 1–1048576.")
    return start, end


def main():
    parser = argparse.ArgumentParser(description="Validasi dan mapping Excel secara lokal.")
    parser.add_argument("file", type=Path, help="File .xlsx atau .xlsm.")
    parser.add_argument("--schema", type=Path, default=DEFAULT_SCHEMA, help="File skema JSON (bawaan: form_schema.local.json).")
    parser.add_argument("--list-sheets", action="store_true", help="Tampilkan nama sheet.")
    parser.add_argument("--sheet", help="Nama sheet yang akan diperiksa.")
    parser.add_argument("--rows", type=parse_range, help="Rentang inklusif AWAL:AKHIR.")
    parser.add_argument("--dry-run", action="store_true", help="Validasi lokal (mode bawaan).")
    parser.add_argument("--export-json", action="store_true", help="Ekspor prepared_data.json.")
    parser.add_argument("--header-row", type=int, default=1, help="Baris header (bawaan: 1).")
    args = parser.parse_args()
    if not args.list_sheets and (not args.sheet or args.rows is None):
        parser.error("Gunakan --sheet dan --rows, atau --list-sheets.")
    if args.list_sheets and args.export_json:
        parser.error("--list-sheets tidak dapat digabung dengan --export-json.")
    if args.file.suffix.lower() not in {".xlsx", ".xlsm"}:
        parser.error("Pilih file .xlsx atau .xlsm.")
    try:
        if args.list_sheets:
            workbook = load_workbook(args.file, read_only=True)
            try:
                for sheet in workbook.worksheets:
                    print(sheet.title)
            finally:
                workbook.close()
            return 0
        schema = load_schema(args.schema)
        destinations = [REPORT, PREPARED] if args.export_json else [REPORT]
        for destination in destinations:
            if destination.exists() and args.file.samefile(destination):
                raise ValueError(f"File input dan {destination} menunjuk ke file yang sama.")
        results = inspect_workbook(
            args.file, args.sheet, *args.rows, header_row=args.header_row, schema=schema,
        )
        write_report(REPORT, results)
        if args.export_json:
            export_prepared(PREPARED, args.sheet, args.rows, results, schema)
            print(f"Ekspor: {PREPARED}")
    except (OSError, ValueError, InvalidFileException, BadZipFile, KeyError, ParseError) as error:
        print(f"Dry run gagal: {error}", file=sys.stderr)
        return 1
    counts = Counter(row.status for row in results)
    print(
        f"Dry run: {len(results)} baris, {counts['ready']} siap, "
        f"{counts['duplicate']} duplikat, {counts['invalid']} tidak valid, "
        f"{counts['blank']} kosong. Laporan: {REPORT}"
    )
    return int(counts["invalid"] > 0)


if __name__ == "__main__":
    sys.exit(main())
