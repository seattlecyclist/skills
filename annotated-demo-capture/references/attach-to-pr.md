# When `gh pr edit --attach` isn't available

`attach_pr.py` stops without touching the description when it can't upload. Common reasons:

| Message | Fix |
|---|---|
| this gh has no --attach | `brew upgrade gh`, or install 2.99 or later from https://cli.github.com |
| upload refused | Use the token from `gh auth login` or a classic personal access token. App tokens and fine-grained tokens may be turned away, and you need write access |
| GraphQL not available | A Claude Code cloud session. Use option 1 or 2 |
| GitHub Enterprise Server | Not supported by `--attach`. Use option 1 |

## 1. Upload in the browser

GitHub's own editor is the other way to get an inline player.

1. Open the PR, choose **Edit** on the description, and drop the MP4 into the text box. With a browser tool that is signed in to
   GitHub, set the file on the editor's file input instead of dragging.
2. Wait until the "Uploading…" text becomes a `https://github.com/user-attachments/assets/<id>` address, and copy it.
3. Either save there, with the address alone on its own line and blank lines around it, or cancel the edit and run:

```bash
python3 $DC/scripts/attach_pr.py <mp4> --repo owner/name --pr 123 --summary "..." --url https://github.com/user-attachments/assets/<id>
```

The second way puts it in the same replaceable Demo section, and needs only the REST API.

If you have no signed-in browser, give the person the MP4's full path, the PR link and the one-line summary. Dropping the
file in takes them a few seconds.

## 2. Hand over from a cloud session

Deliver the MP4 as a file, then either ask for the address after the person drops it into the PR, or give them the
`attach_pr.py` command to run on their own machine.

## What doesn't work

- `![demo](...)` around a user-attachments address, or the address inside a sentence: it won't play inline.
- A video committed to a branch and linked: it shows as a link, and the file stays in the repository's history.
- A release asset or another host's address: also just a link.

## Limits

- 10 MB per video on free plans, 100 MB in repositories on paid plans. `compose.py --max-mb` sets the target size.
- MP4, MOV and WebM are accepted. H.264 MP4 plays in the most browsers.
- Public repository: anyone with the address can watch. Private repository: only people with access to it.
- For GitLab, upload with `POST /projects/:id/uploads` and paste the Markdown it returns into the merge request.
