// session-tree: a pane that shows Claude Code sessions as a tree.
//
// How lineage is detected (see docs/NOTES.md "How the tree is built"):
//   - /branch, /compact   -> the `session.load` event, which fires when this process
//                            swaps conversations. We read the old id before next(e)
//                            and the new id after, and use the slash command we saw
//                            just before (`command.run`) to name the kind of swap.
//   - /fork (agent view)  -> `command.run` for `fork`: the new background session's
//                            id is parsed from the command's confirmation text.
//   - older sessions      -> `derived-from` records (then `forkedFrom`) in this
//                            project's transcript files, read once per process
//                            (and on /tree rescan). /tree burn forgets what was
//                            seen live for this folder and reads them again.
//   - subagents, /subtask,
//     forked subagents    -> `agent.spawn` (stored), plus `$.agent.list()` (live
//                            status and parentId) when drawing.
//
// Opening and moving around:
//   - /tree opens the pane for this session's tree; /tree all shows every tree.
//   - Pressing a session row switches to it with `$.session.load({ id })`, the
//     same swap /resume does. Pressing a live subagent row opens its transcript
//     with `$.ui.view({ agentId })`.
//
// Everything is kept in $.store, one key per record, so every local session
// that loads the mod sees the same tree.

import {
  agentKey,
  buildTree,
  classifySwap,
  edgeFromTranscript,
  edgeKey,
  findSessionId,
  flatten,
  formatText,
  indexRecords,
  PREFIX,
  rootOf,
  scanKey,
  sessionKey,
  shouldStoreBackfill,
  namesFromTranscript,
  parseTitleFile,
  titleFrom,
  isOrphan,
  TRANSCRIPT_CHUNK,
  linesWorthKeeping,
  planBurn,
  planPrune,
} from './lineage.js'

const PANE = 'session-tree'

// The last slash command seen, so session.load can tell /branch from /clear.
// Cleared once a swap uses it.
let lastCommand = null
// A name typed after /branch, used as the new session's title
let lastCommandArgs = ''
// Whether /tree should show every root in this folder, not just the current tree
let showAll = false
// Pane toggles: hide trees that are a lone session, and show short ids in place of names
let hideOrphans = false
let showIds = false

// Read every record this mod has stored
async function loadRecords($) {
  const keys = await $.store.keys()
  const entries = []
  for (const key of keys) {
    if (!key.startsWith(PREFIX.session) && !key.startsWith(PREFIX.edge) && !key.startsWith(PREFIX.agent)) continue
    entries.push({ key, value: await $.store.get(key) })
  }
  return indexRecords(entries)
}

// Build the display rows for the current session's tree (or every tree in this folder)
async function buildRows($, { ids = showIds } = {}) {
  const records = await loadRecords($)
  const currentId = await $.session.id()
  const live = await $.agent.list()
  const cwd = await $.session.cwd()
  let roots = [rootOf(currentId, records.parentOf)]
  if (showAll) {
    const all = new Set()
    for (const s of records.sessions.values()) {
      if (s.cwd === cwd) all.add(rootOf(s.id, records.parentOf))
    }
    all.add(roots[0])
    roots = [...all]
  }
  const rows = []
  for (const root of roots) {
    const tree = buildTree(root, records, { currentId, live, ids })
    // The current session's tree always shows, even when it is a lone session
    if (hideOrphans && root !== roots[0] && isOrphan(tree)) continue
    rows.push(...flatten(tree))
  }
  return rows
}

// Read this project's transcripts: derived-from records give sessions made before
// the mod was installed (or from the shell) their parent, and title lines give
// every session its name. Only files that changed since the last scan are read
// again; SCAN_VERSION makes older scans count as unread.
const SCAN_VERSION = 9

// Read a transcript of any size: whole when it fits in one read, otherwise in
// chunks, keeping only what the mod needs (see linesWorthKeeping).
async function readTranscript($, path, size) {
  if (size <= TRANSCRIPT_CHUNK) return $.fs.read(path)
  const parts = []
  let carry = ''
  for (let offset = 0; offset < size; offset += TRANSCRIPT_CHUNK) {
    const chunk = carry + (await $.fs.read(path, { offset, length: TRANSCRIPT_CHUNK }))
    const cut = chunk.lastIndexOf('\n')
    const whole = cut === -1 ? '' : chunk.slice(0, cut)
    carry = cut === -1 ? chunk : chunk.slice(cut + 1)
    // One line longer than two chunks is a big tool result, never a line we read
    if (carry.length > 2 * TRANSCRIPT_CHUNK) carry = ''
    parts.push(offset === 0 ? whole : linesWorthKeeping(whole))
  }
  if (carry) parts.push(linesWorthKeeping(carry))
  return parts.join('\n')
}

// /tree burn: forget the links and names the mod saw live for this folder's
// sessions, then rebuild from transcripts. Without `apply`, only counts.
async function burn($, apply) {
  const info = await $.session.info()
  const cwd = await $.session.cwd()
  const here = new Set()
  if (info.transcriptPath) {
    const dir = info.transcriptPath.slice(0, info.transcriptPath.lastIndexOf('/'))
    for (const e of await $.fs.list(dir)) if (e.kind === 'file' && e.name.endsWith('.jsonl')) here.add(e.name.slice(0, -'.jsonl'.length))
  }
  const entries = []
  for (const key of await $.store.keys()) {
    if (key.startsWith(PREFIX.edge) || key.startsWith(PREFIX.session)) entries.push({ key, value: await $.store.get(key) })
  }
  for (const { key, value } of entries) if (key.startsWith(PREFIX.session) && value?.cwd === cwd) here.add(value.id)
  const plan = planBurn(entries, (id) => here.has(id))
  if (!apply) return plan
  for (const key of plan.remove) await $.store.delete(key)
  for (const { key, value } of plan.rewrite) await $.store.set(key, value)
  await backfill($, true)
  $.ui.invalidate('ui.render')
  return plan
}

// Forget sessions whose transcript is gone (see planPrune). Skipped when the
// listing doesn't hold the current session's own file, since a folder that
// looks empty may only be unreadable. Returns how many sessions were dropped.
async function prune($, listed, cwd, currentId) {
  if (!listed.has(currentId)) return 0
  const entries = []
  for (const key of await $.store.keys()) {
    if (key.startsWith(PREFIX.session) || key.startsWith(PREFIX.edge) || key.startsWith(PREFIX.agent) || key.startsWith(PREFIX.scan)) {
      entries.push({ key, value: await $.store.get(key) })
    }
  }
  const { gone, remove } = planPrune(entries, { listed, cwd, currentId, now: Date.now() })
  for (const key of remove) await $.store.delete(key)
  return gone.length
}

async function backfill($, force) {
  const info = await $.session.info()
  if (!info.transcriptPath) return { added: 0, dropped: 0 }
  const dir = info.transcriptPath.slice(0, info.transcriptPath.lastIndexOf('/'))
  const cwd = await $.session.cwd()
  let added = 0
  const listing = await $.fs.list(dir)
  const folders = new Set(listing.filter((e) => e.kind === 'dir').map((e) => e.name))
  const listed = new Set(listing.filter((e) => e.kind === 'file' && e.name.endsWith('.jsonl')).map((e) => e.name.slice(0, -'.jsonl'.length)))
  const currentId = await $.session.id()
  const dropped = await prune($, listed, cwd, currentId)
  for (const entry of listing) {
    if (entry.kind !== 'file' || !entry.name.endsWith('.jsonl')) continue
    const id = entry.name.slice(0, -'.jsonl'.length)
    const seen = await $.store.get(scanKey(id))
    if (!force && seen && seen.v === SCAN_VERSION && seen.mtimeMs === entry.mtimeMs && seen.size === entry.size) continue
    try {
      const text = await readTranscript($, dir + '/' + entry.name, entry.size)
      // Claude Code keeps who set a session's title beside its transcript
      let titleFile = null
      if (folders.has(id) && text.includes('custom-title')) {
        try {
          titleFile = parseTitleFile(await $.fs.read(dir + '/' + id + '/custom-title.json'))
        } catch {
          // No title file: the transcript alone decides
        }
      }
      const names = namesFromTranscript(text, id, titleFile)
      // Names read from the file replace older ones. The custom title is always
      // the file's (or none), so one an earlier scan took wrongly is dropped; a
      // /rename the mod saw live is kept separately, as renamedTo.
      const held = await $.store.get(sessionKey(id))
      await $.store.set(sessionKey(id), { id, cwd, ...held, ...names, customTitle: names.customTitle })
      let edge = edgeFromTranscript(text, id, entry.mtimeMs)
      // A parent whose transcript is gone isn't linked: the child is a root
      if (edge && !listed.has(edge.parent) && edge.parent !== currentId) edge = null
      const stored = await $.store.get(edgeKey(id))
      // A link an earlier scan read wrongly, which this file no longer gives
      if (!edge && stored?.source === 'transcript') {
        await $.store.delete(edgeKey(id))
        added += 1
      }
      if (edge && shouldStoreBackfill(stored, edge)) {
        await $.store.set(edgeKey(edge.child), edge)
        for (const sid of [edge.child, edge.parent]) {
          if (!(await $.store.get(sessionKey(sid)))) await $.store.set(sessionKey(sid), { id: sid, cwd })
        }
        added += 1
      }
      await $.store.set(scanKey(id), { mtimeMs: entry.mtimeMs, size: entry.size, v: SCAN_VERSION })
    } catch (err) {
      // One unreadable file shouldn't stop the rest; it's tried again next time
      try {
        $.ui.log('session-tree: could not read ' + entry.name + ': ' + String(err?.message ?? err), { to: 'debug' })
      } catch {
        // Nowhere to log
      }
    }
  }
  return { added, dropped }
}

// Read changed transcripts, quietly: a failure leaves the tree as it was.
// Run each time the tree is shown, so new names and /rename show up; files
// that haven't changed are skipped, so after the first time only the current
// session's transcript is read again.
async function backfillOnce($) {
  try {
    await backfill($, false)
  } catch (err) {
    try {
      $.ui.log('session-tree: transcript backfill failed: ' + String(err?.message ?? err), { to: 'debug' })
    } catch {
      // Nowhere to log; the tree simply shows what the mod saw itself
    }
  }
}

// Make sure the current session has a record, without overwriting its title
async function noteSession($, id, fields) {
  const held = await $.store.get(sessionKey(id))
  const cwd = await $.session.cwd()
  await $.store.set(sessionKey(id), { id, cwd, startedAt: Date.now(), ...held, ...fields })
}

// Open the pane. Called from /tree, which counts as the person's own input,
// so the pane can take keyboard focus.
async function openPane($) {
  await $.ui.open({ id: PANE, title: 'Session tree', focus: true, closeOnEscape: true })
}

// Switch this terminal to another saved session, as /resume would
// After core swapped conversations: link the new session to the old one when the
// swap was a /branch or /clear. Exported so a test can check it, since only core
// can answer session.load with a new id.
export async function recordSwap($, { parent, child, command, args, input }) {
  const kind = classifySwap({ command, hadExplicitId: input.id !== undefined, hadMessages: input.messages !== undefined })
  if (!kind) return
  await $.store.set(edgeKey(child), { child, parent, kind, at: Date.now() })
  const branchName = kind === 'branch' && args.trim() ? titleFrom(args) : undefined
  await noteSession($, child, branchName ? { branchName } : {})
  $.ui.invalidate('ui.render')
}

async function switchTo($, id) {
  try {
    const result = await $.session.load({ id })
    if (result.skip) $.ui.toast('Session tree: ' + result.skip)
  } catch (err) {
    // Rejects during a turn or a dialog, or outside the terminal
    $.ui.toast('Session tree: can\'t switch right now (' + String(err?.message ?? err) + ')')
  }
}

// Show a subagent's transcript in the main view, as the tasks list does
async function viewAgent($, agentId) {
  const shown = await $.ui.view({ agentId })
  if (shown.deny) $.ui.toast('Session tree: ' + shown.deny)
}

// Pane toggles
function toggleOrphans($) {
  hideOrphans = !hideOrphans
  $.ui.invalidate('ui.render')
}

function toggleIds($) {
  showIds = !showIds
  $.ui.invalidate('ui.render')
}

// If one of our hooks fails, let the event go on as if we weren't here, and
// write why to Claude Code's debug log (claude --debug, or --debug-file <path>).
// next(e) after a call returns what it already returned.
async function passOn($, e, next, hook) {
  try {
    const why = next.error?.message ?? next.error?.kind ?? 'unknown error'
    await $.ui.log('session-tree: ' + hook + ' hook failed: ' + why, { to: 'debug' })
  } catch {
    // Logging must never stop the event
  }
  return next(e)
}

export function register(on) {
  // Runs before the first prompt, and again after each reload of this module
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'tree',
      description: 'Show this session in a tree of branches, forks and subagents (/tree all, /tree text, /tree rescan)',
    })
    await noteSession($, await $.session.id(), {})
    return next(e)
  })

  // Keep a session's first prompt as a fallback name, until a better one is known
  on('prompt.submit', async ($, e, next) => {
    const id = await $.session.id()
    const held = await $.store.get(sessionKey(id))
    // Skip slash commands and tagged text, such as a <cross-session-message>,
    // as the transcript reader does
    if (!held?.prompt && typeof e.text === 'string' && !/^\s*[/<]/.test(e.text)) {
      await noteSession($, id, { prompt: titleFrom(e.text) })
    }
    return next(e)
  }).catch(($, e, next) => passOn($, e, next, 'prompt.submit'))

  // Watch every slash command; act on /tree, remember the rest for session.load
  on('command.run', async ($, e, next) => {
    if (e.command === 'tree') {
      const args = e.args.trim()
      const words = args.split(/\s+/)
      if (words.includes('burn')) {
        const apply = words.includes('confirm')
        const { remove, rewrite } = await burn($, apply)
        const what = remove.length + ' link' + (remove.length === 1 ? '' : 's') + ' and ' + rewrite.length + ' name' + (rewrite.length === 1 ? '' : 's') + ' the mod saw live in this folder'
        if (apply) return { text: 'Session tree: forgot ' + what + ', then read every transcript again. Subagents are kept.' }
        return { text: 'Session tree: this forgets ' + what + ' and rebuilds the tree from transcripts. Subagents are kept. A /fork link whose transcript has no derived-from record won\'t come back. Run /tree burn confirm to go ahead.' }
      }
      if (words.includes('rescan')) {
        const { added, dropped } = await backfill($, true)
        $.ui.invalidate('ui.render')
        const gone = dropped ? ', ' + dropped + ' session' + (dropped === 1 ? '' : 's') + ' with no transcript left dropped' : ''
        return { text: 'Session tree: read every transcript in this project, ' + added + ' parent link' + (added === 1 ? '' : 's') + ' added, updated or removed' + gone + '.' }
      }
      await backfillOnce($)
      showAll = words.includes('all')
      const surfaces = await $.session.surfaces()
      if (args.split(/\s+/).includes('text') || surfaces.length === 0) {
        return { text: formatText(await buildRows($, { ids: showIds || words.includes('ids') })) }
      }
      await openPane($)
      return {}
    }

    if (e.command === 'rename') {
      // /rename names the session; keep the name so the row shows it at once
      const result = await next(e)
      const name = e.args.trim()
      if (name) {
        await noteSession($, await $.session.id(), { renamedTo: titleFrom(name) })
        $.ui.invalidate('ui.render')
      }
      return result
    }

    if (e.command === 'fork') {
      // /fork in agent view copies this session into a new background session.
      // Its confirmation line carries the new session's id.
      const parent = await $.session.id()
      const result = await next(e)
      const child = findSessionId(result?.text, parent)
      if (child) {
        await $.store.set(edgeKey(child), { child, parent, kind: 'fork', at: Date.now() })
        // `/fork [prompt]`: the text is the copy's first prompt, not a name, so it
        // ranks below a generated title (see NAME_ORDER).
        const args = e.args.trim()
        await $.store.set(sessionKey(child), { id: child, cwd: await $.session.cwd(), startedAt: Date.now(), prompt: args ? titleFrom(args) : undefined })
        $.ui.invalidate('ui.render')
      }
      return result
    }

    lastCommand = e.command
    lastCommandArgs = e.args
    return next(e)
  }).catch(($, e, next) => passOn($, e, next, 'command.run'))

  // Fires when this process swaps conversations: /branch, /clear, /resume, /rewind
  on('session.load', async ($, e, next) => {
    const parent = await $.session.id()
    const command = lastCommand
    const args = lastCommandArgs
    lastCommand = null
    lastCommandArgs = ''
    const result = await next(e)
    if (!result?.id || result.id === parent) return result

    await recordSwap($, { parent, child: result.id, command, args, input: e })
    return result
  }).catch(($, e, next) => passOn($, e, next, 'session.load'))

  // Remember every subagent, forked subagent and /subtask, under this session
  on('agent.spawn', async ($, e, next) => {
    const result = await next(e)
    if (result?.agentId && !e.resume) {
      const sessionId = await $.session.id()
      await $.store.set(agentKey(sessionId, result.agentId), {
        id: result.agentId,
        sessionId,
        parentAgentId: e.parentAgentId ?? null,
        type: e.subagentType,
        description: e.description,
        isFork: e.subagentType === 'fork',
        at: Date.now(),
      })
      $.ui.invalidate('ui.render')
    }
    return result
  }).catch(($, e, next) => passOn($, e, next, 'agent.spawn'))

  // An agent finishing changes its status, so redraw
  on('turn.complete', async ($, e, next) => {
    if (e.agentId !== undefined) $.ui.invalidate('ui.render')
    return next(e)
  })

  // Letter keys in the pane: o hides or shows lone sessions, i swaps names
  // for short ids. A terminal reports presses but not releases, so these are
  // toggles rather than keys to hold.
  on('ui.key', { component: 'Pane' }, async ($, e, next) => {
    if (e.requestId !== PANE || e.ctrl || e.meta) return next(e)
    if (e.key === 'o') {
      toggleOrphans($)
      return {}
    }
    if (e.key === 'i') {
      toggleIds($)
      return {}
    }
    return next(e)
  }).catch(($, e, next) => passOn($, e, next, 'ui.key'))

  // Draw the pane. Other sessions and live subagents are buttons: Up/Down to
  // move, Enter to switch. The current session is plain bold text.
  on('ui.render', { component: 'Pane' }, async ($, e, next) => {
    if (e.requestId !== PANE) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const rows = await buildRows($)
    const currentId = await $.session.id()
    const width = Math.max(10, e.props?.bodyColumns ?? 80)
    const line = (row) => (row.prefix + row.text).slice(0, width)
    return Box({
      flexDirection: 'column',
      children: [
        ...rows.map((row) => {
          if (row.type === 'session' && row.id !== currentId) {
            return Button({ key: 'session:' + row.id, label: line(row), plain: true, onPress: () => switchTo($, row.id) })
          }
          if (row.type === 'agent' && row.sessionId === currentId && row.isLive) {
            return Button({ key: 'agent:' + row.id, label: line(row), plain: true, onPress: () => viewAgent($, row.id) })
          }
          return Text({
            key: 'row:' + row.id,
            wrap: 'truncate-end',
            bold: row.isCurrent,
            dimColor: row.type === 'agent' || row.kind === 'clear',
            children: [line(row)],
          })
        }),
        Text({ children: [' '] }),
        Box({
          flexDirection: 'row',
          children: [
            Button({
              key: 'toggle:orphans',
              label: '[o] ' + (hideOrphans ? 'show lone sessions' : 'hide lone sessions'),
              plain: true,
              onPress: () => toggleOrphans($),
            }),
            Text({ children: ['  '] }),
            Button({
              key: 'toggle:ids',
              label: '[i] ' + (showIds ? 'show names' : 'show ids'),
              plain: true,
              onPress: () => toggleIds($),
            }),
          ],
        }),
        Text({
          dimColor: true,
          children: [(showAll ? 'All trees in this folder' : 'This tree · /tree all for every tree') + ' · Enter switches · Esc closes'],
        }),
      ],
    })
  })
}
