---
name: print-ready-check
description: Check that a 3D-printable part you designed (CadQuery, build123d, OpenSCAD or any STL) will really print before you show it or send it to a printer. You get a verdict, each failure with a fix and its coordinates, the best orientation, and print time and grams. Use whenever you create or change a part meant for 3D printing, when the user asks "will this print?", "is it print-ready?", or "how long will it take to print?", or before you hand over an STL, 3MF or G-code.
---

# Print-ready check

A model that looks right in code can still fail on the printer: walls thinner than the nozzle, open
edges, a part too big for the bed, overhangs that sag, a sphere with no flat face to stand on, or an
inch export read as millimetres. This skill sends the part to a free checker and loops on the fixes
until it is ready. The checker is tuned for FDM printing with a 0.4 mm nozzle.
Its rules hold for most 0.4 mm FDM printers.

```
design → export STL → scripts/check.py → read verdict → fix the code → re-export → check again → hand over
```

## 1. Export an STL locally

The checker never runs your Python, so export on this machine first:

- **CadQuery**: `cq.exporters.export(result, "part.stl", tolerance=0.01, angularTolerance=0.1)`
- **build123d**: `export_stl(part, "part.stl")`
- **OpenSCAD**: `openscad -o part.stl part.scad` (or send the .scad itself if it has no import, include or use)
- Export in **millimetres**. If the model is in inches, pass `--units in`.
- **Image-to-3D models** (a GLB from Hunyuan3D, Meshy, Tripo or TRELLIS): send the GLB as it is with one real measurement, `--real-size "4 in"` (height unless `--real-size-axis` says width, depth or longest). Ask your person how big it should be; never guess. Walls under 1.2 mm are flagged on these.

## 2. Check it

```bash
python3 scripts/check.py part.stl                  # PETG, mm
python3 scripts/check.py part.stl --material PLA --units in
python3 scripts/check.py part.scad                 # OpenSCAD source, if the server can render it
```

Say how the part will be used, so the check can judge it and the estimate matches:

```bash
python3 scripts/check.py bracket.stl --strength strong --load-axis z     # it carries load along Z
python3 scripts/check.py lid.stl --cosmetic-face +z --hole-fit slide      # the top shows, pins slide in its holes
python3 scripts/check.py mount.stl --inserts 4 --insert-size M3 --quantity 10
python3 scripts/check.py part.stl --infill-pct 40 --walls 4 --layer-mm 0.16   # expert overrides
```

Pick `--strength` and `--load-axis` whenever the part takes load. FDM parts are weakest between layers.
The check then picks a way up that keeps the layers from splitting, and warns when it can't (`strength_direction`).
`--cosmetic-face` keeps the visible face off the supports (`cosmetic_face`). `--hole-fit` checks hole clearances
(`holes`).

The script needs only the Python standard library. It prints a short summary and writes the full report
to `part.print-ready.json`. It exits 0 when the part is ready, 1 when it prints with warnings, and 2 when
it is not ready or the check could not run. Set `PRINT_READY_URL` to use another server.

Agents that speak MCP can call the tool `check_print_ready` on `<server>/mcp` instead. It needs no token.
Send `stl_base64` or `source`.

## 3. Read the report

- `verdict`: `ready`, `ready_with_warnings`, `not_ready`, `needs_mesh` (you sent code: export an STL), or `needs_size` (a GLB or other unitless AI mesh: ask your person how big it should be and pass `--real-size "4 in"`).
- `checks[]`: `code`, `status` (pass, warn, fail), `detail`, `fix`, and for thin walls and gaps `where.box_mm`
  and `where.points_mm`, which give the coordinates of the problem in your model's own frame. Use them to find
  the feature in your code.
- `orientation`: the best way up, with `openscad` (`rotate([...])`) and `cadquery` (`.rotate(...)`). Rotate the
  part in your code if you hand over a print-ready file. Otherwise tell the person which face goes down.
- `estimate`: `time`, `grams`, `support_grams`. When `source` is `estimate` (±30%), say so. When it is `slicer`,
  the numbers come from a real slicer run.
- `report_url`: a page with the same report for a person. Include it when you hand over.
- `ai_fix`: an optional AI-drafted code change. Treat it as a suggestion, not as a check.

## 4. Fix, then check again

Fix every `fail`. Fix a `warn` unless the person's intent explains it, for example separate parts on
purpose or a deliberately thin flexure. Then say so. Typical fixes:

| Check | Usual fix in code |
|---|---|
| thin_walls | Make walls at least 0.8 mm, and 1.2 mm or more where they take load |
| watertight | Union the bodies; in OpenSCAD, overlap touching parts by 0.01 mm |
| one_piece | Overlap the parts by at least 0.2 mm and union them, or confirm separate parts are meant |
| fits_bed | Scale down to the % given, or split the part with pins or a dovetail (0.2 mm clearance) |
| overhangs | Change fillets on downward-facing edges to 45° chamfers; use teardrop holes |
| bed_contact | Add a flat of at least 6 × 6 mm on the bottom |
| gaps | Leave 0.3 mm or more between faces that must stay apart |
| units | Export in mm, or pass `--units in` |
| strength_direction | Re-orient or redesign so the load runs along the layers, not across them |
| cosmetic_face | Put the visible face up, or away from the plate and the supports |
| holes | Size the holes for the fit given (press, slide or loose) |

Stop when the verdict is `ready`, or when every warning that remains is intended and explained.
Re-check after every change: fixes interact. A thicker wall can push the part off the bed.

## 5. Hand over

Tell the person: the verdict, the size in inches and mm, the way up, the time and grams (and whether they are
an estimate), any warnings you kept and why, and the `report_url`.
