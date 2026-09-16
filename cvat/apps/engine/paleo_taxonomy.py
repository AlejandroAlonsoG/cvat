# Copyright (C) CVAT.ai Corporation
#
# SPDX-License-Identifier: MIT

"""Serve the paleontological taxonomic standard to the simplified workspace.

The standard lives in an .xlsx maintained outside CVAT (bind-mounted into the
server container). It is parsed here with the standard library only -- no
openpyxl/pandas -- so that ``utils/mupa_cvat_rounds/sync_taxonomy_label.py`` can
import the same parser without installing CVAT's server dependencies.

The sheet is a flat table: one row per accepted branch, one column per rank.
It is deliberately *not* interpreted as a tree here; the client treats the rows
as the set of allowed combinations, which is what the data supports (several
families appear under more than one order).
"""

from __future__ import annotations

import json
import os
import re
import unicodedata
import zipfile
from xml.etree import ElementTree as ET

_MAIN_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
_REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
_PKG_REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships"

_NS = {"m": _MAIN_NS}

DEFAULT_STANDARD_PATH = "/home/django/taxonomy/estandard_taxo.xlsx"
DEFAULT_SHEET_NAME = "Limpia"

# Columns that are documentation rather than annotatable ranks.
DEFAULT_EXCLUDED_COLUMNS = ("Notable clades", "Fuente")


class TaxonomyStandardError(RuntimeError):
    """The standard could not be read; the client falls back to legacy fields."""


# ---------------------------------------------------------------------------
# Cell / header normalization
# ---------------------------------------------------------------------------

def normalize_cell(value: str) -> str:
    """Collapse the whitespace variants Excel leaves behind (NBSP is common here)."""
    if not value:
        return ""
    text = unicodedata.normalize("NFC", value).replace(" ", " ")
    return re.sub(r"\s+", " ", text).strip()


def column_to_attr(header: str) -> str:
    """'Phylum/Division' -> 'phylum_division'.

    Matches TAXONOMY_LEVELS in utils/mupa_cvat_rounds/generar_cvat_rondas.py,
    which is what writes the attribute names into the imported annotations.
    """
    slug = re.sub(r"[\s/\-]+", "_", normalize_cell(header).lower())
    return re.sub(r"_+", "_", slug).strip("_")


# ---------------------------------------------------------------------------
# Minimal .xlsx reader
# ---------------------------------------------------------------------------

def _column_index(cell_ref: str) -> int:
    """'C12' -> 2 (zero-based)."""
    match = re.match(r"([A-Z]+)", cell_ref or "")
    if not match:
        return 0
    index = 0
    for char in match.group(1):
        index = index * 26 + (ord(char) - ord("A") + 1)
    return index - 1


def _read_shared_strings(archive: zipfile.ZipFile) -> list[str]:
    try:
        raw = archive.read("xl/sharedStrings.xml")
    except KeyError:
        return []

    strings = []
    for item in ET.fromstring(raw).findall("m:si", _NS):
        strings.append("".join(node.text or "" for node in item.iter(f"{{{_MAIN_NS}}}t")))
    return strings


def _resolve_sheet_part(archive: zipfile.ZipFile, sheet_name: str) -> str:
    """Map a worksheet's display name to its part path inside the archive."""
    rels = {
        rel.get("Id"): rel.get("Target")
        for rel in ET.fromstring(archive.read("xl/_rels/workbook.xml.rels")).iter(
            f"{{{_PKG_REL_NS}}}Relationship"
        )
    }

    workbook = ET.fromstring(archive.read("xl/workbook.xml"))
    available = []
    for sheet in workbook.iter(f"{{{_MAIN_NS}}}sheet"):
        name = sheet.get("name") or ""
        available.append(name)
        if name != sheet_name:
            continue
        target = rels.get(sheet.get(f"{{{_REL_NS}}}id"))
        if not target:
            break
        # Targets are relative to xl/ ("worksheets/sheet1.xml") in Excel's own
        # files, but absolute ("/xl/worksheets/sheet1.xml") in files written by
        # openpyxl/pandas.
        target = target.lstrip("/")
        return target if target.startswith("xl/") else f"xl/{target}"

    raise TaxonomyStandardError(
        f"Sheet {sheet_name!r} not found in the standard (available: {', '.join(available)})"
    )


def _read_sheet_rows(archive: zipfile.ZipFile, part: str, shared: list[str]) -> list[list[str]]:
    sheet = ET.fromstring(archive.read(part))

    rows = []
    for row in sheet.iter(f"{{{_MAIN_NS}}}row"):
        cells: dict[int, str] = {}
        for cell in row.findall("m:c", _NS):
            cell_type = cell.get("t")
            if cell_type == "inlineStr":
                inline = cell.find("m:is", _NS)
                text = (
                    "".join(node.text or "" for node in inline.iter(f"{{{_MAIN_NS}}}t"))
                    if inline is not None
                    else ""
                )
            else:
                value = cell.find("m:v", _NS)
                if value is None:
                    text = ""
                elif cell_type == "s":
                    try:
                        text = shared[int(value.text)]
                    except (IndexError, TypeError, ValueError):
                        text = ""
                else:
                    text = value.text or ""

            text = normalize_cell(text)
            if text:
                cells[_column_index(cell.get("r") or "")] = text

        width = max(cells) + 1 if cells else 0
        rows.append([cells.get(i, "") for i in range(width)])

    return rows


# ---------------------------------------------------------------------------
# Standard assembly
# ---------------------------------------------------------------------------

def read_standard(
    path: str,
    sheet_name: str = DEFAULT_SHEET_NAME,
    excluded_columns: tuple[str, ...] = DEFAULT_EXCLUDED_COLUMNS,
) -> dict:
    """Parse the standard into ``{sheet, levels, rows}``.

    ``levels`` are the rank columns in sheet order; ``rows`` are the accepted
    branches, each a list aligned with ``levels``. An empty string means the rank
    does not apply to that branch, which is a meaningful state -- Superclass is
    empty for the large majority of rows.
    """
    try:
        archive = zipfile.ZipFile(path)
    except OSError as exc:
        raise TaxonomyStandardError(f"Cannot open the taxonomy standard at {path}: {exc}") from exc
    except zipfile.BadZipFile as exc:
        raise TaxonomyStandardError(f"{path} is not a readable .xlsx file: {exc}") from exc

    with archive:
        shared = _read_shared_strings(archive)
        part = _resolve_sheet_part(archive, sheet_name)
        raw_rows = _read_sheet_rows(archive, part, shared)

    header_row = next((row for row in raw_rows if any(row)), None)
    if header_row is None:
        raise TaxonomyStandardError(f"Sheet {sheet_name!r} is empty")
    header_index = raw_rows.index(header_row)

    excluded = {normalize_cell(name).lower() for name in excluded_columns}
    levels = [
        {"attr": column_to_attr(title), "title": title, "column": column}
        for column, title in enumerate(header_row)
        if title and normalize_cell(title).lower() not in excluded
    ]
    if not levels:
        raise TaxonomyStandardError(f"Sheet {sheet_name!r} has no annotatable rank columns")

    seen: set[tuple[str, ...]] = set()
    rows: list[list[str]] = []
    for raw in raw_rows[header_index + 1:]:
        record = tuple(raw[level["column"]] if level["column"] < len(raw) else "" for level in levels)
        if not any(record) or record in seen:
            continue
        seen.add(record)
        rows.append(list(record))

    return {
        "sheet": sheet_name,
        "levels": [{"attr": level["attr"], "title": level["title"]} for level in levels],
        "rows": rows,
    }


# ---------------------------------------------------------------------------
# Cached access
# ---------------------------------------------------------------------------

_cache: dict[tuple[str, str], tuple[tuple, dict]] = {}


def _settings() -> tuple[str, str, tuple[str, ...]]:
    path = os.environ.get("CVAT_TAXONOMY_STANDARD_PATH", DEFAULT_STANDARD_PATH)
    sheet = os.environ.get("CVAT_TAXONOMY_STANDARD_SHEET", DEFAULT_SHEET_NAME)
    raw_excluded = os.environ.get("CVAT_TAXONOMY_EXCLUDE_COLUMNS")
    excluded = (
        tuple(name.strip() for name in raw_excluded.split(",") if name.strip())
        if raw_excluded is not None
        else DEFAULT_EXCLUDED_COLUMNS
    )
    return path, sheet, excluded


def get_standard() -> dict:
    """Return the parsed standard, re-reading it whenever the file changes on disk."""
    path, sheet, excluded = _settings()

    try:
        stat = os.stat(path)
    except OSError as exc:
        raise TaxonomyStandardError(f"Cannot access the taxonomy standard at {path}: {exc}") from exc

    fingerprint = (stat.st_mtime_ns, stat.st_size)
    cached = _cache.get((path, sheet))
    if cached and cached[0] == fingerprint:
        return cached[1]

    standard = read_standard(path, sheet, excluded)
    standard["version"] = f"{stat.st_mtime_ns}-{stat.st_size}"
    _cache[(path, sheet)] = (fingerprint, standard)
    return standard


# ---------------------------------------------------------------------------
# CLI (used by the verification step and for eyeballing a new sheet)
# ---------------------------------------------------------------------------

def _main(argv: list[str]) -> int:
    import argparse

    parser = argparse.ArgumentParser(description="Dump the parsed taxonomic standard as JSON.")
    parser.add_argument("path", nargs="?", default=_settings()[0])
    parser.add_argument("--sheet", default=_settings()[1])
    parser.add_argument("--summary", action="store_true", help="Print a per-rank summary instead of JSON.")
    args = parser.parse_args(argv)

    standard = read_standard(args.path, args.sheet)

    if not args.summary:
        print(json.dumps(standard, ensure_ascii=False, indent=2))
        return 0

    rows = standard["rows"]
    print(f"sheet={standard['sheet']} levels={len(standard['levels'])} rows={len(rows)}")
    for index, level in enumerate(standard["levels"]):
        values = {row[index] for row in rows if row[index]}
        empty = sum(1 for row in rows if not row[index])
        print(f"  {level['attr']:24s} ({level['title']:24s}) unique={len(values):4d} empty={empty:4d}")
    return 0


if __name__ == "__main__":
    import sys

    raise SystemExit(_main(sys.argv[1:]))
