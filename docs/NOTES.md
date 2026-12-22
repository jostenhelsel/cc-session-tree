# session-tree: developer notes

How the mod works, what is confirmed about Claude Code's session files, and open questions. The README covers install and use.

## Developing

```bash
claude plugin validate .    # static check: lists hooks and calls
claude plugin test          # runs tests/*.test.ts, no session needed
claude --plugin-dir .       # a session with the mod loaded; hooks/*.js hot-reload
```

Claude Code writes type declarations for your exact version into `.claude-plugin/types/` (ignored by git), which your editor can use for autocomplete. Built against Claude Code 2.1.351.

## How the tree is built: which signal wins

Several signals say where a session came from. For each session the mod takes the first one below that answers, and a deliberate "no parent" stops the search.

**A session's parent**

1. **Seen live.** The mod watched the /branch or /fork happen (`command.run`, then `session.load` or /fork's confirmation line). Stored as `edge:<child>` with no `source`, and never replaced by anything read from disk.
2. **The session's own `derived-from` record**, the first one in its transcript whose `sessionId` is the file's. Its first entry decides: `branch` → /branch, `background` → /fork, `compact` → /compact. `clear`, `resume` and `fork` mean no parent, and so does a record that already lists a `resume` (unless its first entry is `compact`). This "no" is final: the fallbacks below aren't tried. Claude Code may not write the record at all (see "Other lineage signals"). One exception (Dec 21, suspected, not yet seen in a file): when the first entry is `compact` but the file also has `forkedFrom`, and the record lists that same session via `branch`, the session is a /branch of it. A /branch made from a compacted session seems to list the parent's own history first, so without this it read as one more compaction of the parent's parent, got folded into that chain and took over its name (Josten's `/tree all` showed the branch as the root and its parent as a ⤓ child). Read since SCAN_VERSION 8. The exception needs at least two entries stamped with that session: a compaction is reported (Dec 21, unconfirmed) to carry one record over from the session it continues, which can still hold an older /branch's `forkedFrom`, so a fresh branch compacted straight away read as a branch of its grandparent (SCAN_VERSION 9).
3. **`forkedFrom` on copied entries**, only when the file has no `derived-from` record of its own. /branch stamps it on every entry it copies; the mod takes the last one in the file, which was copied from the nearest parent, and treats it as /branch. Read since SCAN_VERSION 6 (Dec 18).
4. **Nothing.** The session is a root.

After that, `indexRecords` drops any link that would make a loop, and ignores /clear links stored by older versions.

**Sessions whose transcript is gone** (Dec 22). Transcripts disappear through `claude purge` (which since 2.1.353 also reaches some subfolders' sessions it used to skip), Claude Code's own cleanup after `cleanupPeriodDays` (30 days by default), or by hand. Each transcript read (every `/tree`, and `/tree rescan`) first drops this folder's session records whose `.jsonl` file is no longer listed, when the mod read that file before, knows the session only from a transcript, or saw it start more than a day ago. Their scan records, subagents and every link to or from them go too, so a child whose parent is gone becomes a root, and a `derived-from` or `forkedFrom` naming a parent that isn't in the folder is not linked. Sessions seen start within the last day are kept (a /fork's file may not exist yet), and nothing is dropped when the listing doesn't hold the current session's own file. The logic is `planPrune` in `hooks/lineage.js`.

`/tree rescan` re-reads transcripts but never replaces step 1. `/tree burn` (Dec 18) is the reset: for this folder's sessions it deletes live links and the live-only names (`renamedTo`, `branchName`), keeps subagent records (nothing on disk rebuilds them yet), then rescans. It shows the counts first and only acts on `/tree burn confirm`. A live /fork link whose transcript has no `derived-from` record is lost.

**How it's drawn**

- A chain of /compact links folds into one node: the glyph of where the chain started, a `⤓n` count, and Enter resumes the newest session.
- /branch and /fork both show ⑂; the stored `kind` still tells them apart.

**Agents**

Only seen live, through `agent.spawn`. ⇢ when the agent is a fork (`subagentType === 'fork'`, which covers `/subtask`), ◦ otherwise. Nothing is read from disk yet (`fork-context-ref` would allow it).

**Names** follow the order in "Session names" below.

**Not used yet:** `continued-in`, `agent-name`, `fork-context-ref`, workflow journals. See "Other lineage signals".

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

**Custom titles copied by Claude Code.** In the same test, resuming the original from `branch-1` also gave the original the custom title `branch-1`, in its transcript and in `<session-id>/custom-title.json`. That file says who set the title: `"by":"user"` for `/branch` or `/rename`, `"by":"peer"` when it was copied from another session. The tree now shows it too, to match the prompt bar and `/resume`'s list (decided Dec 18); `i` swaps names for short ids to tell the two apart. The mod never writes to Claude Code's files.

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

A session made by /clear writes its first record differently (seen Dec 18): its own entry comes first (via `clear`), then a copy of the old session's history, /resumes included. The mod assumes /compact does the same, so a first entry via `compact` is the parent even when the list holds a `resume`. **/clear gives no parent** (decided Dec 18): it carries no context over, and the tree is about where context came from, so a cleared session starts its own tree (and `o` hides it while it has no children). Links an older version stored for /clear are ignored. **/compact chains fold into one node** (decided Dec 18): compaction is linear, so the tree keeps the chain's starting glyph, adds a `⤓n` count, takes a name someone gave a later session (else the first's), and Enter resumes the newest session. Branches from any session in the chain hang under that node. /branch and /fork share the ⑂ glyph (decided Dec 18): both copy the parent's whole context, so the tree doesn't tell them apart; the stored `kind` still does. /clear also keeps the old session's name, and its `custom-title.json` then says `"by":"carried"`; the tree shows that name, as Claude Code does.

### Other lineage signals (leads, Dec 18)

Third-party trackers that diff Claude Code's bundle or document its transcript format (Core Directive changelogs, Clawdipedia's transcript-format page, Harness Notes) report more than the mod uses. What Josten's Dec 17 test transcripts confirm is marked **seen**; the rest is unverified.

- **`derived-from` may be gated.** Clawdipedia says it's written only when a feature flag and an org policy (`allow_data_flow`) allow it; Core Directive dates it to 2.1.323. If so, sessions with no record may be expected, not a mod bug.
- **`forkedFrom: {sessionId, messageUuid}`** on copied entries. **Seen** on every copied entry of the /branch session, pointing at its parent; not seen on the two /fork sessions. Used as the fallback parent (step 3 above). Unchecked whether /clear or /compact copies carry it; that only matters where no `derived-from` record exists, since a record's "no parent" is final.
- **`continued-in: {continuedInSessionId}`.** **Seen** once, in the /branch session, pointing at a session that wasn't in the test set. Which command writes it is unknown.
- **`agent-name: {agentName}`.** **Seen**: the name agent view shows. It is not a better name source: the original session also carried `branch-1` after /resume, the same bleed `custom-title` has (issue #80906).
- **`fork-context-ref: {agentId, parentSessionId, parentLastUuid, contextLength}`**: a forked agent's pointer to its parent (Clawdipedia). Not seen yet; would let `/subtask` runs be backfilled from disk.
- **Workflow agents** reportedly keep transcripts in `subagents/workflows/<run-id>/` with a `journal.jsonl`; subagent metadata may carry `agentType`, `toolUseId`, `spawnDepth` and `isFork`.
- `derived-from` may also carry a `started` field and a `via` of `import`. Not seen.

## Session names

Each row shows the best name the mod knows, falling back to the first 8 characters of the session id:

1. **`/rename` name:** seen live through `command.run`, and read from the transcript's `custom-title` line (`customTitle` field).
2. **`/branch` name:** the text typed after `/branch [name]`. The text after `/fork [prompt]` is the copy's first prompt, not a name, so it only counts as one (step 4).
3. **Generated title:** the transcript's `ai-title` line (`aiTitle` field), then an older `summary` line.
4. **First prompt:** the first line of the first prompt a person typed, or the prompt given to `/fork`.

How this compares with Claude Code's own order (sessions and Agent SDK docs, checked Dec 18): a name someone set wins (`claude -n`, `/rename`, Ctrl+R in the picker, a rename from claude.ai or the desktop app, a hook's `sessionTitle`), then the generated title, then the first prompt. `/rename` names also show on the prompt bar. An unnamed running session is listed as the folder name plus a two-character suffix (`my-app-3f`), which isn't in the transcript, so the mod can't show it. The mod matches it, including a custom title whose `custom-title.json` says `"by":"peer"` (copied onto the original by /resume) or `"carried"` (kept by /clear): those show too, as on the prompt bar (decided Dec 18; earlier versions skipped them). Two sessions can then share a name, and `i` tells them apart.

**Messages from other sessions** (checked Dec 22). Claude Code's [cross-session messaging](https://code.claude.com/docs/en/cross-session-messaging) (2.1.224+) lets another session, or a script writing to the session's inbox socket (`CLAUDE_CODE_MESSAGING_SOCKET`), post text into a running session; it can start a turn when the session is idle, and Claude is told it came from another session. It runs no commands and creates no session, so it can't make a link. The binary wraps it as `<cross-session-message from=…>`, which the first-prompt fallback already skips (it skips text starting with `<`, and since Dec 22 so does the live `prompt.submit` hook). The transcript line itself isn't documented: if it turns out to store the bare text, an unnamed session whose first turn was such a message would take it as its fallback name. Lineage-looking text inside a message is escaped JSON, so it is never read as a `derived-from` or `forkedFrom` record (tested).

The transcript line types and field names are read from the Claude Code 2.1.351 program (`custom-title`/`customTitle`, `ai-title`/`aiTitle`); they aren't documented, so the parser skips anything it doesn't recognise. Transcripts are re-read each time the tree opens, but only files that changed since the last read, so after the first open that's usually just the current session's file. Since every transcript in the project now gets a name, `/tree all` lists every session in the folder, not just those with a known parent.

The short-id view is a toggle, not a key to hold: a terminal tells a program when a key is pressed but not when it is let go, and Claude Code's `ui.key` event has no release either.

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
3. **Sessions made without the mod.** Now backfilled from `derived-from` records, then `forkedFrom` (see "How the tree is built"); neither is documented and both may change. Sessions with neither have no parent. The first scan reads every transcript in the project in full, which may be slow for a big folder. `$.fs.read` refuses anything over 4 MiB in one call, so larger transcripts are read in 4 MiB ranges, keeping the first range whole and only derived-from, title, summary and /rename lines (plus one forkedFrom per range) after it (Dec 18, after a real 4 MiB+ transcript stopped the scan). The record doesn't reliably sit near the top: after a /branch it follows the copied conversation. Session names now come from the same read (see "Session names").
4. **Are subtasks fully trackable?** The commands page says `/subtask <task>` spawns a forked subagent (so ⇢), and `/fork` does too when agent view is off. `/subtask` and `/btw`'s fork raise `agent.spawn` with an empty `tool_use_id`, so they should show. Workflow agents are not in `$.agent.list()`, and a fork the engine starts by itself (to answer a Slack thread, say) raises no event.
5. **`/clear` and the live hooks.** Settled Dec 18: `/clear` isn't lineage. Still open: in a Dec 18 test the mod didn't record a `/clear` live, so Claude Code may not tell mods about `/clear` (or `/compact`) through `command.run`. Transcripts cover `/compact` either way.
6. **Navigation.** Rows are now buttons that switch with `$.session.load({ id })`. Should Enter ask first, and what should happen for a `/fork` session that's still running in the background?
7. **Growth.** `$.store` is capped at 4 MiB. Records for sessions whose transcript is gone are now pruned (see "Sessions whose transcript is gone"). Scan records for files the mod can no longer place in a folder still stay. Unchecked: whether `claude purge` touches the mod's store under `~/.claude/plugins/store/` (the docs list transcripts, task lists, debug logs, file-edit history, prompt history and the project's `~/.claude.json` entry).
8. **Drawing cost.** The pane reads every stored key on each redraw. That's fine for a skeleton; a cache refreshed on change would be better.
9. **Other apps.** The pane uses `Box`, `Text` and plain `Button`s, which every app draws, but it hasn't been checked in the Desktop app or VS Code. Shortcut keys are terminal-only.
10. **Enriching agent view.** Agent view can't be redrawn, so this pane sits beside it rather than replacing it. If you turn off `← opens agents`, could plain Left on an empty prompt open this pane instead? Worth a test.
