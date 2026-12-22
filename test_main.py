import csv
import json
import subprocess
import sys
import tempfile
import unittest
from datetime import date
from pathlib import Path

from openpyxl import Workbook


SCRIPT = Path(__file__).with_name("main.py")


class LocalDryRunTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        self.path = self.folder / "sintetis.xlsx"
        self.workbook = Workbook()
        self.addCleanup(self.workbook.close)
        self.workbook.active.title = "Data Uji"
        self.sheet = self.workbook.active
        self.write_headers()

    def write_row(self, row, parent="00034"):
        for column, value in {
            "B": parent,
            "C": "Unit Sintetis",
            "D": "CASE-009",
            "E": "000123456789012345678",
            "F": 17,
        }.items():
            self.sheet[f"{column}{row}"] = value
        self.sheet[f"F{row}"].number_format = "000000"

    def run_cli(self, *args):
        self.workbook.save(self.path)
        original = self.path.read_bytes()
        result = subprocess.run(
            [sys.executable, str(SCRIPT), str(self.path), *args],
            cwd=self.folder,
            capture_output=True,
            text=True,
            timeout=10,
        )
        self.assertEqual(self.path.read_bytes(), original)
        return result

    def read_report(self):
        with (self.folder / "results.csv").open(encoding="utf-8", newline="") as stream:
            return list(csv.DictReader(stream))

    def test_maps_exact_columns_preserving_leading_zeros_and_long_text(self):
        from main import inspect_workbook

        self.write_row(2)
        self.sheet["G2"] = "ignore"
        self.workbook.save(self.path)
        results = inspect_workbook(self.path, "Data Uji", 2, 2)
        self.assertEqual(results[0].answers, {
            "NOREK / NOMEN Induk Apartemen": "00034",
            "Nama Unit Apartemen yang Di-input": "Unit Sintetis",
            "ORDER 1 / CASE ID": "CASE-009",
            "PERSON ID": "000123456789012345678",
            "NOMEN / NOREK Unit Apartemen": "000017",
            "Apakah penginputan error?": "Tidak",
            "Keterangan error 1": "",
            "Keterangan error 2": "",
        })

    def test_report_distinguishes_duplicates_blank_rows_and_leading_zeros(self):
        self.write_row(2)
        self.write_row(3)
        self.write_row(5, parent="0034")
        self.write_row(6)
        result = self.run_cli("--sheet", "Data Uji", "--rows", "2:5", "--dry-run")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("2 siap", result.stdout)
        rows = self.read_report()
        self.assertEqual([row["row"] for row in rows], ["2", "3", "4", "5"])
        self.assertEqual([row["status"] for row in rows], ["ready", "duplicate", "blank", "ready"])
        self.assertEqual(rows[1]["duplicate_of"], "2")
        self.assertNotIn("000123456789012345678", (self.folder / "results.csv").read_text())

    def test_invalid_data_is_reported_at_cell_level(self):
        for row, value in enumerate(
            (1234567890123456, "=1+1", 1.25, date(2025, 1, 1), True, "1.2E+20", None),
            start=2,
        ):
            self.write_row(row)
            self.sheet[f"E{row}"] = value
        self.write_row(9)
        self.sheet["F9"].number_format = "0.00E+00"
        self.sheet["G10"] = "Row with no mapped data"
        self.write_row(11)
        self.sheet["C11"] = 42
        result = self.run_cli("--sheet", "Data Uji", "--rows", "2:11")
        self.assertEqual(result.returncode, 1, result.stderr)
        rows = self.read_report()
        self.assertTrue(all(row["status"] == "invalid" for row in rows))
        for row in rows[:7]:
            self.assertIn(f"E{row['row']}", row["detail"])
        self.assertIn("F9", rows[7]["detail"])
        self.assertIn("B10", rows[8]["detail"])
        self.assertIn("C11", rows[9]["detail"])

    def test_requires_all_mapped_headers(self):
        self.sheet["F1"] = None
        self.sheet["B2"] = "001"
        result = self.run_cli("--sheet", "Data Uji", "--rows", "2:2")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("NOMEN / NOREK Unit Apartemen", result.stderr)
        self.assertFalse((self.folder / "results.csv").exists())

    def test_can_list_sheets_and_rejects_unknown_sheet_or_out_of_range(self):
        self.write_row(2)
        self.workbook.create_sheet("Lain")
        result = self.run_cli("--list-sheets")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.splitlines(), ["Data Uji", "Lain"])
        result = self.run_cli("--sheet", "Tidak Ada", "--rows", "2:2")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Tidak Ada", result.stderr)
        result = self.run_cli("--sheet", "Data Uji", "--rows", "2:3")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("baris", result.stderr)
        self.assertFalse((self.folder / "results.csv").exists())

    def test_rescanning_does_not_treat_dry_run_as_submission(self):
        self.write_row(2)
        args = ("--sheet", "Data Uji", "--rows", "2:2")
        self.assertEqual(self.run_cli(*args).returncode, 0)
        self.assertEqual(self.run_cli(*args).returncode, 0)
        self.assertEqual([row["status"] for row in self.read_report()], ["ready"])

    def test_submit_option_is_unavailable(self):
        self.write_row(2)
        result = self.run_cli("--sheet", "Data Uji", "--rows", "2:2", "--submit")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("--submit", result.stderr)
        self.assertFalse((self.folder / "results.csv").exists())

    def write_headers(self):
        for column, title in {
            "B": "Norek / Nomen Meter Induk",
            "C": "Nama Calon Pelanggan",
            "D": "ORDER 1",
            "E": "PERSON ID",
            "F": "NOREK",
        }.items():
            self.sheet[f"{column}1"] = title

    def test_json_exports_only_unique_valid_rows_with_string_ids(self):
        self.write_headers()
        self.write_row(2)
        self.write_row(3)
        self.write_row(5, parent="0034")
        result = self.run_cli("--sheet", "Data Uji", "--rows", "2:5", "--export-json")
        self.assertEqual(result.returncode, 0, result.stderr)
        exported = json.loads((self.folder / "prepared_data.json").read_text(encoding="utf-8"))
        self.assertEqual(exported["version"], 2)
        self.assertEqual(exported["sheet"], "Data Uji")
        self.assertEqual(exported["range"], [2, 5])
        self.assertEqual([row["row"] for row in exported["rows"]], [2, 5])
        self.assertEqual(exported["rows"][0]["values"], {
            "B": "00034",
            "C": "Unit Sintetis",
            "D": "CASE-009",
            "E": "000123456789012345678",
            "F": "000017",
        })

    def test_json_rejects_mismatched_headers(self):
        self.write_headers()
        self.sheet["C1"] = "Header tidak dikenal"
        self.write_row(2)
        result = self.run_cli("--sheet", "Data Uji", "--rows", "2:2", "--export-json")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Nama Unit Apartemen", result.stderr)
        self.assertFalse((self.folder / "prepared_data.json").exists())

    def test_json_does_not_replace_export_when_any_row_is_invalid(self):
        self.write_headers()
        self.write_row(2)
        self.write_row(3)
        self.sheet["E3"] = None
        destination = self.folder / "prepared_data.json"
        destination.write_text("previous export", encoding="utf-8")
        result = self.run_cli("--sheet", "Data Uji", "--rows", "2:3", "--export-json")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(destination.read_text(encoding="utf-8"), "previous export")
        self.assertEqual(self.read_report()[1]["status"], "invalid")

    def test_export_follows_headers_when_columns_move(self):
        self.write_row(2)
        self.sheet.insert_cols(2, amount=3)
        self.sheet.move_range("H1:H2", cols=4)
        result = self.run_cli("--sheet", "Data Uji", "--rows", "2:2", "--export-json")
        self.assertEqual(result.returncode, 0, result.stderr)
        exported = json.loads((self.folder / "prepared_data.json").read_text(encoding="utf-8"))
        self.assertEqual(exported["rows"][0]["values"]["E"], "000123456789012345678")
        self.assertEqual(exported["rows"][0]["values"]["F"], "000017")

    def test_rejects_two_headers_for_one_field(self):
        self.write_row(2)
        self.sheet["G1"] = "CASE ID"
        result = self.run_cli("--sheet", "Data Uji", "--rows", "2:2", "--export-json")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("D1", result.stderr)
        self.assertIn("G1", result.stderr)
