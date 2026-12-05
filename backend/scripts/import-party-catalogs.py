"""Rebuild read-only party catalogs from the pinned public RMF PDF and FEP workbook ZIP.

Usage: python import-party-catalogs.py annex.pdf fedatarioconstitucionpm.zip output.json
Never execute workbook macros. No network or database access.
"""
import hashlib
import io
import json
import re
import sys
import zipfile
from pathlib import Path

import openpyxl
import pdfplumber


def compact(value):
    return " ".join((value or "").split())


def activities(path):
    rows = {}
    with pdfplumber.open(path) as pdf:
        assert len(pdf.pages) == 158
        last = group = subgroup = None
        for page in pdf.pages[1:-1]:
            expected = {w["text"] for w in page.extract_words() if w["text"].isdigit()
                        and 70 < w["x0"] < 100 and int(w["text"]) < 10000}
            actual = set()
            for table in page.find_tables():
                for raw in table.extract():
                    cells = [compact(v) for v in raw if v is not None]
                    headings = [v for v in cells if v.startswith(("Grupo:", "Subgrupo:"))]
                    if headings:
                        for val in headings:
                            if val.startswith("Grupo:"):
                                group, subgroup = val.partition(":")[2].strip(), None
                            else:
                                subgroup = val.partition(":")[2].strip()
                        last = None
                    elif cells[0].isdigit():
                        code, label = cells[:2]
                        assert label and code not in rows, (page.page_number, code)
                        rows[code] = {"clave": code, "descripcion": label, "grupo": group, "subgrupo": subgroup, "pagina": page.page_number}
                        last = rows[code]
                        actual.add(code)
                    elif len(cells) >= 3 and not cells[0] and cells[1] and last:
                        last["descripcion"] += " " + cells[1]
            if expected - actual:
                # Secondary coordinate audit reported for manual inspection.
                print("Revisar columna de clave", page.page_number, sorted(expected-actual), file=sys.stderr)
            page.close()
    assert rows["9"]["descripcion"] == "Siembra, cultivo y cosecha de maíz grano"
    return list(rows.values())


def trades(path):
    with zipfile.ZipFile(path) as z:
        book = openpyxl.load_workbook(io.BytesIO(z.read("FedatarioConstitucionPM_v4_4.xlsm")), read_only=True, data_only=True)
    result = []
    for (value,) in book["Combos"].iter_rows(min_col=7,max_col=7,values_only=True):
        if value is None:
            continue
        label, code = value.rsplit("||", 1)
        assert re.fullmatch(r"\d{7}", code) and label.strip()
        result.append({"clave": code, "descripcion": label.strip()})
    assert len({r["clave"] for r in result}) == len(result) == 136
    return result


if __name__ == "__main__":
    pdf, workbook, output = map(Path, sys.argv[1:])
    data = {"rmfSha256": hashlib.sha256(pdf.read_bytes()).hexdigest(),
            "fepSha256": hashlib.sha256(workbook.read_bytes()).hexdigest(),
            "actividades": activities(pdf), "giros": trades(workbook)}
    output.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
