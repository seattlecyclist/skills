#!/usr/bin/env python3
"""Send an STL (or OpenSCAD source) to the print-ready checker and print the verdict.

    python3 check.py part.stl [--material PETG|PLA] [--units mm|in] [--no-slice] [--url URL]

Exit 0 = ready, 1 = ready with warnings, 2 = not ready / needs a mesh / error.
The full JSON report is written next to the file as <name>.print-ready.json.
Standard library only.
"""
import argparse
import base64
import json
import os
import sys
import urllib.error
import urllib.request

DEFAULT_URL = "https://3dprinter.mikeporter.ai"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("file", help="part.stl (binary or ASCII) or part.scad")
    ap.add_argument("--material", default="PETG", choices=["PETG", "PLA"])
    ap.add_argument("--units", default="mm", choices=["mm", "in"])
    ap.add_argument("--no-slice", action="store_true", help="skip the real slicer even if the server has it (faster)")
    ap.add_argument("--url", default=os.environ.get("PRINT_READY_URL", DEFAULT_URL))
    args = ap.parse_args()

    name = os.path.basename(args.file)
    with open(args.file, "rb") as f:
        data = f.read()
    body = {"filename": name, "material": args.material, "units": args.units, "slice": not args.no_slice}
    if name.lower().endswith(".scad"):
        body["source"] = data.decode("utf-8", "replace")
    elif name.lower().endswith(".py"):
        print("Export an STL first: we never send Python to the checker. CadQuery: cq.exporters.export(result, 'part.stl')")
        return 2
    else:
        body["stl_base64"] = base64.b64encode(data).decode()

    req = urllib.request.Request(args.url.rstrip("/") + "/api/print-ready", data=json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json", "Accept": "application/json",
                                          "User-Agent": "print-ready-check-skill/1"})
    try:
        with urllib.request.urlopen(req, timeout=180) as res:
            report = json.load(res)
    except urllib.error.HTTPError as e:
        try:
            msg = json.load(e).get("error", "")
        except Exception:
            msg = ""
        print(f"Check failed ({e.code}): {msg or e.reason}")
        return 2
    except urllib.error.URLError as e:
        print(f"Could not reach {args.url}: {e.reason}")
        return 2

    out = os.path.splitext(args.file)[0] + ".print-ready.json"
    with open(out, "w") as f:
        json.dump(report, f, indent=2)

    print(report.get("summary", ""))
    for c in report.get("checks", []):
        if c.get("status") == "pass":
            continue
        line = f"  {c['status'].upper():4} {c['code']}: {c.get('detail', '')}"
        where = (c.get("where") or {}).get("box_mm")
        if where:
            line += f"  [box {where[0]} to {where[1]} mm]"
        print(line)
        if c.get("fix"):
            print(f"       fix: {c['fix']}")
    o = report.get("orientation")
    if o and not o.get("as_modelled"):
        print(f"  Best way up: {o['up']} up -> OpenSCAD {o['openscad']}" + (f", CadQuery {o['cadquery']}" if o.get("cadquery") else ""))
    if report.get("report_url"):
        print(f"  Report: {report['report_url']}")
    print(f"  Full JSON: {out}")
    return {"ready": 0, "ready_with_warnings": 1}.get(report.get("verdict"), 2)


if __name__ == "__main__":
    sys.exit(main())
