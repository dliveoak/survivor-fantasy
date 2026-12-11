"""Builds data/backup-latest.json from the Survivor Stats DB spreadsheet.

The site normally reads the survivoR dataset straight from GitHub. When survivoR hasn't been
updated for over 10 days, it falls back to this file, which holds the same tables (same column
names) for the most recent US seasons, taken from https://survivorstatsdb.com/download.

Run by .github/workflows/backup-data.yml every few hours. It can also be run by hand:
    pip install openpyxl defusedxml
    python scripts/build_backup_data.py

The file only changes when the spreadsheet does, so the workflow only commits real updates.
"""
import datetime as dt
import json
import os
import sys
import tempfile
import urllib.request

import openpyxl  # with defusedxml installed, openpyxl parses the workbook's XML safely

URL = "https://survivorstatsdb.com/data/survivoR.xlsx"
OUT = os.path.join(os.path.dirname(__file__), "..", "data", "backup-latest.json")
N_SEASONS = 2  # newest US seasons to keep (the current one, plus the last for context)

# spreadsheet sheet -> survivoR table name the site uses
SHEETS = {
    "Castaways": "castaways",
    "Castaway Details": "castaway_details",
    "Season Summary": "season_summary",
    "Episodes": "episodes",
    "Challenge Results": "challenge_results",
    "Vote History": "vote_history",
    "Advantage Movement": "advantage_movement",
    "Advantage Details": "advantage_details",
    "Journeys": "journeys",
    "Tribe Colours": "tribe_colours",
    "Confessionals": "confessionals",
}


def previous():
    try:
        with open(OUT, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def download(last_modified):
    req = urllib.request.Request(URL, headers={"User-Agent": "survivor-fantasy-backup/1.0"})
    if last_modified:
        req.add_header("If-Modified-Since", last_modified)
    try:
        res = urllib.request.urlopen(req, timeout=120)
    except urllib.error.HTTPError as e:
        if e.code == 304:
            return None, last_modified
        raise
    fd, path = tempfile.mkstemp(suffix=".xlsx")
    with os.fdopen(fd, "wb") as f:
        while chunk := res.read(1 << 20):
            f.write(chunk)
    return path, res.headers.get("Last-Modified")


def clean(v):
    """Match survivoR's JSON: whole numbers as ints, dates as YYYY-MM-DD, blanks dropped."""
    if v is None or v == "":
        return None
    if isinstance(v, bool):
        return v
    if isinstance(v, float):
        if v != v:  # NaN
            return None
        return int(v) if v.is_integer() else v
    if isinstance(v, (dt.datetime, dt.date)):
        return v.strftime("%Y-%m-%d")
    if isinstance(v, str):
        s = v.strip()
        if s.upper() in ("NA", "NAN"):
            return None
        if s.upper() in ("TRUE", "FALSE"):
            return s.upper() == "TRUE"
        return s
    return v


def read_sheet(wb, name):
    ws = wb[name]
    ws.reset_dimensions()  # the file's stated sheet size is wrong (A1), which would cut reading short
    rows = ws.iter_rows(values_only=True)
    header = [h for h in next(rows)]
    out = []
    for r in rows:
        rec = {}
        for k, v in zip(header, r):
            if k is None:
                continue
            v = clean(v)
            if v is not None:
                rec[k] = v
        if rec:
            out.append(rec)
    return out


def season_num(vs):
    digits = "".join(ch for ch in vs if ch.isdigit())
    return int(digits) if digits else -1


def build(path, last_modified):
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    missing = [s for s in SHEETS if s not in wb.sheetnames]
    if missing:
        sys.exit(f"Spreadsheet is missing sheets: {missing}")
    try:
        tables = {SHEETS[s]: read_sheet(wb, s) for s in SHEETS}
    finally:
        wb.close()

    us = sorted({r["version_season"] for r in tables["castaways"] if r.get("version") == "US"}, key=season_num)
    keep = us[-N_SEASONS:]
    if not keep:
        sys.exit("No US seasons found in the spreadsheet")
    ids = {r["castaway_id"] for r in tables["castaways"] if r.get("version_season") in keep}
    for t, rows in tables.items():
        if t == "castaway_details":
            tables[t] = [r for r in rows if r.get("castaway_id") in ids]
        else:
            tables[t] = [r for r in rows if r.get("version_season") in keep]

    latest = {}
    for vs in keep:
        eps = [r["episode"] for t in ("vote_history", "challenge_results", "confessionals")
               for r in tables[t] if r.get("version_season") == vs and isinstance(r.get("episode"), int)]
        latest[vs] = max(eps) if eps else 0
    for t in ("castaways", "challenge_results", "vote_history"):
        if not any(r.get("version_season") == keep[-1] for r in tables[t]):
            sys.exit(f"No {keep[-1]} rows in {t}; refusing to write a partial file")

    return {
        "source": "Survivor Stats DB",
        "url": "https://survivorstatsdb.com/download",
        "lastModified": last_modified,
        "seasons": keep,
        "latestEpisode": latest,
        "tables": tables,
    }


def main():
    prev = previous()
    path, last_modified = download(prev and prev.get("lastModified"))
    if path is None:
        print("Spreadsheet unchanged since", last_modified)
        return
    try:
        data = build(path, last_modified)
    finally:
        os.remove(path)
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    print("Wrote", os.path.normpath(OUT), "seasons", data["seasons"], "through", data["latestEpisode"])


if __name__ == "__main__":
    main()
