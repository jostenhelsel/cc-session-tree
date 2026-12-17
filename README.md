# session-tree

A Claude Code mod that shows your sessions as a tree instead of a flat list. It tracks where each session's context came from (`/branch`, `/fork`, `/compact`) and nests the subagents, forked subagents and `/subtask` runs under the session that started them.

```
● Refactor auth module
├─ ⑂ try-oauth2  ← you are here
│  ├─ ◦ Find callers of login() (running)
│  │  └─ ⇢ Try fix B
│  └─ ⤓ 3f2a9c1e
└─ ⇉ open a draft PR
```

| Glyph | Meaning |
| :- | :- |
| `●` | Root session (no known parent) |
| `⑂` | Made with `/branch` (same process, conversation copied) |
| `⇉` | Made with `/fork` in agent view (new background session) |
| `⤓` | Made by `/compact` from the session above it (starts from its summary) |
| `◦` | Subagent |
| `⇢` | Forked subagent or `/subtask` |

Status: **skeleton**. It passes `claude plugin validate` on Claude Code 2.1.351. The tests are written but have not been run yet, and the pane has not been seen in a real session.

## Try it locally

You need Claude Code in a terminal (or the Code tab of the Desktop app). Mods don't run in claude.ai chat.

```bash
git clone https://github.com/jostenhelsel/cc-session-tree
cd cc-session-tree
claude --version            # built against 2.1.351
claude plugin validate .    # static check: lists hooks and calls
claude plugin test          # runs tests/*.test.ts, no session needed
claude --plugin-dir .       # start a session with the mod loaded
```

In that session:

1. Send a prompt or two (the first prompt names the session).
2. Run `/branch try-something`, then `/tree`. A pane opens with the two sessions linked.
3. Ask Claude to use a subagent, or run `/subtask ...`, and watch it appear under the session.
4. `/tree all` shows every tree in this folder. `/tree text` prints the tree into the transcript. `/tree rescan` reads every transcript in the project again for `derived-from` records.
5. In the pane, `o` hides or shows lone sessions (a session with no parent and no branches or forks; the tree you're in always shows), and `i` swaps names for short ids, which helps when /resume has given a parent its branch's name. Both are also buttons under the tree. `/tree text ids` prints ids.
5. In the pane, move with Up/Down and press Enter on another session to switch to it, or on a running subagent to open its transcript.
6. Press Esc to close the pane.

Edits to `hooks/*.js` hot-reload while a `--plugin-dir` session is open. Claude Code also writes type declarations for your exact version into `.claude-plugin/types/` (ignored by git), which your editor can use for autocomplete.

## Agent view and switching

What the Claude Code docs and type declarations (2.1.351) say, and what is still a guess:

| Question | Answer | Confirmed? |
| :- | :- | :- |
| Where are sessions stored? | `~/.claude/projects/<project>/<session-id>.jsonl`, one JSON object per line, where `<project>` is the working directory with non-alphanumerics turned into `-`. Kept 30 days by default (`cleanupPeriodDays`). Subagents' transcripts sit in a `subagents/` folder beside it. `$.session.info()` gives the current one's path. | Yes, docs. The docs also say the line format is internal and changes between versions. |
| Do transcripts record a parent? | Some do, in an undocumented `derived-from` line (see below). The mod reads them to place sessions it never saw. | The record is real (found in a transcript, and its name is in the 2.1.351 binary). What it means is inferred. |
| Can a mod bind a shortcut key? | Yes, with a `ui.key` hook on the `Prompt`. The mod had Shift+Left and Alt/Opt+Left on an empty prompt, but they were dropped (Dec 18) since `/tree` and `/tree all` are quick enough. | Yes, types. |
| Can it change plain Left, the agent view shortcut? | Probably not reliably. `ui.key` isn't raised for some engine-handled keys, and the docs don't say whether `leftArrowOpensAgents` is one. You can turn that shortcut off in `/config` (`← opens agents`). | Guess. |
| Can a mod replace or redraw agent view itself? | No render site for it. The closest is `AgentRow`, which redraws rows in the subagent panel under the prompt, not agent view's session list. | Yes, types (no such site in `RenderComponent`). |
| Can a mod switch sessions? | Yes. `$.session.load({ id })` resumes a saved session of this project in this terminal, the same swap `/resume` does. It rejects during a turn, a dialog, or outside the terminal. `$.ui.view({ agentId })` shows a subagent's transcript, but only in answer to your own input, such as a press. | Yes, types. |
| Can it switch into a `/fork` background session? | `$.session.load` would resume its transcript here. If that background session is still running elsewhere, two processes might write one session. Attaching from agent view is the safe way for now. | Guess, needs testing. |

## Sessions from before the mod: `derived-from` records

Claude Code writes lines like this into some transcripts in `~/.claude/projects/<project>/`:

```json
{"type":"derived-from","v":1,"sessionId":"0844a5c7-…","sessions":[
  {"type":"claude_code_session","id":"94c7ea2a-…","via":"compact"},
  {"type":"claude_code_session","id":"94c7ea2a-…","via":"fork"}]}
```

The first time the tree opens in a session, the mod reads every `.jsonl` file in the current project's transcript folder (found from `$.session.info().transcriptPath`), turns each `derived-from` record into a parent link marked `source: 'transcript'`, and remembers each file's size and time so it only reads changed files later. `/tree rescan` reads them all again. Links the mod saw happen live always win over backfilled ones.

What the records mean, from a real test of `/branch`, `/fork` and `/resume` (Dec 18):

- **`sessions` is a history, not a parent list.** It lists where the session's content came from, oldest first, and it grows: each `/resume` appends the session resumed from (`via: "resume"`) and merges in that session's own list.
- **The first entry of the first record is the parent**, when the session was made from another: `branch` (`/branch`), `background` (`/fork` in agent view, shown as a fork) or `compact`. A first entry via `clear` gives no parent (see below).
- **`fork` on the original is not a parent.** Resuming the original after a `/branch` writes a record into the original naming the branch `via: "fork"`. Reading that as a parent made the branch and its original each other's parent, which is why sessions showed up twice.
- **A first record that already holds a `resume`** was written by a later `/resume` in a fresh session, so it gives no parent either.

How each file is read (`hooks/lineage.js`, `edgeFromTranscript`): only its first `derived-from` record counts; entries whose `type` isn't `claude_code_session` are skipped; unknown `via` values become a `derived` link (`⇠`). A rescan also removes links an earlier version read wrongly.

**Custom titles copied by Claude Code.** In the same test, resuming the original from `branch-1` also gave the original the custom title `branch-1`, in its transcript and in `<session-id>/custom-title.json`. That file says who set the title: `"by":"user"` for `/branch` or `/rename`, `"by":"peer"` when it was copied from another session. The tree ignores a `peer` title, so the original keeps its own name here. `/resume`'s own list will still show both as `branch-1`; that's Claude Code's behaviour, and the mod never writes to its files.

Where it comes from, as far as I could find (Dec 17, 2026):

- **Docs:** not mentioned. A search of code.claude.com/docs for `derived-from` finds nothing, and the [sessions page](https://code.claude.com/docs/en/sessions#where-transcripts-are-stored) says transcript lines are internal and change between versions.
- **Public repository:** not in [anthropics/claude-code](https://github.com/anthropics/claude-code), including `CHANGELOG.md` and the `mods/` folder.
- **The program itself:** the string `derived-from` is in the Claude Code 2.1.351 binary, in the same table as other transcript line types such as `file-history-snapshot`, `ai-title`, `last-prompt`, `content-replacement`, `attribution-snapshot` and `pr-link`. So it's a transcript line type Claude Code writes on purpose, not something another tool added.
- **Related changelog entries** (none names the record): 2.1.118 "Fixed `/fork` writing the full parent conversation to disk per fork — now writes a pointer and hydrates on read", and 2.1.218 "Fixed fork-session lineage being lost after compaction in headless and SDK sessions". The second fits a record that lists both `compact` and `fork`.

Still inferred: what `compact` records look like (not seen in a test yet; assumed to match `clear`, below), and whether subagents write one. To check on your machine:

```bash
grep -c '"derived-from"' ~/.claude/projects/*/*.jsonl | grep -v ':0$'
grep -h '"derived-from"' ~/.claude/projects/*/*.jsonl | grep -o '"via":"[a-z_-]*"' | sort | uniq -c
```

A session made by /clear writes its first record differently (seen Dec 18): its own entry comes first (via `clear`), then a copy of the old session's history, /resumes included. The mod assumes /compact does the same, so a first entry via `compact` is the parent even when the list holds a `resume`. **/clear gives no parent** (decided Dec 18): it carries no context over, and the tree is about where context came from, so a cleared session starts its own tree (and `o` hides it while it has no children). Links an older version stored for /clear are ignored. /clear also keeps the old session's name, and its `custom-title.json` then says `"by":"carried"`; the mod uses a custom title only when `by` is `"user"`.

## Session names

Each row shows the best name the mod knows, falling back to the first 8 characters of the session id:

1. **`/rename` name:** seen live through `command.run`, and read from the transcript's `custom-title` line (`customTitle` field).
2. **`/branch` or `/fork` name:** the text typed after the command.
3. **Generated title:** the transcript's `ai-title` line (`aiTitle` field), then an older `summary` line.
4. **First prompt:** the first line of the first prompt a person typed.

The transcript line types and field names are read from the Claude Code 2.1.351 program (`custom-title`/`customTitle`, `ai-title`/`aiTitle`); they aren't documented, so the parser skips anything it doesn't recognise. Transcripts are re-read each time the tree opens, but only files that changed since the last read, so after the first open that's usually just the current session's file. Since every transcript in the project now gets a name, `/tree all` lists every session in the folder, not just those with a known parent.

The short-id view is a toggle, not a key to hold: a terminal tells a program when a key is pressed but not when it is let go, and Claude Code's `ui.key` event has no release either.

## Layout

```
.claude-plugin/plugin.json   manifest
hooks/hooks.json             points Claude Code at the hooks module
hooks/register.js            the hooks: event observers, /tree, the pane
hooks/lineage.js             pure logic: records, tree building, text layout
tests/lineage.test.ts        unit tests for lineage.js
tests/session-tree.test.ts   hook tests with $.store and the session stubbed
```

`register.js` is the only file that calls the mods API (`$`). `lineage.js` has no `$` in it, so the tree logic can be tested without firing events.

## How parent/child links are found

Claude Code's mods API doesn't hand you a "parent session id". It does tell a mod when the conversation is swapped and what agents exist, so the mod records lineage as it happens:

| What you do | Event the mod hooks | What it records |
| :- | :- | :- |
| `/branch [name]` | `command.run` notes the command, then `session.load` fires for the swap. The hook reads `$.session.id()` before `next(e)` (old id) and gets the new id from `next`'s result. | `edge:<new>` → `{ parent: <old>, kind: 'branch' }`, titled with the branch name |
| `/compact` | Same `session.load` path, if it swaps the session | `edge:<new>` → `{ kind: 'compact' }` |
| `/clear` | Same path | Nothing. No context comes across, so a cleared session starts its own tree |
| `/resume`, `/rewind` | Same path | Nothing. Switching to an existing session or rewinding isn't parentage |
| `/fork` (agent view) | `command.run` for `fork`. The new session runs in another process, so the mod parses its id out of `/fork`'s confirmation line. | `edge:<new>` → `{ kind: 'fork' }` |
| Subagent, forked subagent, `/subtask` | `agent.spawn`, whose result carries the new `agentId`; `e.parentAgentId` gives nesting | `agent:<session>:<agentId>` |
| Live agent status | `$.agent.list()` when drawing | Not stored; merged into the drawing |

Records live in `$.store`, which every local session that loads the mod shares (a JSON file under `~/.claude/plugins/store/`). Each record has its own key so two sessions writing at once don't overwrite each other.

## Open questions

1. **`/fork` ids.** Parsing the session id from `/fork`'s output text is fragile. Is there a structured field for it, or does the new session's `classic.SessionStart` (`source: 'fork'`) carry anything that points back to its parent?
2. **Event order.** Does `classic.SessionStart` fire inside `session.load`'s `next(e)` or after it? If the mod needs it, that hook gives a firmer answer for "was this a branch" than remembering the last slash command.
3. **Sessions made without the mod.** Now backfilled from `derived-from` records, which aren't documented and may change. Sessions with no such record still have no parent. The first scan reads every transcript in the project in full, which may be slow for a big folder; reading only each file's first lines would be cheaper if the record turns out to sit near the top. Session names now come from the same read (see "Session names").
4. **Are subtasks fully trackable?** `/subtask` and `/btw`'s fork raise `agent.spawn` with an empty `tool_use_id`, so they should show. Workflow agents are not in `$.agent.list()`, and a fork the engine starts by itself (to answer a Slack thread, say) raises no event.
5. **`/clear` and the live hooks.** Settled Dec 18: `/clear` isn't lineage. Still open: in a Dec 18 test the mod didn't record a `/clear` live, so Claude Code may not tell mods about `/clear` (or `/compact`) through `command.run`. Transcripts cover `/compact` either way.
6. **Navigation.** Rows are now buttons that switch with `$.session.load({ id })`. Should Enter ask first, and what should happen for a `/fork` session that's still running in the background?
7. **Growth.** `$.store` is capped at 4 MiB. Records for sessions that Claude Code has cleaned up (`cleanupPeriodDays`) should be pruned.
8. **Drawing cost.** The pane reads every stored key on each redraw. That's fine for a skeleton; a cache refreshed on change would be better.
9. **Other apps.** The pane uses `Box`, `Text` and plain `Button`s, which every app draws, but it hasn't been checked in the Desktop app or VS Code. Shortcut keys are terminal-only.
10. **Enriching agent view.** Agent view can't be redrawn, so this pane sits beside it rather than replacing it. If you turn off `← opens agents`, could plain Left on an empty prompt open this pane instead? Worth a test.
