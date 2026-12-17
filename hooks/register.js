// session-tree: a pane that shows Claude Code sessions as a tree.
//
// How lineage is detected (see README "How parent/child links are found"):
//   - /branch, /clear     -> the `session.load` event, which fires when this process
//                            swaps conversations. We read the old id before next(e)
//                            and the new id after, and use the slash command we saw
//                            just before (`command.run`) to name the kind of swap.
//   - /fork (agent view)  -> `command.run` for `fork`: the new background session's
//                            id is parsed from the command's confirmation text.
//   - subagents, /subtask,
//     forked subagents    -> `agent.spawn` (stored), plus `$.agent.list()` (live
//                            status and parentId) when drawing.
//
// Everything is kept in $.store, one key per record, so every local session
// that loads the mod sees the same tree.

import {
  agentKey,
  buildTree,
  classifySwap,
  edgeKey,
  findSessionId,
  flatten,
  formatText,
  indexRecords,
  PREFIX,
  rootOf,
  sessionKey,
  titleFrom,
} from './lineage.js'

const PANE = 'session-tree'

// The last slash command seen, so session.load can tell /branch from /clear.
// Cleared once a swap uses it.
let lastCommand = null
// A name typed after /branch, used as the new session's title
let lastCommandArgs = ''
// Whether /tree should show every root in this folder, not just the current tree
let showAll = false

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
async function buildRows($) {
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
  for (const root of roots) rows.push(...flatten(buildTree(root, records, { currentId, live })))
  return rows
}

// Make sure the current session has a record, without overwriting its title
async function noteSession($, id, fields) {
  const held = await $.store.get(sessionKey(id))
  const cwd = await $.session.cwd()
  await $.store.set(sessionKey(id), { id, cwd, startedAt: Date.now(), ...held, ...fields })
}

// If one of our observers fails, let the event go on as if we weren't here.
// next(e) after a call returns what it already returned.
function passOn($, e, next) {
  return next(e)
}

export function register(on) {
  // Runs before the first prompt, and again after each reload of this module
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'tree',
      description: 'Show this session in a tree of branches, forks and subagents (/tree all, /tree text)',
    })
    await noteSession($, await $.session.id(), {})
    return next(e)
  })

  // Name a session after its first prompt, unless /branch already named it
  on('prompt.submit', async ($, e, next) => {
    const id = await $.session.id()
    const held = await $.store.get(sessionKey(id))
    if (!held?.title && typeof e.text === 'string' && !e.text.startsWith('/')) {
      await noteSession($, id, { title: titleFrom(e.text) })
    }
    return next(e)
  }).catch(passOn)

  // Watch every slash command; act on /tree, remember the rest for session.load
  on('command.run', async ($, e, next) => {
    if (e.command === 'tree') {
      const args = e.args.trim()
      showAll = args.split(/\s+/).includes('all')
      const surfaces = await $.session.surfaces()
      if (args.split(/\s+/).includes('text') || surfaces.length === 0) {
        return { text: formatText(await buildRows($)) }
      }
      await $.ui.open({ id: PANE, title: 'Session tree', focus: true, closeOnEscape: true })
      return {}
    }

    if (e.command === 'fork') {
      // /fork in agent view copies this session into a new background session.
      // Its confirmation line carries the new session's id.
      const parent = await $.session.id()
      const result = await next(e)
      const child = findSessionId(result?.text, parent)
      if (child) {
        await $.store.set(edgeKey(child), { child, parent, kind: 'fork', at: Date.now() })
        const args = e.args.trim()
        await $.store.set(sessionKey(child), { id: child, cwd: await $.session.cwd(), startedAt: Date.now(), title: args ? titleFrom(args) : undefined })
        $.ui.invalidate('ui.render')
      }
      return result
    }

    lastCommand = e.command
    lastCommandArgs = e.args
    return next(e)
  }).catch(passOn)

  // Fires when this process swaps conversations: /branch, /clear, /resume, /rewind
  on('session.load', async ($, e, next) => {
    const parent = await $.session.id()
    const command = lastCommand
    const args = lastCommandArgs
    lastCommand = null
    lastCommandArgs = ''
    const result = await next(e)
    if (!result?.id || result.id === parent) return result

    const kind = classifySwap({ command, hadExplicitId: e.id !== undefined, hadMessages: e.messages !== undefined })
    if (kind) {
      const child = result.id
      await $.store.set(edgeKey(child), { child, parent, kind, at: Date.now() })
      const title = kind === 'branch' && args.trim() ? titleFrom(args) : undefined
      await noteSession($, child, title ? { title } : {})
      $.ui.invalidate('ui.render')
    }
    return result
  }).catch(passOn)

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
  }).catch(passOn)

  // An agent finishing changes its status, so redraw
  on('turn.complete', async ($, e, next) => {
    if (e.agentId !== undefined) $.ui.invalidate('ui.render')
    return next(e)
  })

  // Draw the pane
  on('ui.render', { component: 'Pane' }, async ($, e, next) => {
    if (e.requestId !== PANE) return next(e)
    const { Box, Text } = $.ui.resolve(e)
    const rows = await buildRows($)
    const width = e.props?.bodyColumns ?? 80
    return Box({
      flexDirection: 'column',
      children: [
        ...rows.map((row) =>
          Text({
            wrap: 'truncate-end',
            bold: row.isCurrent,
            dimColor: row.type === 'agent' || row.kind === 'clear',
            children: [(row.prefix + row.text).slice(0, Math.max(10, width))],
          }),
        ),
        Text({ children: [' '] }),
        Text({ dimColor: true, children: [showAll ? 'All trees in this folder · Esc closes' : 'This tree · /tree all for every tree · Esc closes'] }),
      ],
    })
  })
}
