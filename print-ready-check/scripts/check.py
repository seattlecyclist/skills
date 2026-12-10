#!/usr/bin/env python3
"""Send an STL (or OpenSCAD source) to the print-ready checker and print the verdict.

    python3 check.py part.stl [--material PETG|PLA|TPU] [--units mm|in] [--strength strong] [--load-axis z] ...

Print settings (all optional): --colour, --strength light|standard|strong, --finish draft|standard|fine,
--quantity N, --load-axis x|y|z, --cosmetic-face +z, --hole-fit as_modelled|press|slide|loose,
--inserts N, --insert-size M3, and expert overrides --infill-pct, --walls, --layer-mm.
A GLB (or unitless OBJ) from an image-to-3D tool needs one real measurement:
    python3 check.py model.glb --real-size "4 in" [--real-size-axis height|width|depth|longest]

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

DEFAULT_URL = "https://partwire.mikeporter.ai"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("file", help="part.stl (binary or ASCII), .3mf, .obj, .step, .glb or part.scad")
    ap.add_argument("--material", default="PETG", choices=["PETG", "PLA", "TPU"])
    ap.add_argument("--units", default="mm", choices=["mm", "in"])
    ap.add_argument("--no-slice", action="store_true", help="skip the real slicer even if the server has it (faster)")
    for flag, kw in [("--colour", {}), ("--strength", {"choices": ["light", "standard", "strong"]}),
                     ("--finish", {"choices": ["draft", "standard", "fine"]}), ("--quantity", {"type": int}),
                     ("--load-axis", {"choices": ["x", "y", "z"]}), ("--cosmetic-face", {"choices": ["+x", "-x", "+y", "-y", "+z", "-z"]}),
                     ("--hole-fit", {"choices": ["as_modelled", "press", "slide", "loose"]}), ("--inserts", {"type": int}),
                     ("--insert-size", {}), ("--infill-pct", {"type": int}), ("--walls", {"type": int}), ("--layer-mm", {"type": float}),
                     ("--real-size", {"help": 'one real measurement for a GLB/AI mesh, e.g. "4 in" or "100 mm"'}),
                     ("--real-size-axis", {"choices": ["height", "width", "depth", "longest"]})]:
        ap.add_argument(flag, **kw)
    ap.add_argument("--url", default=os.environ.get("PRINT_READY_URL", DEFAULT_URL))
    args = ap.parse_args()

    name = os.path.basename(args.file)
    with open(args.file, "rb") as f:
        data = f.read()
    body = {"filename": name, "material": args.material, "units": args.units, "slice": not args.no_slice}
    for key in ["colour", "strength", "finish", "quantity", "load_axis", "cosmetic_face", "hole_fit", "inserts", "insert_size", "infill_pct", "walls", "layer_mm", "real_size", "real_size_axis"]:
        if getattr(args, key) is not None:
            body[key] = getattr(args, key)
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
    total = report.get("total")
    if total:
        print(f"  Total for {total.get('quantity', '')}: {total.get('time', '')} {total.get('grams', '')} g".rstrip())
    if report.get("report_url"):
        print(f"  Report: {report['report_url']}")
    print(f"  Full JSON: {out}")
    return {"ready": 0, "ready_with_warnings": 1}.get(report.get("verdict"), 2)


if __name__ == "__main__":
    sys.exit(main())
