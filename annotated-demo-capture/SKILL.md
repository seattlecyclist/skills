---
name: annotated-demo-capture
description: Film the work done in a pull request as a short annotated demo video and put it in the PR description. Live footage of the real running app (cursor, clicks, typing, zoom, sped-up waits) that freezes on each result with the element ringed and explained, before/after played side by side, private data blacked out, and every claim checked against the page while filming. Use for "demo this PR", "record what you built", "add a video to the PR", "before/after video of this change", "annotated demo capture". For a captioned slideshow of stills, or a bug walkthrough with no PR, use annotated-demo-video.
---

# Annotated demo capture

A reviewer should see what the PR changed without pulling the branch. The video alternates two things:

- **Live footage** of the real app: the cursor moves, clicks ripple, text is typed, long waits are fast-forwarded and labelled.
- **Callouts**: the footage freezes on the result, the element is ringed, the rest dims, and a card says what it means for as long as it takes to read.

`$DC` below is this skill's folder. A storyboard JSON drives everything: `capture.cjs` films it, `compose.py` cuts
the MP4, `attach_pr.py` puts it in the PR description. Watch `examples/checkout/output/demo.mp4` for the target.

```
read the PR → pick 1-3 claims → run the app (and the base branch) → storyboard → capture → read sheet.png → compose → attach
```

## 1. Read the PR and decide what to prove

```bash
gh pr view <N> --json title,body,headRefOid,baseRefName,files    # or: gh api repos/<owner>/<repo>/pulls/<N>
gh pr diff <N>
```

Write one to three claims, each something a viewer can see: "Changing a quantity now updates the discount." Take them
from the diff, not only from the PR's own description, and check that the UI you plan to film is reached by the changed code.

| The PR | Film |
|---|---|
| Fixes a bug, or changes existing behaviour | Before on the base branch, the same clicks after, then a `compare` |
| Adds something new | After only. A "before" of nothing is wasted seconds |
| Changes a server path with a visible result | Trigger it `off_camera`, film the result |
| Has nothing visible (refactor, API, schema) | No video. Say so and suggest the test output or console session that would prove it |
| Changes a desktop app, simulator or terminal | Not this skill: it films web pages. Open Capture records those |

Aim for 20 to 60 seconds. Leave out sign-in, navigation and anything the PR didn't touch.

## 2. Run the app

Film the PR's head commit, with nothing uncommitted, and put that commit in `pr.sha`. For a before, run the base
branch next to it from its own worktree and on its own port:

```bash
git fetch origin <base>
git worktree add /tmp/demos/pr-<N>-base "$(git merge-base origin/<base> HEAD)"
# install, start it on another port, and check that each URL serves the checkout you think it does
```

Both sides need the same data and viewport. If the PR has a migration, give the base its own database. Seed through the
app's own models with round numbers and made-up people. Never film real customer data; if some can't be avoided,
list its selectors in `redact`. Remove the worktree when you finish.

## 3. Write the storyboard

Work in `/tmp/demos/pr-<N>/`, never in the repo. Find selectors by reading the app's views or components.
`examples/checkout/storyboard.json` is a complete before/after. The shape (comments are for you; real files are plain JSON):

```jsonc
{
  "title": "Discount follows the cart",
  "pr": { "number": 123, "sha": "<head commit>" },    // shown on the title card, checked before attaching
  "base_url": "http://localhost:3001/cart",           // opened first; relative goto URLs resolve against it
  "redact": ["#account", "[data-email]"],             // blacked out in the page itself, on every screen
  "steps": [
    { "shot": { "type": "title", "title": "Discount follows the cart", "body": "The bug, then the fix." } },

    { "off_camera": true,                              // runs, but is never filmed: sign-in, seeding
      "do": [ { "action": "fill", "label": "Password", "value_env": "DEMO_PASSWORD" } ] },

    { "id": "before",
      "say": "Lena adds a second pair",                // caption over the live footage
      "zoom": 1.5,                                     // optional: moves in on what is being clicked, then out
      "do": [ { "action": "click", "role": "button", "name": "Add one Trail Runner 2" } ],
      "expect": { "selector": "#discount", "equals": "-$44.40" },      // filming stops here if this is false
      "shot": { "selector": "#discount", "target": "#totals", "chapter": "Before",
                "title": "Discount stuck at {{ #discount }}", "body": "20% of {{ #subtotal }} is $68.40." } },

    // ... the same clicks on the PR's build, with "id": "after" ...

    { "shot": { "type": "compare", "before": "before", "after": "after", "title": "Same click, right total" } }
  ]
}
```

Each step runs `do` live, checks `expect`, then freezes for `shot`. All three are optional.

**Rules**
- Open with a title card. It is the video's thumbnail on GitHub, so its title should state the change.
- **Every claim gets an `expect`**, on the before as well as the after. This is what makes the video evidence.
- Never type a number the page shows. `{{ css selector }}` in `say`, `title` or `body` reads it off the page.
- `say` describes the action in at most 10 words. A callout has a title of at most 6 words and one or two short sentences, at most 30 words.
- One callout per claim. Freezing after every click makes it a slideshow again.
- Use the same clicks and the same data on both sides of a `compare`.
- When the wait itself is the change (a performance PR), set `"keep_time": true` on it. A `compare` always plays in real time.

**Actions**: `goto` url · `click` `dblclick` `hover` `check` `uncheck` `scroll_to` · `fill` value (typed live; `"instant": true` to skip) ·
`select` value · `drag` with a `to` locator · `upload` files · `press` key · `wait_for` selector or text, optional `state`, `timeout` ·
`wait_url` · `wait_ms` · `eval` js.
Locate elements by `role`+`name`, `label`, `text`, `placeholder` or `selector` (CSS), plus optional `exact`.
Prefer the first three. Use `value_env` instead of `value` for anything secret.

**expect**: a locator with `equals`, `contains`, `absent: true`, or nothing (just visible). Give a list for several.

**shot**: `selector` is what the card is about; `target` is a larger element to ring instead. `chapter` names the section
from there on. `side` (`left`/`right`) overrides the automatic card position. For `compare`: `before` and `after` are ids of
earlier steps that have callouts, `labels` renames the two sides, and `full: true` shows whole pages instead of the area around the change.

**Top level**, all optional: `kicker`, `viewport` (1440×900), `theme` or `theme_file` (keys in `assets/theme.json`),
`storage_state` (a saved Playwright sign-in), `locale`, `timezone`, `color_scheme`, `scale` (2; use 1 if a heavy page films choppily).

## 4. Film, check, cut

```bash
node $DC/scripts/capture.cjs storyboard.json --out /tmp/demos/pr-123
python3 $DC/scripts/compose.py /tmp/demos/pr-123 --name discount-follows-cart
```

A failed step stops the take, names the step and saves `failed-step.png`. If an `expect` fails, find out whether the
storyboard or the PR is wrong. **If it is the PR, report the bug and don't film around it.**

**Read `sheet.png` before showing anyone.** It has time-stamped tiles taken from the finished MP4. Look for: a ring on the wrong element, a caption
over the thing it describes, a spinner where a result should be, private data still visible, a before and after that
start from different data. For a closer look: `ffmpeg -ss <seconds> -i <name>.mp4 -frames:v 1 look.png`. Fix the storyboard and film again.

The MP4 is H.264, silent, and kept under 9.5 MB, because GitHub takes at most 10 MB per video in repositories on a free plan.

## 5. Put it in the PR description

If the person asked for the video on the PR, attach it. If they only asked for a demo, show it to them first: in a public
repository anyone can open an uploaded video, and `gh` has no way to undo an upload.

```bash
python3 $DC/scripts/attach_pr.py /tmp/demos/pr-123/discount-follows-cart.mp4 \
  --repo owner/name --pr 123 --summary "Changing a quantity now updates the discount. Before and after on the same cart."
```

This uploads the file with `gh pr edit --attach` and adds a **Demo** section that plays inline. The rest of the
description stays as it is, and running it again replaces the old demo. It refuses if the PR has moved on since filming: film
again when the new commits touch what is shown. `--dry-run` prints the result first.

It needs `gh` 2.99 or later, signed in with `gh auth login` or a classic token, and write access to the repository. When
that isn't available (an older `gh`, a cloud session, GitHub Enterprise Server), follow
[references/attach-to-pr.md](references/attach-to-pr.md). Never commit the video to the PR's branch.

For a PR you haven't opened yet: open it first, then film its head commit and attach.

## 6. Finish

End with the PR link if you attached it, the full absolute paths of the MP4 and `sheet.png`, what the video proves, and
any step you couldn't film. If you didn't attach it, say so and why.

## Setup and self-test

Node 18+ with Playwright and Chromium, Python 3 with Pillow, and ffmpeg. Claude Code cloud containers have them all. Elsewhere:
`npm i playwright && npx playwright install chromium`, `pip install pillow`, `brew install ffmpeg`, run from the folder you film in.

`bash $DC/examples/checkout/run.sh /tmp/demo-capture-example` films a sample checkout in under a minute.

## Limits

- One browser tab. A flow that opens a new tab needs a `goto` to that address instead.
- Native `<select>` menus don't draw open in headless Chrome; the chosen value just changes.
- `redact` covers elements, not words. Text inside a canvas, an image you didn't list, or a page title is not found for you. Closed shadow roots are masked but can't be verified, so check them on the sheet.
- Live footage is a real take. The same storyboard gives the same steps and checks, not an identical file.
