#!/usr/bin/env python3
"""attach_pr.py: puts a finished demo in a pull request's description, as an inline player.

    python3 attach_pr.py /tmp/demos/pr-123/filter-reset.mp4 --repo owner/name --pr 123 \\
        --summary "Clearing one filter no longer resets the others."  [--dry-run]

Adds a "Demo" section between two hidden markers and leaves the rest of the description alone. Running it
again replaces that section, so a re-recorded demo never piles up. Uploads with `gh pr edit --attach`
(gh 2.99 or later). When the file was uploaded another way, pass its address and nothing is uploaded:

    python3 attach_pr.py <mp4> --repo owner/name --pr 123 --summary "..." --url https://github.com/user-attachments/assets/<id>

Refuses when the demo was recorded from a different commit than the PR's head (--allow-stale overrides).
"""
import argparse, json, pathlib, re, subprocess, sys

START, END = "<!-- demo-capture:start -->", "<!-- demo-capture:end -->"
ASSET = r"https://github\.com/user-attachments/assets/[\w-]+"


def gh(*args, stdin=None, cwd=None):
    r = subprocess.run(["gh", *args], input=stdin, capture_output=True, text=True, cwd=cwd)
    if r.returncode:
        raise RuntimeError((r.stderr or r.stdout).strip())
    return r.stdout


def splice(body, section):
    """The description with the demo section added, or replaced where it already is."""
    block = f"{START}\n{section}\n{END}"
    if body.count(START) > 1 or body.count(START) != body.count(END) or (START in body and body.index(START) > body.index(END)):
        sys.exit("the description's demo markers are damaged; fix them by hand first")
    if START in body:
        return body[:body.index(START)] + block + body[body.index(END) + len(END):]
    return f"{body.rstrip()}\n\n{block}\n" if body.strip() else block + "\n"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("video")
    ap.add_argument("--repo", required=True)
    ap.add_argument("--pr", required=True, type=int)
    ap.add_argument("--summary", required=True, help="one line on what the demo proves")
    ap.add_argument("--url", help="address of a copy already uploaded to GitHub")
    ap.add_argument("--allow-stale", action="store_true")
    ap.add_argument("--dry-run", action="store_true", help="print the new description and change nothing")
    a = ap.parse_args()

    video = pathlib.Path(a.video).resolve()
    if not video.is_file():
        sys.exit(f"no video at {video}")
    if a.url and not re.fullmatch(ASSET, a.url):
        sys.exit("--url must be a https://github.com/user-attachments/assets/... address; anything else shows as a link, not a player")
    mb = video.stat().st_size / 1e6
    if mb > 10 and not a.url:
        print(f"! {mb:.1f} MB: GitHub takes videos over 10 MB only in repositories on a paid plan", file=sys.stderr)

    pull = f"repos/{a.repo}/pulls/{a.pr}"
    try:
        pr = json.loads(gh("api", pull))
    except RuntimeError as e:
        sys.exit(f"could not read the PR: {e}")
    head, body = pr["head"]["sha"], (pr["body"] or "").replace("\r\n", "\n")
    take = video.parent / "take.json"
    sha = ((json.loads(take.read_text()).get("pr") or {}).get("sha") or "") if take.exists() else ""
    if not sha:
        print("! the storyboard has no pr.sha, so the demo can't be checked against the PR's head", file=sys.stderr)
    elif not head.startswith(sha) and not a.allow_stale:
        sys.exit(f"the demo shows {sha[:7]} but the PR is at {head[:7]}; record it again, or pass --allow-stale if the new commits don't touch what it shows")

    # The video must sit alone in its own paragraph to render as a player.
    media = a.url or f"![demo](./{video.name})"
    note = f"<sub>Recorded from the running app{f' at {sha[:7]}' if sha else ''}, with demo data.</sub>"
    new = splice(body, f"## Demo\n\n{a.summary.strip()}\n\n{media}\n\n{note}")
    if a.dry_run:
        print(new)
        return

    def patch(text):
        gh("api", "-X", "PATCH", pull, "--input", "-", stdin=json.dumps({"body": text}))

    try:
        if a.url:
            patch(new)
        else:
            if "--attach" not in subprocess.run(["gh", "pr", "edit", "--help"], capture_output=True, text=True).stdout:
                sys.exit("this gh has no --attach: update to 2.99 or later, or upload the file another way and pass --url (see references/attach-to-pr.md)")
            md = video.parent / "pr-body.md"
            md.write_text(new)
            gh("pr", "edit", str(a.pr), "--repo", a.repo, "--body-file", md.name, "--attach", f"./{video.name}", cwd=video.parent)
    except RuntimeError as e:
        now = (json.loads(gh("api", pull))["body"] or "")
        if f"](./{video.name})" in now:
            patch(body)          # never leave a broken local path in the description
        sys.exit(f"not attached: {e}\nThe description is as it was. See references/attach-to-pr.md for the other ways.")

    now = (json.loads(gh("api", pull))["body"] or "")
    section = now[now.find(START):now.find(END)] if START in now and END in now else ""
    if not re.search(ASSET, section):
        sys.exit(f"the edit went through but the Demo section has no uploaded video; check {pr['html_url']}")
    print(f"attached: {pr['html_url']}")


if __name__ == "__main__":
    main()
