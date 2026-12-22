// Pure lineage logic: no mods API calls in this file, so it can be unit tested
// directly and reused by both the pane and the /tree text fallback.
//
// The data model is three kinds of record, kept in $.store under one key each
// (one key per record, so two sessions writing at once don't overwrite each other):
//
//   session:<id>            { id, cwd, startedAt, customTitle?, branchName?, aiTitle?,
//                             renamedTo?, summary?, prompt?, title? (older records) }
//                           The row shows the best name it has, see sessionLabel.
//   edge:<childId>          { child, parent, kind, at, source? }
//                           kind: 'branch' | 'fork' | 'clear' | 'compact' | 'derived'
//                           source: 'transcript' when backfilled from a derived-from record
//   scan:<sessionId>        { mtimeMs, size, v }  a transcript already read for backfill
//   agent:<sessionId>:<id>  { id, sessionId, parentAgentId, type, description, isFork, at }
//
// A session has at most one parent edge. Agents (subagents, forked subagents,
// /subtask) hang under the session that spawned them, and under their parent
// agent when they were spawned by another agent.

export const PREFIX = {
  session: 'session:',
  edge: 'edge:',
  agent: 'agent:',
  scan: 'scan:',
}

export function sessionKey(id) {
  return PREFIX.session + id
}

export function edgeKey(childId) {
  return PREFIX.edge + childId
}

export function scanKey(sessionId) {
  return PREFIX.scan + sessionId
}

export function agentKey(sessionId, agentId) {
  return PREFIX.agent + sessionId + ':' + agentId
}

// Glyphs shown before each kind of node
export const GLYPH = {
  root: '●',
  branch: '⑂',
  fork: '⑂', // same as branch: both copy the parent's whole context
  clear: '↻',
  compact: '⤓',
  derived: '⇠',
  agent: '◦',
  forkAgent: '⇢',
}

// Decide what kind of swap a session.load was, from the slash command that
// caused it (if one was seen) and the event's own fields.
// Returns null for swaps that are not parentage (resume, rewind, /clear).
// /clear makes a new session that inherits no context, so it gets no parent
// (Dec 18): the tree is about where context came from. /compact does carry a
// summary over, so it stays a child.
export function classifySwap({ command, hadExplicitId, hadMessages }) {
  if (hadMessages) return null // a rewind keeps the same session
  if (command === 'branch') return 'branch'
  if (command === 'compact') return 'compact'
  return null // /clear, /resume, or a swap we can't name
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
  const edges = []
  for (const { key, value } of entries) {
    if (value == null || typeof value !== 'object') continue
    if (key.startsWith(PREFIX.session)) sessions.set(value.id, value)
    else if (key.startsWith(PREFIX.edge)) edges.push(value)
    else if (key.startsWith(PREFIX.agent)) {
      const list = agents.get(value.sessionId) ?? []
      list.push(value)
      agents.set(value.sessionId, list)
    }
  }
  // Take the links the mod saw live first, then older links first, and drop any
  // link that would close a loop (a session ending up its own ancestor), so a
  // pair of links pointing opposite ways can't show the same sessions twice.
  edges.sort((a, b) => (a.source === 'transcript') - (b.source === 'transcript') || (a.at ?? 0) - (b.at ?? 0))
  for (const edge of edges) {
    if (!edge.child || !edge.parent || edge.child === edge.parent || parentOf.has(edge.child)) continue
    // Links an older version stored for /clear: no context came across them
    if (edge.kind === 'clear') continue
    if (isAncestor(edge.child, edge.parent, parentOf)) continue
    parentOf.set(edge.child, edge)
  }
  return { sessions, parentOf, agents }
}

// Whether `id` is `of` or one of its ancestors
function isAncestor(id, of, parentOf) {
  const seen = new Set()
  let at = of
  while (at !== undefined && !seen.has(at)) {
    if (at === id) return true
    seen.add(at)
    at = parentOf.get(at)?.parent
  }
  return false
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
export function buildTree(rootId, { sessions, parentOf, agents }, { currentId, live = [], ids = false } = {}) {
  const childrenOf = new Map()
  for (const edge of parentOf.values()) {
    const list = childrenOf.get(edge.parent) ?? []
    list.push(edge)
    childrenOf.set(edge.parent, list)
  }

  const liveById = new Map(live.map((a) => [a.id, a]))
  const seen = new Set()

  // A /compact only carries the same work on, so a chain of compactions is one
  // node: it keeps the glyph of where the chain started, counts its compactions,
  // and Enter on it resumes the newest session. Branches made from any session
  // in the chain hang under the one node.
  function compactChain(id) {
    const chain = [id]
    let at = id
    for (;;) {
      seen.add(at)
      const next = (childrenOf.get(at) ?? [])
        .filter((e) => e.kind === 'compact' && !seen.has(e.child))
        .sort((a, b) => (b.at ?? 0) - (a.at ?? 0))[0]
      if (!next) return chain
      chain.push(next.child)
      at = next.child
    }
  }

  // The chain's name: a name someone gave a later session, else the first's
  function chainLabel(chain) {
    for (const member of [...chain].reverse()) {
      const meta = sessions.get(member)
      if (['customTitle', 'renamedTo', 'branchName'].some((f) => typeof meta?.[f] === 'string' && meta[f].trim())) {
        return sessionLabel(meta, member)
      }
    }
    return sessionLabel(sessions.get(chain[0]), chain[0])
  }

  function sessionNode(id, kind) {
    const chain = compactChain(id)
    const newest = chain[chain.length - 1]
    const kids = chain
      .flatMap((member) => (childrenOf.get(member) ?? []).filter((e) => !seen.has(e.child)))
      .sort((a, b) => (a.at ?? 0) - (b.at ?? 0))
      .map((e) => (seen.has(e.child) ? null : sessionNode(e.child, e.kind)))
      .filter(Boolean)
    return {
      type: 'session',
      id: newest,
      chain,
      compactions: chain.length - 1,
      kind,
      label: ids ? shortId(newest) : chainLabel(chain),
      isCurrent: chain.includes(currentId),
      children: [...chain.flatMap((member) => agentNodes(member)), ...kids],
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
// A tree is an orphan when its root session has no parent (it is a root) and no
// /branch or /fork children. Subagents don't count as links, and /compact
// folds into the session's own node.
export function isOrphan(tree) {
  return tree.type === 'session' && !tree.children.some((c) => c.type === 'session')
}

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
      text: GLYPH[node.kind] + ' ' + node.label + (node.compactions ? '  ' + GLYPH.compact + node.compactions : '') + (node.status ? ' (' + node.status + ')' : ''),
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

// ---------------------------------------------------------------------------
// Backfill from transcripts
//
// Claude Code writes a `derived-from` line into some session transcripts
// (~/.claude/projects/<project>/<session-id>.jsonl). It isn't documented; the
// shape below is from a real file:
//
//   { "type": "derived-from", "v": 1, "sessionId": "<this session>",
//     "sessions": [ { "type": "claude_code_session", "id": "<parent>", "via": "fork" }, ... ] }
//
// We read it defensively: unknown versions, fields and `via` values are kept
// or ignored, never fatal.

// What the records mean, from real transcripts (Dec 18): `sessions` is the
// session's whole history of where its content came from, oldest first, and
// it grows. A /resume appends the session resumed from (via "resume") and
// merges in that session's own list, and resuming the original after a
// /branch marks it "fork" of the branch. So only the first entry of the first
// record says where a session came from, and only when it was made from
// another session: via "branch" (/branch), "background" (/fork in agent
// view), "compact" or "clear". A first record that already holds a "resume"
// was written by a later /resume, and a "fork" entry is that mark on the
// original, so neither gives a parent.
//
// /clear and /compact write differently (seen Dec 18): the new session's
// first record puts its own entry first ("clear" from the session it was
// cleared from) and then copies that session's history, /resumes included.
// So a first entry via "compact" is the parent even when the list holds a
// "resume". A first entry via "clear" gives no parent: /clear carries no
// context over, and the tree follows context.
const NOT_A_PARENT = new Set(['fork', 'resume', 'clear'])

// Map a `via` value to one of our edge kinds
export function kindFromVia(via) {
  if (via === 'background') return 'fork'
  if (via === 'fork' || via === 'branch' || via === 'clear' || via === 'compact') return via
  return 'derived'
}

// Parse one transcript line; returns { child, parents: [{ id, via }] } or null
export function parseDerivedFrom(line) {
  if (typeof line !== 'string' || !line.includes('derived-from')) return null
  let rec
  try {
    rec = JSON.parse(line)
  } catch {
    return null
  }
  if (!rec || rec.type !== 'derived-from' || !Array.isArray(rec.sessions)) return null
  const parents = []
  for (const s of rec.sessions) {
    if (!s || typeof s.id !== 'string' || s.id === '') continue
    // Only sessions; a future record might point at other things
    if (s.type !== undefined && s.type !== 'claude_code_session') continue
    parents.push({ id: s.id, via: typeof s.via === 'string' ? s.via : undefined })
  }
  return { child: typeof rec.sessionId === 'string' ? rec.sessionId : undefined, version: rec.v, parents }
}

// Read a whole transcript and return the parent edge it records, or null.
// `fileSessionId` is the file's name without .jsonl, used when a record has no
// sessionId. Only the file's first derived-from record counts (see above).
//
// When the file has no derived-from record of its own (Claude Code may not
// write one; see docs/NOTES.md), the fallback is `forkedFrom`, which /branch
// stamps on every entry it copies (seen Dec 18). The last one in the file was
// copied from the nearest parent. A derived-from record that says "no parent"
// (/clear, /resume) is final, so the fallback never brings /clear back.
export function edgeFromTranscript(text, fileSessionId, at) {
  for (const line of String(text).split('\n')) {
    const rec = parseDerivedFrom(line)
    if (!rec) continue
    const child = rec.child ?? fileSessionId
    // A record copied in for another session doesn't describe this one
    if (child !== fileSessionId) continue
    const first = rec.parents[0]
    if (!first || first.id === child) return null
    const ownsList = first.via === 'compact'
    if (!ownsList && rec.parents.some((p) => p.via === 'resume')) return null
    if (NOT_A_PARENT.has(first.via)) return null
    // A /branch made from a session that was itself compacted can list the
    // parent's own history first, so its first entry is the parent's
    // "compact" and the "branch" entry comes later (suspected Dec 21, from a
    // tree that showed the branch folded into its parent's compact chain).
    // /branch stamps forkedFrom on the entries it copies; a /compact isn't
    // known to. So when the file has forkedFrom and the list names that
    // session via "branch", the branch wins.
    // A compaction can carry one record over from the session it continues,
    // and that record may still hold the forkedFrom of an earlier /branch
    // (reported Dec 21, unconfirmed). /branch stamps every entry it copies,
    // and it copies at least a prompt and a reply, so one stamp alone isn't
    // a /branch: without this, compacting a fresh branch read as a branch of
    // the branch's parent.
    if (first.via === 'compact') {
      const from = lastForkedFrom(text, fileSessionId)
      if (from && from !== first.id && forkedFromCount(text, from) >= 2 && rec.parents.some((p) => p.id === from && p.via === 'branch')) {
        return { child, parent: from, kind: 'branch', at, source: 'transcript', signal: 'forkedFrom' }
      }
    }
    return { child, parent: first.id, kind: kindFromVia(first.via), at, source: 'transcript' }
  }
  const parent = lastForkedFrom(text, fileSessionId)
  return parent ? { child: fileSessionId, parent, kind: 'branch', at, source: 'transcript', signal: 'forkedFrom' } : null
}

const FORKED_FROM = /"forkedFrom"\s*:\s*\{[^}]*?"sessionId"\s*:\s*"([^"]+)"/g

// The session id in the last `forkedFrom` in `text` that isn't the file's own
export function lastForkedFrom(text, fileSessionId) {
  let found
  for (const m of String(text).matchAll(FORKED_FROM)) if (m[1] !== fileSessionId) found = m[1]
  return found
}

// How many entries in `text` carry a forkedFrom naming `sessionId`
export function forkedFromCount(text, sessionId) {
  let n = 0
  for (const m of String(text).matchAll(FORKED_FROM)) if (m[1] === sessionId) n++
  return n
}

// $.fs.read gives at most 4 MiB at a time, so a larger transcript is read in
// chunks of this size. The first chunk is kept whole (it holds the first
// prompt); later ones keep only the lines this mod reads, so a long session
// never sits in memory whole.
export const TRANSCRIPT_CHUNK = 4 * 1024 * 1024

export function linesWorthKeeping(text) {
  const kept = String(text)
    .split('\n')
    .filter((l) => l.includes('"derived-from"') || l.includes('-title"') || l.includes('"summary"') || l.includes('/rename</command-name>'))
  // Every copied entry carries forkedFrom; keep only the chunk's last one, alone
  const forked = lastForkedFrom(text)
  if (forked) kept.push(JSON.stringify({ forkedFrom: { sessionId: forked } }))
  return kept.join('\n')
}

// What `/tree burn` changes for the sessions `inFolder(id)` accepts: links the
// mod saw live (no `source`) are deleted, and the names it saw live
// (renamedTo, branchName) are dropped from session records. Links and names
// read from transcripts, and subagent records, are kept; a rescan then
// rebuilds the rest. Returns { remove: [key], rewrite: [{ key, value }] }.
export const LIVE_NAME_FIELDS = ['renamedTo', 'branchName']

export function planBurn(entries, inFolder) {
  const remove = []
  const rewrite = []
  for (const { key, value } of entries) {
    if (!value || typeof value !== 'object') continue
    if (key.startsWith(PREFIX.edge) && value.source === undefined && inFolder(value.child)) remove.push(key)
    else if (key.startsWith(PREFIX.session) && inFolder(value.id) && LIVE_NAME_FIELDS.some((f) => value[f] !== undefined)) {
      const kept = { ...value }
      for (const f of LIVE_NAME_FIELDS) delete kept[f]
      rewrite.push({ key, value: kept })
    }
  }
  return { remove, rewrite }
}

// Sessions whose transcript is gone: deleted by `claude purge`, by Claude
// Code's own cleanup (`cleanupPeriodDays`, 30 days by default) or by hand.
// `listed` holds the ids of the .jsonl files now in this folder. A session of
// this folder (`cwd`) that isn't listed is gone when the mod read its file
// before (a scan record), knows it only from a transcript (no startedAt), or
// saw it start more than a day ago (a session that never wrote a transcript).
// A session it saw start recently is kept, since its file may not exist yet,
// and so is the current session. An id with no record of its own, named by a
// link in this folder, is gone too. Returns { gone: [id], remove: [key] }:
// the gone sessions' records, scan records, subagents and every link to or
// from them, so a child whose parent is gone becomes a root.
export const GONE_AFTER_MS = 24 * 60 * 60 * 1000

export function planPrune(entries, { listed, cwd, currentId, now }) {
  const sessions = new Map()
  const scanned = new Set()
  const edges = []
  const agents = []
  for (const { key, value } of entries) {
    if (key.startsWith(PREFIX.scan)) scanned.add(key.slice(PREFIX.scan.length))
    else if (!value || typeof value !== 'object') continue
    else if (key.startsWith(PREFIX.session)) sessions.set(value.id, value)
    else if (key.startsWith(PREFIX.edge)) edges.push({ key, value })
    else if (key.startsWith(PREFIX.agent)) agents.push({ key, value })
  }
  const inFolder = (id) => listed.has(id) || sessions.get(id)?.cwd === cwd
  const gone = new Set()
  const check = (id, namedHere) => {
    if (!id || listed.has(id) || id === currentId || gone.has(id)) return
    const s = sessions.get(id)
    if (!s) {
      if (namedHere) gone.add(id)
      return
    }
    if (s.cwd !== cwd) return
    const read = scanned.has(id) || s.startedAt === undefined
    const old = typeof s.startedAt === 'number' && now - s.startedAt > GONE_AFTER_MS
    if (read || old) gone.add(id)
  }
  for (const id of sessions.keys()) check(id, false)
  for (const { value } of edges) {
    check(value.child, inFolder(value.parent))
    check(value.parent, inFolder(value.child))
  }
  const remove = new Set()
  for (const id of gone) {
    if (sessions.has(id)) remove.add(sessionKey(id))
    if (scanned.has(id)) remove.add(scanKey(id))
  }
  for (const { key, value } of edges) if (gone.has(value.child) || gone.has(value.parent)) remove.add(key)
  for (const { key, value } of agents) if (gone.has(value.sessionId)) remove.add(key)
  return { gone: [...gone], remove: [...remove] }
}

// Whether a backfilled edge may be stored over what's already there.
// The mod's own edges (seen live) always win over ones read from transcripts.
export function shouldStoreBackfill(existing, edge) {
  if (!edge) return false
  if (!existing) return true
  if (existing.source !== 'transcript') return false
  return existing.parent !== edge.parent || existing.kind !== edge.kind
}

// The name a session row shows: the best one known, else the short id.
//   customTitle  set with /rename or /branch, read from the transcript
//   renamedTo    a /rename the mod saw live, until the transcript is read again
//   branchName   typed after /branch (`/branch [name]`)
//   aiTitle      the title Claude Code generates for a session
//   summary      an older kind of generated title
//   title        what earlier versions of this mod stored
//   prompt       the session's first prompt
export const NAME_ORDER = ['customTitle', 'renamedTo', 'branchName', 'aiTitle', 'summary', 'title', 'prompt']

export function sessionLabel(meta, id) {
  for (const field of NAME_ORDER) {
    let value = meta?.[field]
    if (typeof value !== 'string' || !value.trim()) continue
    // A /fork session's generated title repeats its parent's: "Parent ⑂ prompt".
    // The tree already shows the parent, so keep the part after the mark.
    if (field === 'aiTitle' && value.includes(' \u2442 ')) value = value.slice(value.lastIndexOf(' \u2442 ') + 3)
    if (value.trim()) return titleFrom(value)
  }
  return shortId(id)
}

// The text of a transcript's user message, or '' when it isn't one a person typed
function promptText(rec) {
  if (rec.type !== 'user' || rec.isMeta || rec.isSidechain || rec.isCompactSummary) return ''
  const content = rec.message?.content
  let text = ''
  if (typeof content === 'string') text = content
  else if (Array.isArray(content)) {
    const block = content.find((b) => b && b.type === 'text' && typeof b.text === 'string')
    text = block ? block.text : ''
  }
  text = text.trim()
  // Slash commands, command output and other tagged lines aren't prompts
  if (!text || text.startsWith('<') || text.startsWith('/')) return ''
  return text
}

// Read a whole transcript and return the names it records for its session.
// The transcript format isn't documented, so this is best effort and tolerant:
// custom-title and ai-title lines (the last of each wins), summary lines, and
// the first prompt a person typed. Fields it can't find are left out.
// A title line naming another session (copied in by /branch, say) is skipped
// when `fileSessionId` is given.
export function namesFromTranscript(text, fileSessionId, titleFile) {
  const names = {}
  // Match the name Claude Code shows (decided Dec 18): any custom title this
  // session's transcript or <session-id>/custom-title.json holds counts, even
  // one /resume copied from a branch ("by":"peer") or /clear kept from the old
  // session ("by":"carried"). The pane's `i` toggle tells same-named sessions
  // apart.
  const byFile = titleFile && typeof titleFile.customTitle === 'string' ? titleFile : null
  for (const line of String(text).split('\n')) {
    if (!line.startsWith('{')) continue
    // Cheap check before parsing: only a few line types matter
    const mayName = line.includes('-title"') || line.includes('"summary"')
    if (!mayName && names.prompt) continue
    let rec
    try {
      rec = JSON.parse(line)
    } catch {
      continue
    }
    if (!rec || typeof rec !== 'object') continue
    const other = fileSessionId !== undefined && typeof rec.sessionId === 'string' && rec.sessionId !== fileSessionId
    if (other && rec.type !== 'user') continue
    if (rec.type === 'custom-title' && typeof rec.customTitle === 'string' && rec.customTitle.trim()) {
      names.customTitle = rec.customTitle.trim()
    } else if (rec.type === 'ai-title' && typeof rec.aiTitle === 'string' && rec.aiTitle.trim()) {
      names.aiTitle = rec.aiTitle.trim()
    } else if (rec.type === 'summary' && typeof rec.summary === 'string' && rec.summary.trim()) {
      names.summary = rec.summary.trim()
    } else if (!names.prompt) {
      const typed = promptText(rec)
      if (typed) names.prompt = titleFrom(typed)
    }
  }
  // The title file holds the latest title
  if (byFile && byFile.customTitle.trim()) names.customTitle = byFile.customTitle.trim()
  return names
}

// Parse a <session-id>/custom-title.json file; null when it isn't one
export function parseTitleFile(text) {
  try {
    const rec = JSON.parse(String(text))
    return rec && typeof rec === 'object' && typeof rec.customTitle === 'string' ? rec : null
  } catch {
    return null
  }
}
