// Pure lineage logic: no mods API calls in this file, so it can be unit tested
// directly and reused by both the pane and the /tree text fallback.
//
// The data model is three kinds of record, kept in $.store under one key each
// (one key per record, so two sessions writing at once don't overwrite each other):
//
//   session:<id>            { id, cwd, title, startedAt }
//   edge:<childId>          { child, parent, kind, at }      kind: 'branch' | 'fork' | 'clear'
//   agent:<sessionId>:<id>  { id, sessionId, parentAgentId, type, description, isFork, at }
//
// A session has at most one parent edge. Agents (subagents, forked subagents,
// /subtask) hang under the session that spawned them, and under their parent
// agent when they were spawned by another agent.

export const PREFIX = {
  session: 'session:',
  edge: 'edge:',
  agent: 'agent:',
}

export function sessionKey(id) {
  return PREFIX.session + id
}

export function edgeKey(childId) {
  return PREFIX.edge + childId
}

export function agentKey(sessionId, agentId) {
  return PREFIX.agent + sessionId + ':' + agentId
}

// Glyphs shown before each kind of node
export const GLYPH = {
  root: '●',
  branch: '⑂',
  fork: '⇉',
  clear: '↻',
  agent: '◦',
  forkAgent: '⇢',
}

// Decide what kind of swap a session.load was, from the slash command that
// caused it (if one was seen) and the event's own fields.
// Returns null for swaps that are not parentage (resume, rewind).
export function classifySwap({ command, hadExplicitId, hadMessages }) {
  if (hadMessages) return null // a rewind keeps the same session
  if (command === 'branch') return 'branch'
  if (command === 'clear') return 'clear'
  if (command === 'resume' || hadExplicitId) return null // switching, not inheriting
  return 'clear'
}

// Find the first session id (a UUID) in a command's printed output, skipping
// the id we already know. Used for /fork in agent view, whose confirmation
// line names the new background session's id.
export function findSessionId(text, notThis) {
  if (typeof text !== 'string') return null
  const re = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
  for (const match of text.matchAll(re)) {
    const id = match[0].toLowerCase()
    if (id !== notThis) return id
  }
  return null
}

// Split a flat list of { key, value } store entries into the three record maps
export function indexRecords(entries) {
  const sessions = new Map()
  const parentOf = new Map() // child id -> edge
  const agents = new Map() // session id -> agent[]
  for (const { key, value } of entries) {
    if (value == null || typeof value !== 'object') continue
    if (key.startsWith(PREFIX.session)) sessions.set(value.id, value)
    else if (key.startsWith(PREFIX.edge)) parentOf.set(value.child, value)
    else if (key.startsWith(PREFIX.agent)) {
      const list = agents.get(value.sessionId) ?? []
      list.push(value)
      agents.set(value.sessionId, list)
    }
  }
  return { sessions, parentOf, agents }
}

// Walk up parent edges to the root. Guards against cycles.
export function rootOf(id, parentOf) {
  const seen = new Set()
  let at = id
  while (parentOf.has(at) && !seen.has(at)) {
    seen.add(at)
    at = parentOf.get(at).parent
  }
  return at
}

// Build the tree of nodes under one root session.
// `live` is $.agent.list() for the current session, used to show live status.
export function buildTree(rootId, { sessions, parentOf, agents }, { currentId, live = [] } = {}) {
  const childrenOf = new Map()
  for (const edge of parentOf.values()) {
    const list = childrenOf.get(edge.parent) ?? []
    list.push(edge)
    childrenOf.set(edge.parent, list)
  }

  const liveById = new Map(live.map((a) => [a.id, a]))
  const seen = new Set()

  function sessionNode(id, kind) {
    seen.add(id)
    const meta = sessions.get(id)
    const kids = (childrenOf.get(id) ?? [])
      .filter((e) => !seen.has(e.child))
      .sort((a, b) => (a.at ?? 0) - (b.at ?? 0))
      .map((e) => sessionNode(e.child, e.kind))
    return {
      type: 'session',
      id,
      kind,
      label: meta?.title || shortId(id),
      isCurrent: id === currentId,
      children: [...agentNodes(id), ...kids],
    }
  }

  function agentNodes(sessionId) {
    // Stored agents, with live ones from this session merged in
    const stored = agents.get(sessionId) ?? []
    const byId = new Map(stored.map((a) => [a.id, { ...a }]))
    if (sessionId === currentId) {
      for (const a of live) {
        const prev = byId.get(a.id) ?? { id: a.id, sessionId, at: a.startTime }
        byId.set(a.id, {
          ...prev,
          parentAgentId: prev.parentAgentId ?? a.parentId,
          type: prev.type ?? a.type,
          description: prev.description ?? a.description,
          isFork: prev.isFork ?? a.type === 'fork',
        })
      }
    }
    const all = [...byId.values()].sort((a, b) => (a.at ?? 0) - (b.at ?? 0))
    const under = (parentId) =>
      all
        .filter((a) => (a.parentAgentId ?? null) === parentId)
        .map((a) => ({
          type: 'agent',
          id: a.id,
          sessionId,
          kind: a.isFork ? 'forkAgent' : 'agent',
          label: a.description || a.type || shortId(a.id),
          detail: a.type,
          status: liveById.get(a.id)?.status,
          isCurrent: false,
          children: under(a.id),
        }))
    return under(null)
  }

  return sessionNode(rootId, 'root')
}

// Flatten a tree into display rows with box-drawing prefixes
export function flatten(node, prefix = '', isLast = true, isRoot = true) {
  const branch = isRoot ? '' : isLast ? '└─ ' : '├─ '
  const rows = [
    {
      id: node.id,
      type: node.type,
      kind: node.kind,
      isCurrent: node.isCurrent,
      sessionId: node.sessionId,
      isLive: node.status !== undefined,
      prefix: prefix + branch,
      text: GLYPH[node.kind] + ' ' + node.label + (node.status ? ' (' + node.status + ')' : ''),
    },
  ]
  const childPrefix = isRoot ? '' : prefix + (isLast ? '   ' : '│  ')
  node.children.forEach((child, i) => {
    rows.push(...flatten(child, childPrefix, i === node.children.length - 1, false))
  })
  return rows
}

// Plain-text rendering for /tree where no pane can draw (claude -p, the SDK)
export function formatText(rows) {
  return rows.map((r) => r.prefix + r.text + (r.isCurrent ? '  ← you are here' : '')).join('\n')
}

export function shortId(id) {
  return typeof id === 'string' ? id.slice(0, 8) : '?'
}

// A title from the first prompt: first line, trimmed to fit a row
export function titleFrom(text, max = 48) {
  const line = String(text ?? '').split('\n')[0].trim()
  return line.length > max ? line.slice(0, max - 1) + '…' : line
}
