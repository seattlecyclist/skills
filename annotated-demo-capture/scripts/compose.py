#!/usr/bin/env python3
"""compose.py: cuts a take from capture.cjs into the finished demo.

    python3 compose.py /tmp/demos/pr-123 --name filter-reset [--fps 30] [--wpm 200] [--max-mb 9.5]

Reads <dir>/take.json, footage/ and cards/ and writes:
    <dir>/<name>.mp4     H.264, silent. Live footage with cursor, click ripples, zoom and captions,
                         freezing into an annotated callout for as long as it takes to read.
    <dir>/sheet.png      contact sheet with a time stamp on every tile, to check before sharing

--max-mb keeps the file under GitHub's 10 MB limit for videos on free plans by compressing harder.
Needs Pillow and ffmpeg.
"""
import argparse, bisect, functools, io, json, math, pathlib, re, subprocess, sys

from PIL import Image, ImageDraw, ImageFont

LEAD, ZOOM_S, RIPPLE_S, FAST_S = 0.35, 0.6, 0.5, 0.8


def read_seconds(text, wpm, base=1.2, lo=2.2, hi=9.0):
    return min(hi, max(lo, base + len(re.sub(r"<[^>]+>", " ", text).split()) * 60 / wpm))


def ease(k):
    k = min(1.0, max(0.0, k))
    return k * k * (3 - 2 * k)


def cursor_image(size=30, s=8):
    pts = [(0, 0), (0, 17), (4, 13.4), (6.6, 19.4), (9.4, 18.2), (6.9, 12.4), (12.2, 12.4)]
    k = size / 22 * s
    im = Image.new("RGBA", (size * s, size * s))
    p = [((x + 1.5) * k, (y + 1.5) * k) for x, y in pts]
    d = ImageDraw.Draw(im)
    d.polygon(p, fill="#111111")
    d.line(p + p[:2], fill="white", width=int(1.7 * k), joint="curve")
    return im.resize((size, size), Image.LANCZOS)


class Take:
    def __init__(self, root, wpm):
        self.root, self.wpm = root, wpm
        self.data = json.loads((root / "take.json").read_text())
        v = self.data["viewport"]
        self.W, self.H = v["width"] // 2 * 2, v["height"] // 2 * 2
        self.times = [f["t"] for f in self.data["frames"]]
        self.accent = self.data["theme"]["accent"]
        self.cursor = cursor_image()

    @functools.lru_cache(maxsize=6)
    def load(self, rel):
        return Image.open(self.root / rel).convert("RGB")

    @functools.lru_cache(maxsize=32)
    def overlay(self, rel):
        return Image.open(self.root / rel).convert("RGBA")

    def footage(self, t):
        i = max(0, bisect.bisect_right(self.times, t) - 1)
        return "footage/" + self.data["frames"][i]["file"]

    def fit(self, rel, box=None, size=None):
        """Part of a picture (box in page pixels) scaled to size."""
        im, size = self.load(rel), size or (self.W, self.H)
        k = im.width / self.data["viewport"]["width"]
        box = tuple(min(lim, max(0, v * k)) for v, lim in zip(box or (0, 0, self.W, self.H), im.size * 2))
        return im.resize(size, Image.BICUBIC, box=box)


class Card:
    """A still: a title card or an annotated callout, held for its reading time."""
    def __init__(self, take, c):
        self.take, self.c = take, c
        self.dur = read_seconds(f"{c['title']} {c['body']}", take.wpm)
        self.samples = [0]

    def key(self, t):
        return 0

    def render(self, t):
        return self.take.fit("cards/" + self.c["card"])


class Live:
    def __init__(self, take, c, honest=False):
        """honest: no fast-forward, zoom or caption; for the panes of a comparison."""
        self.take, self.c = take, c
        self.zoom = 1 if honest else float(c["zoom"])
        self.parts, s, t = [], LEAD, c["t0"]          # (story start, story length, source start, source end, badge)
        for w in [] if honest else c["waits"]:
            self.parts.append((s, (w["t0"] - t) / 1000, t, w["t0"], None)); s += (w["t0"] - t) / 1000
            self.parts.append((s, FAST_S, w["t0"], w["t1"], w["badge"])); s += FAST_S
            t = w["t1"]
        self.parts.append((s, (c["t1"] - t) / 1000, t, c["t1"], None)); s += (c["t1"] - t) / 1000
        self.say = None if honest else c.get("say_card")
        self.dur = max(s + (ZOOM_S if self.zoom > 1 else 0), read_seconds(c["say"], take.wpm, base=0.8, lo=1.8) if self.say else 0)
        if self.zoom > 1:
            self.dur = max(self.dur, LEAD + 2 * ZOOM_S + 1)
        self.samples = [self.dur * k for k in (0.2, 0.55, 0.9)]
        self.times = [p["t"] for p in c["path"]]
        ys = [b["y"] + b["height"] for b in c["targets"]]
        self.top = bool(ys) and max(ys) > take.H - 130
        if c["targets"]:
            self.focus = [sum(b[a] + b[d] / 2 for b in c["targets"]) / len(c["targets"]) for a, d in (("x", "width"), ("y", "height"))]
        else:
            self.focus = [take.W / 2, take.H / 2]

    def source(self, t):
        for s, d, a, b, badge in self.parts:
            if t < s + d:
                return a + (b - a) * max(0, t - s) / d, badge
        return self.c["t1"], None

    def camera(self, t):
        z = 1 + (self.zoom - 1) * min(ease((t - LEAD) / ZOOM_S), ease((self.dur - t) / ZOOM_S))
        W, H = self.take.W, self.take.H
        w, h = W / z, H / z
        x = min(W - w, max(0, self.focus[0] - w / 2))
        y = min(H - h, max(0, self.focus[1] - h / 2))
        return x, y, w, h

    def pointer(self, src):
        p, i = self.c["path"], bisect.bisect_right(self.times, src)
        if i == 0 or i == len(p):
            q = p[min(i, len(p) - 1)]
            return q["x"], q["y"]
        a, b = p[i - 1], p[i]
        k = (src - a["t"]) / max(1, b["t"] - a["t"]) if b["t"] - a["t"] < 100 else 0   # long gap: resting
        return a["x"] + (b["x"] - a["x"]) * k, a["y"] + (b["y"] - a["y"]) * k

    def key(self, t):
        src, badge = self.source(t)
        rip = [round((src - q["t"]) / 1000, 2) for q in self.c["presses"] if 0 <= src - q["t"] < RIPPLE_S * 1000]
        cam = tuple(round(v, 2) for v in self.camera(t))
        fade = round(self.fade(t), 2) if self.say else 0
        return self.take.footage(src), tuple(round(v, 1) for v in self.pointer(src)), tuple(rip), cam, fade, badge

    def fade(self, t):
        return min(ease(t / 0.2), 1)

    def render(self, t, box=None, size=None):
        take, (src, badge) = self.take, self.source(t)
        x, y, w, h = box or self.camera(t)
        W, H = size or (take.W, take.H)
        im = take.fit(take.footage(src), (x, y, x + w, y + h), (W, H))
        k = W / w
        for q in self.c["presses"]:
            a = (src - q["t"]) / 1000 / RIPPLE_S
            if 0 <= a < 1:
                self.ripple(im, (q["x"] - x) * k, (q["y"] - y) * k, a, k)
        px, py = self.pointer(src)
        im.paste(take.cursor, (round((px - x) * k) - 2, round((py - y) * k) - 2), take.cursor)
        if self.say:
            c = take.overlay("cards/" + self.say)
            a = c.getchannel("A").point(lambda v, f=self.fade(t): int(v * f))
            im.paste(c, ((W - c.width) // 2, 28 if self.top else H - c.height - 32), a)
        if badge:
            b = take.overlay("cards/" + badge)
            im.paste(b, (W - b.width - 28, H - b.height - 28 if self.top else 28), b)
        return im

    def ripple(self, im, x, y, a, k):
        s, r = 4, (8 + 26 * ease(a)) * min(k, 1.5)
        n = int(r + 6)
        m = Image.new("L", (2 * n * s, 2 * n * s))
        ImageDraw.Draw(m).ellipse([(n - r) * s, (n - r) * s, (n + r) * s, (n + r) * s], outline=int(255 * (1 - a)), fill=int(80 * (1 - a)), width=4 * s)
        im.paste(self.take.accent, (round(x) - n, round(y) - n), m.resize((2 * n, 2 * n), Image.LANCZOS))


class Compare:
    """Two earlier steps side by side: their live action plays in real time, then the results hold."""
    def __init__(self, take, c):
        self.take, self.c = take, c
        clips = take.data["clips"]
        self.sides = []
        call = {n: next(x for x in clips if x["kind"] == "callout" and x["id"] == c[n]) for n in ("before", "after")}
        pw, ph = c["panes"][0][2:]
        # Same magnification on both sides, or the comparison would lie about size.
        need = max(max(x["box"]["width"] + 48, (x["box"]["height"] + 48) * pw / ph) for x in call.values())
        films = {n: next((l for l in clips if l["kind"] == "live" and l["step"] == x["step"]), None) for n, x in call.items()}
        views = {n: self.union([x["box"]] + (films[n]["targets"] if films[n] else [])) for n, x in call.items()}
        # Show the clicks as well as the result when both fit in a pane.
        if max(max(v["width"] + 48, (v["height"] + 48) * pw / ph) for v in views.values()) <= take.H * pw / ph:
            need = max(max(v["width"] + 48, (v["height"] + 48) * pw / ph) for v in views.values())
        else:
            views = {n: x["box"] for n, x in call.items()}
        w = take.W if c["full"] else min(take.W, max(need, take.W * 0.4))
        h = w * ph / pw
        if h > take.H:
            h, w = take.H, take.H * pw / ph
        for n, x in call.items():
            b, film = views[n], films[n]
            left = min(take.W - w, max(0, b["x"] + b["width"] / 2 - w / 2))
            top = min(take.H - h, max(0, b["y"] + b["height"] / 2 - h / 2))
            self.sides.append(((left, top, w, h), x, Live(take, film, honest=True) if film else None))
        self.play = max([l.dur for *_, l in self.sides if l] or [0])
        self.dur = self.play + read_seconds(f"{c['title']} {c['body']}", take.wpm, lo=3)
        self.samples = [self.play / 2, self.dur] if self.play else [0]

    @staticmethod
    def union(boxes):
        x, y = min(b["x"] for b in boxes), min(b["y"] for b in boxes)
        return {"x": x, "y": y, "width": max(b["x"] + b["width"] for b in boxes) - x, "height": max(b["y"] + b["height"] for b in boxes) - y}

    def key(self, t):
        return tuple(l.key(min(t, l.dur)) if l and t < l.dur else 0 for *_, l in self.sides)

    def render(self, t):
        im = self.take.fit("cards/" + self.c["card"])
        for (x, y, pw, ph), (box, call, l) in zip(self.c["panes"], self.sides):
            if l and t < l.dur:
                pane = l.render(t, box, (pw, ph))
            else:
                pane = self.take.fit("cards/" + call["clean"], (box[0], box[1], box[0] + box[2], box[1] + box[3]), (pw, ph))
            m = Image.new("L", (pw * 2, ph * 2))
            ImageDraw.Draw(m).rounded_rectangle([0, 0, pw * 2 - 1, ph * 2 - 1], 24, fill=255)
            im.paste(pane, (x, y), m.resize((pw, ph), Image.LANCZOS))
        return im


def story(clips, fps, starts):
    """Yields (time, image), reusing the last image while nothing on screen changes, and notes when
    each clip starts in starts."""
    n = 0
    for i, c in enumerate(clips):
        if i:
            a = clips[i - 1]
            steps = 0 if isinstance(a, Live) and isinstance(c, Live) else round(0.3 * fps)
            if steps:
                A, B = a.render(a.dur), c.render(0)
                for k in range(steps):
                    yield n / fps, Image.blend(A, B, ease((k + 1) / (steps + 1)))
                    n += 1
        last = im = None
        starts[i] = n / fps
        for k in range(max(1, round(c.dur * fps))):
            key = c.key(k / fps)
            if im is None or key != last:
                im, last = c.render(k / fps), key
            yield n / fps, im
            n += 1


def encode(src, dest, crf):
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(src), "-an", "-c:v", "libx264", "-preset", "medium", "-crf", str(crf),
                    "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-map_metadata", "-1", str(dest)], check=True)


def sheet(tiles, dest, cols=4, w=480):
    h = round(w * tiles[0][1].height / tiles[0][1].width)
    bar = 26
    out = Image.new("RGB", (cols * w, math.ceil(len(tiles) / cols) * (h + bar)), "black")
    draw, font = ImageDraw.Draw(out), ImageFont.load_default(16)
    for i, (label, im) in enumerate(tiles):
        x, y = i % cols * w, i // cols * (h + bar)
        draw.text((x + 6, y + 4), label, fill="white", font=font)
        out.paste(im.resize((w - 4, h), Image.LANCZOS), (x, y + bar))
    out.save(dest)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("dir")
    ap.add_argument("--name", default="demo")
    ap.add_argument("--fps", type=int, default=30)
    ap.add_argument("--wpm", type=float, default=200, help="reading speed that sets how long callouts hold")
    ap.add_argument("--crf", type=int, default=20)
    ap.add_argument("--max-mb", type=float, default=9.5)
    a = ap.parse_args()
    root = pathlib.Path(a.dir).resolve()
    if not (root / "take.json").exists():
        sys.exit(f"no take.json in {root}; run capture.cjs first (it writes none when a step fails)")
    take = Take(root, a.wpm)
    clips = [{"live": Live, "compare": Compare}.get(c["kind"], Card)(take, c) for c in take.data["clips"]]
    if not clips:
        sys.exit("the take has no clips")

    master, dest = root / ".master.mkv", root / f"{a.name}.mp4"
    ff = subprocess.Popen(["ffmpeg", "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{take.W}x{take.H}", "-r", str(a.fps),
                           "-i", "-", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "8", "-pix_fmt", "yuv420p", str(master)], stdin=subprocess.PIPE)
    starts, last, raw = {}, None, b""
    for t, im in story(clips, a.fps, starts):
        if im is not last:
            last, raw = im, im.tobytes()
        ff.stdin.write(raw)
    ff.stdin.close()
    if ff.wait():
        sys.exit("ffmpeg failed")

    crf = a.crf
    encode(master, dest, crf)
    while dest.stat().st_size > a.max_mb * 1e6 and crf < 34:
        crf += 3
        encode(master, dest, crf)
    master.unlink()

    # Tiles come out of the finished file, so the sheet shows what a viewer will see.
    tiles = []
    for i, c in enumerate(clips):
        for s in c.samples:
            at = min(starts[i] + s, t)
            png = subprocess.run(["ffmpeg", "-loglevel", "error", "-ss", f"{at:.3f}", "-i", str(dest), "-frames:v", "1", "-f", "image2pipe", "-c:v", "ppm", "-"],
                                 capture_output=True, check=True).stdout
            if png:
                tiles.append((f"{at:.1f}s {take.data['clips'][i]['kind']}", Image.open(io.BytesIO(png))))
    sheet(tiles, root / "sheet.png")
    mb = dest.stat().st_size / 1e6
    print(f"{dest}  {t + 1 / a.fps:.1f}s  {mb:.1f} MB  crf {crf}\n{root / 'sheet.png'}")
    if mb > a.max_mb:
        print(f"! still over {a.max_mb} MB: cut steps or lower --fps", file=sys.stderr)
    if t > 90:
        print("! over 90 s: reviewers will skip it, so cut or split", file=sys.stderr)


if __name__ == "__main__":
    main()
