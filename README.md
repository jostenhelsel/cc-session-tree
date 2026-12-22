# session-tree

A Claude Code mod that shows your sessions as a tree instead of a flat list, so you can see where each session's context came from. It links sessions made with `/branch`, `/fork` and `/compact`, and nests subagents and `/subtask` runs under the session that started them.

```
● Refactor auth module
├─ ⑂ try-oauth2  ⤓2  ← you are here
│  └─ ◦ Find callers of login() (running)
│     └─ ⇢ Try fix B
└─ ⑂ open a draft PR
```

`●` root · `⑂` /branch or /fork · `◦` subagent (starts fresh) · `⇢` /subtask or other forked subagent (starts with a copy of the conversation)

The glyph shows where a session came from. `/compact` only continues the same work, so a chain of compactions stays one line with a count (`⤓2`), and Enter on it resumes the newest session in the chain.

`/clear` isn't shown as a link, since no context carries over; a cleared session starts its own tree.

## Install

Needs Claude Code 2.1.351 or later in a terminal (mods don't run in claude.ai chat). Clone the repo, then install it from the clone so it loads in every session and project:

```bash
git clone https://github.com/jostenhelsel/cc-session-tree
claude plugin install session-tree --marketplace ./cc-session-tree
```

This adds the clone as a marketplace in your user settings and reads the mod straight from that folder, so a `git pull` there updates it (restart open sessions to pick it up). `claude plugin disable session-tree@cc-session-tree` turns it off. For a one-off try without installing, `claude --plugin-dir ./cc-session-tree`.

## Use

- `/tree` opens the tree you're in. `/tree all` shows every tree in this folder.
- Up/Down and Enter switch to another session, or open a running subagent. Esc closes.
- `o` hides or shows lone sessions (no parent and no branches; compactions don't count). `i` swaps names for short ids, handy when /resume has given a parent its branch's name.
- `/tree text` prints the tree into the transcript (add `ids` for short ids). `/tree rescan` re-reads every transcript in the project. `/tree burn` forgets the links and names the mod saw happen live in this folder and rebuilds from transcripts (it asks you to run `/tree burn confirm` first; subagents are kept).

Sessions made before the mod was installed are placed from Claude Code's transcript files, so the tree works on existing projects too.

When something fails, the mod carries on and writes the reason to Claude Code's debug log, as lines starting `session-tree:`. Start Claude Code with `claude --debug` (or `--debug-file /tmp/cc-debug.log`) to see them.

If `/tree` isn't there, mods aren't loading. The usual cause is `"disableAllHooks": true` in your settings, which stops every mod you installed, this one included, while the rest of Claude Code carries on. Since Claude Code 2.1.353 a `true` in `~/.claude/settings.json` wins over a project's `.claude/settings.json`, so a project can't turn hooks back on for you any more; `.claude/settings.local.json` still can. The debug log then shows `hooks module session-tree not loaded: only managed plugins and built-in plugins run`. Nothing is recorded while mods are off: `/branch` and `/compact` links come back from transcripts the next time the tree opens, but subagents started in that time won't appear, and a `/fork` whose transcript has no `derived-from` record shows no parent.

## Caveat: it reads transcripts

Claude Code has no supported way to ask which session another came from. The mod records `/branch` and `/fork` as they happen through the mods API, but for everything else (sessions made before it was installed, `/compact`, names) it parses the session transcript files in `~/.claude/projects/`, including undocumented `derived-from` and `forkedFrom` lines and `custom-title.json`. [docs/NOTES.md](docs/NOTES.md#how-the-tree-is-built-which-signal-wins) lists which signal wins when they disagree. That format is internal and can change in any Claude Code release, so links or names may break after an update.

The goal is to move to a supported inheritance interface if Claude Code ever offers one, and drop the transcript parsing. What the mod currently reads and why is in [docs/NOTES.md](docs/NOTES.md).

## Layout

```
.claude-plugin/plugin.json       the mod's name and version
.claude-plugin/marketplace.json  lets claude plugin install find the mod here
hooks/hooks.json                 points Claude Code at the hooks module
hooks/register.js                hooks: /tree, recording /branch and /fork, the pane
hooks/lineage.js                 pure logic: reading transcripts, building the tree, names
tests/                           claude plugin test suites and a transcript fixture
docs/NOTES.md                    how it works, what's known about session files, open questions
```

`register.js` is the only file that calls the mods API; `lineage.js` has none, so the tree logic is tested without firing events. Run `claude plugin validate .` and `claude plugin test` before pushing; edits to `hooks/*.js` hot-reload in a `--plugin-dir` session.
