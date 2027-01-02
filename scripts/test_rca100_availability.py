"""Unit tests for ``scripts/rca100_availability.py``.

Run with::

    python3 -m unittest discover -s scripts -p 'test_rca100_availability.py'
"""

from __future__ import annotations

import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path

import rca100_availability as availability

MODALITIES = availability.MODALITIES
SIDE_FILES = availability.SIDE_FILES


def _release(n: int = availability.EXPECTED_TASKS) -> tuple[dict, list[str]]:
    """Return a schema-complete synthetic release and its manifest ids."""
    ids = [f"t{i:03d}" for i in range(1, n + 1)]
    per_case: dict[str, dict] = {}
    row_totals = {m: 0 for m in MODALITIES}
    total_bytes = 0
    for case_id in ids:
        files: dict[str, dict] = {}
        for modality in MODALITIES:
            files[modality] = {"rows": 2, "bytes": 100}
            row_totals[modality] += 2
            total_bytes += 100
        for side in SIDE_FILES:
            files[side] = {"bytes": 10}
            total_bytes += 10
        per_case[case_id] = {"files": files}
    summary = {
        "version": "1.0",
        "layout": "blind",
        "n_tasks": n,
        "per_case": per_case,
        "type_record_counts": row_totals,
        "total_bytes": total_bytes,
    }
    return summary, ids


def _codes(report: dict) -> set[str]:
    return {v["code"] for v in report["violations"]}


class TestParseManifest(unittest.TestCase):
    def test_keeps_non_empty_lines_in_order(self) -> None:
        self.assertEqual(availability.parse_manifest("t001\n\nt002\n  t003 \n"), ["t001", "t002", "t003"])

    def test_empty_text_yields_empty_list(self) -> None:
        self.assertEqual(availability.parse_manifest(""), [])


class TestVerifyRelease(unittest.TestCase):
    def test_the_synthetic_release_is_clean(self) -> None:
        summary, ids = _release()
        report = availability.verify_release(summary, ids)
        self.assertTrue(report["ok"], report["violations"])
        self.assertEqual(report["taskCount"], 103)
        self.assertEqual(report["perCaseCount"], 103)
        self.assertEqual(report["modalityRows"], {m: 206 for m in MODALITIES})
        self.assertEqual(report["totalBytes"], 53560)

    def test_empty_manifest_is_refused(self) -> None:
        summary, _ = _release()
        report = availability.verify_release(summary, [])
        codes = _codes(report)
        self.assertIn("EMPTY_MANIFEST", codes)
        self.assertIn("TASK_COUNT", codes)
        self.assertFalse(report["ok"])

    def test_duplicate_id_is_refused(self) -> None:
        summary, ids = _release()
        ids2 = ids[:-1] + [ids[0]]
        report = availability.verify_release(summary, ids2)
        self.assertIn("DUPLICATE_ID", _codes(report))

    def test_malformed_and_unordered_ids_are_refused(self) -> None:
        summary, ids = _release()
        ids2 = list(reversed(ids))
        ids2[0] = "x999"
        report = availability.verify_release(summary, ids2)
        codes = _codes(report)
        self.assertIn("MALFORMED_ID", codes)
        self.assertIn("MANIFEST_ORDER", codes)

    def test_short_manifest_is_refused(self) -> None:
        summary, ids = _release()
        report = availability.verify_release(summary, ids[:-1])
        self.assertIn("TASK_COUNT", _codes(report))

    def test_n_tasks_mismatch_is_refused(self) -> None:
        summary, ids = _release()
        summary["n_tasks"] = 102
        report = availability.verify_release(summary, ids)
        self.assertIn("N_TASKS", _codes(report))

    def test_non_object_per_case_is_refused(self) -> None:
        summary, ids = _release()
        summary["per_case"] = []
        report = availability.verify_release(summary, ids)
        self.assertIn("PER_CASE_MISSING", _codes(report))

    def test_missing_and_extra_cases_are_refused(self) -> None:
        summary, ids = _release()
        del summary["per_case"]["t001"]
        summary["per_case"]["t999"] = {"files": {}}
        report = availability.verify_release(summary, ids)
        codes = _codes(report)
        self.assertIn("CASE_MISSING", codes)
        self.assertIn("CASE_EXTRA", codes)

    def test_entry_without_files_is_refused(self) -> None:
        summary, ids = _release()
        summary["per_case"]["t001"] = {}
        report = availability.verify_release(summary, ids)
        self.assertIn("FILES_MISSING", _codes(report))

    def test_missing_required_file_is_refused(self) -> None:
        summary, ids = _release()
        del summary["per_case"]["t001"]["files"]["metrics"]
        report = availability.verify_release(summary, ids)
        self.assertIn("FILE_MISSING", _codes(report))

    def test_non_integer_bytes_is_refused(self) -> None:
        summary, ids = _release()
        summary["per_case"]["t001"]["files"]["task"] = {"bytes": "10"}
        report = availability.verify_release(summary, ids)
        self.assertIn("BYTES_MISSING", _codes(report))

    def test_zero_bytes_is_refused(self) -> None:
        summary, ids = _release()
        summary["per_case"]["t001"]["files"]["task"]["bytes"] = 0
        report = availability.verify_release(summary, ids)
        self.assertIn("BYTES_ZERO", _codes(report))

    def test_missing_and_zero_rows_are_refused(self) -> None:
        summary, ids = _release()
        summary["per_case"]["t001"]["files"]["metrics"].pop("rows")
        summary["per_case"]["t002"]["files"]["logs"]["rows"] = 0
        report = availability.verify_release(summary, ids)
        codes = _codes(report)
        self.assertIn("ROWS_MISSING", codes)
        self.assertIn("ROWS_ZERO", codes)

    def test_total_bytes_mismatch_is_refused(self) -> None:
        summary, ids = _release()
        summary["total_bytes"] += 1
        report = availability.verify_release(summary, ids)
        self.assertIn("TOTAL_BYTES", _codes(report))

    def test_non_object_type_counts_is_refused(self) -> None:
        summary, ids = _release()
        summary["type_record_counts"] = None
        report = availability.verify_release(summary, ids)
        self.assertIn("TYPE_COUNTS_MISSING", _codes(report))

    def test_row_total_mismatch_is_refused(self) -> None:
        summary, ids = _release()
        summary["type_record_counts"]["metrics"] = 1
        report = availability.verify_release(summary, ids)
        self.assertIn("ROW_TOTAL", _codes(report))


class TestMain(unittest.TestCase):
    def _write(self, root: Path, summary: dict, ids: list[str]) -> tuple[str, str]:
        summary_path = root / "summary.json"
        manifest_path = root / "manifest.txt"
        summary_path.write_text(json.dumps(summary), "utf-8")
        manifest_path.write_text("\n".join(ids) + "\n", "utf-8")
        return str(summary_path), str(manifest_path)

    def test_clean_release_exits_zero_and_prints_json(self) -> None:
        summary, ids = _release()
        with tempfile.TemporaryDirectory() as tmp:
            sp, mp = self._write(Path(tmp), summary, ids)
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                status = availability.main(["--summary", sp, "--manifest", mp])
        self.assertEqual(status, 0)
        report = json.loads(out.getvalue())
        self.assertTrue(report["ok"])

    def test_dirty_release_exits_one(self) -> None:
        summary, ids = _release()
        summary["total_bytes"] += 1
        with tempfile.TemporaryDirectory() as tmp:
            sp, mp = self._write(Path(tmp), summary, ids)
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                status = availability.main(["--summary", sp, "--manifest", mp])
        self.assertEqual(status, 1)
        self.assertIn("TOTAL_BYTES", _codes(json.loads(out.getvalue())))


if __name__ == "__main__":
    unittest.main()
