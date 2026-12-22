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


COLUMNS = (
    ("B", "NOREK / NOMEN Induk Apartemen"),
    ("C", "Nama Unit Apartemen yang Di-input"),
    ("D", "ORDER 1 / CASE ID"),
    ("E", "PERSON ID"),
    ("F", "NOMEN / NOREK Unit Apartemen"),
)
FIXED_ANSWERS = {
    "Apakah penginputan error?": "Tidak",
    "Keterangan error 1": "",
    "Keterangan error 2": "",
}
SCIENTIFIC = re.compile(r"[+-]?[0-9]+(?:[.,][0-9]+)?e[+-]?[0-9]+", re.I)
CONTROL = re.compile(r"[\x00-\x1f\x7f-\x9f\u2028\u2029]")
REPORT = Path("results.csv")
PREPARED = Path("prepared_data.json")
HEADER_ALIASES = {
    "B": {"norek nomen meter induk", "norek nomen induk"},
    "C": {"nama unit apartemen", "nama calon pelanggan"},
    "D": {"order 1", "case id"},
    "E": set(),
    "F": {"nomen norek unit", "norek unit apartemen", "nomen unit apartemen", "norek"},
}


@dataclass
class RowResult:
    row: int
    status: str
    answers: dict[str, str] = field(default_factory=dict)
    duplicate_of: int | None = None
    detail: str = ""


def is_blank(value):
    return value is None or (isinstance(value, str) and not value.strip())


def read_answer(cell, *, identifier):
    value = cell.value
    if is_blank(value):
        raise ValueError("wajib diisi")
    if cell.data_type in {"f", "e"}:
        raise ValueError("formula atau error Excel; gunakan nilai teks")
    if isinstance(value, str):
        text = value.strip()
        if CONTROL.search(text):
            raise ValueError("harus berupa satu baris teks")
        if identifier and SCIENTIFIC.fullmatch(text):
            raise ValueError("notasi ilmiah; gunakan ID lengkap")
        return text
    if not identifier:
        raise ValueError("nama unit harus berupa teks")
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


def find_columns(sheet, row):
    cells = next(sheet.iter_rows(min_row=row, max_row=row, values_only=True))
    headers = [normalized_header(value) for value in cells]
    columns = []
    errors = []
    for key, title in COLUMNS:
        accepted = HEADER_ALIASES[key] | {normalized_header(title)}
        matches = [index for index, header in enumerate(headers) if header in accepted]
        if len(matches) == 1:
            columns.append((matches[0], key, title))
        elif matches:
            addresses = ", ".join(f"{get_column_letter(index + 1)}{row}" for index in matches)
            errors.append(f"{title} ambigu di {addresses}")
        else:
            errors.append(f"{title} tidak ditemukan")
    if errors:
        raise ValueError(f"Header baris {row}: {'; '.join(errors)}.")
    return columns


def inspect_workbook(path, sheet_name, start, end, *, header_row=1):
    with path.open("rb") as stream:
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
            columns = find_columns(sheet, header_row)
            return inspect_rows(sheet.iter_rows(min_row=start, max_row=end), start, columns)
        finally:
            workbook.close()


def inspect_rows(rows, start, columns):
    results = []
    first_occurrence = {}
    for number, cells in enumerate(rows, start):
        if all(is_blank(cell.value) for cell in cells):
            results.append(RowResult(number, "blank"))
            continue
        answers = {}
        errors = []
        for index, key, title in columns:
            try:
                answers[title] = read_answer(cells[index], identifier=key != "C")
            except ValueError as error:
                address = f"{get_column_letter(index + 1)}{number}"
                errors.append(f"{address}: {error}")
        if errors:
            results.append(RowResult(number, "invalid", detail="; ".join(errors)))
            continue
        first_row = first_occurrence.setdefault(tuple(answers.values()), number)
        answers.update(FIXED_ANSWERS)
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


def export_prepared(destination, sheet, bounds, results):
    if any(result.status == "invalid" for result in results):
        raise ValueError("Ekspor JSON dibatalkan karena ada baris tidak valid. Periksa results.csv.")
    rows = [
        {
            "row": result.row,
            "values": {letter: result.answers[title] for letter, title in COLUMNS},
        }
        for result in results
        if result.status == "ready"
    ]
    if not rows:
        raise ValueError("Ekspor JSON dibatalkan karena tidak ada baris siap.")
    with atomic_output(destination) as stream:
        json.dump(
            {"version": 2, "sheet": sheet, "range": bounds, "rows": rows},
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
        destinations = [REPORT, PREPARED] if args.export_json else [REPORT]
        for destination in destinations:
            if destination.exists() and args.file.samefile(destination):
                raise ValueError(f"File input dan {destination} menunjuk ke file yang sama.")
        results = inspect_workbook(args.file, args.sheet, *args.rows, header_row=args.header_row)
        write_report(REPORT, results)
        if args.export_json:
            export_prepared(PREPARED, args.sheet, args.rows, results)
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
