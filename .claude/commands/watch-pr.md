---
description: Watch a GitHub PR for review threads from Codex, bots and people; fix each one, reply and resolve it
argument-hint: "[pr-number or URL]"
---

Watch pull request $ARGUMENTS (if empty, the PR of the current branch) until it is closed without merging. Merging does not end the watch.

1. Start the watcher with the Monitor tool, persistent:
   `node scripts/pr-watch.mjs watch $ARGUMENTS`
   Every stdout line is a JSON event. A `thread` event is one unresolved review thread that needs attention, with its comments, bot flag, path, line and URL. A `merged` event means the PR was merged: keep watching. A `closed` event means it was closed without merging: stop watching and report.
   The watcher claims each thread before printing it, so other sessions watching the same PR will not take the same thread.

2. For each `thread` event:
   - Read the comments and the code they point to. Check the comment against the code; reviewers and bots are sometimes wrong.
   - If it is a real problem and `prState` is `OPEN`, fix it on the PR's branch.
   - If `prState` is `MERGED`, the PR's branch is done. Fetch `main`, create a new branch from it, make the fix there, push it and open a new ready-for-review PR that links the original PR and thread. Group threads that arrive together into one new PR. Reply on the old thread with the new PR's link, then resolve it. Keep watching the original PR for further threads. Run the checks AGENTS.md and CLAUDE.md require for the files you touched. Keep the change minimal and in scope.
   - If no change is needed (the comment is wrong, already handled, or intentional), do not edit code. Explain why in the reply.
   - Write the reply to a temporary file, then run:
     `node scripts/pr-watch.mjs reply <threadId> --body-file <file> --resolve`
     Use the `threadId` from the event. Reply in the language of the review comment, in plain prose, and say what changed (commit or file) or why nothing changed.
   - If the fix is not clear enough to make safely, reply with a question and leave the thread open, then tell the user.

3. Commit fixes in small commits, push to the PR branch (or the new branch for a merged PR), and never force-push or push to `main`. Any Blasto rule about commit messages, attribution, localization and tests applies to these commits too.

4. Keep watching after each batch. When the watcher exits on `closed`, or the user stops you, summarize: threads fixed, threads answered without changes, threads left open and why.

Do not resolve a thread you have not fixed or answered. Do not reply to threads whose last comment is yours; the watcher already skips them.
