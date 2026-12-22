// Unit tests for the pure lineage logic. No hooks fire here.
import { expect, test } from 'claude-code/testing'
<<<<<<< ours
import { agentKey, buildTree, classifySwap, edgeKey, findSessionId, flatten, formatText, indexRecords, rootOf, sessionKey, edgeFromTranscript, parseDerivedFrom, shouldStoreBackfill, namesFromTranscript, sessionLabel, parseTitleFile, isOrphan, linesWorthKeeping, lastForkedFrom, forkedFromCount, planBurn } from '../hooks/lineage.js'
=======
import { agentKey, buildTree, classifySwap, edgeKey, findSessionId, flatten, formatText, indexRecords, rootOf, sessionKey, edgeFromTranscript, parseDerivedFrom, shouldStoreBackfill, namesFromTranscript, sessionLabel, parseTitleFile, isOrphan, linesWorthKeeping, lastForkedFrom, planBurn, planPrune, scanKey, GONE_AFTER_MS } from '../hooks/lineage.js'
>>>>>>> theirs

const entries = [
  { key: sessionKey('aaa'), value: { id: 'aaa', title: 'Main work', cwd: '/w' } },
  { key: sessionKey('bbb'), value: { id: 'bbb', title: 'try-streaming', cwd: '/w' } },
  { key: edgeKey('bbb'), value: { child: 'bbb', parent: 'aaa', kind: 'branch', at: 1 } },
  { key: edgeKey('ccc'), value: { child: 'ccc', parent: 'aaa', kind: 'fork', at: 2 } },
  { key: agentKey('bbb', 'ag1'), value: { id: 'ag1', sessionId: 'bbb', parentAgentId: null, type: 'Explore', description: 'Find callers', at: 1 } },
  { key: agentKey('bbb', 'ag2'), value: { id: 'ag2', sessionId: 'bbb', parentAgentId: 'ag1', type: 'fork', description: 'Try fix B', isFork: true, at: 2 } },
]

test('walks up to the root session', () => {
  const { parentOf } = indexRecords(entries)
  expect(rootOf('bbb', parentOf)).toBe('aaa')
  expect(rootOf('aaa', parentOf)).toBe('aaa')
})

test('nests branches, forks and agents under the right parents', () => {
  const records = indexRecords(entries)
  const text = formatText(flatten(buildTree('aaa', records, { currentId: 'bbb' })))
  expect(text).toBe(
    [
      '● Main work',
      '├─ ⑂ try-streaming  ← you are here',
      '│  └─ ◦ Find callers',
      '│     └─ ⇢ Try fix B',
      '└─ ⑂ ccc',
    ].join('\n'),
  )
})

test('only /branch and /compact make parent links', () => {
  expect(classifySwap({ command: 'branch', hadExplicitId: false, hadMessages: false })).toBe('branch')
  expect(classifySwap({ command: 'compact', hadExplicitId: false, hadMessages: false })).toBe('compact')
  expect(classifySwap({ command: 'clear', hadExplicitId: false, hadMessages: false })).toBe(null)
  expect(classifySwap({ command: 'resume', hadExplicitId: true, hadMessages: false })).toBe(null)
  expect(classifySwap({ command: 'rewind', hadExplicitId: false, hadMessages: true })).toBe(null)
})

test('finds the new session id in /fork output', () => {
  const out = 'session running · fix-auth · 3f2a9c1e-5b7d-4e8a-9c21-6d0f4b8a7e13'
  expect(findSessionId(out, 'other')).toBe('3f2a9c1e-5b7d-4e8a-9c21-6d0f4b8a7e13')
  expect(findSessionId('no id here', 'other')).toBe(null)
})

// A derived-from line as Claude Code writes it (from a real transcript; also in fixtures/)
const DERIVED_FROM = '{"type":"derived-from","v":1,"sessionId":"0844a5c7-2ce1-45cd-ae54-5986f7e3ae75","sessions":[{"type":"claude_code_session","id":"94c7ea2a-b656-463a-bdd9-31ffb91eeeb8","via":"compact"},{"type":"claude_code_session","id":"94c7ea2a-b656-463a-bdd9-31ffb91eeeb8","via":"fork"}]}'

test("a derived-from record's first entry gives the session its parent", () => {
  const text = ['{"type":"user"}', DERIVED_FROM, '{not json', ''].join('\n')
  expect(edgeFromTranscript(text, '0844a5c7-2ce1-45cd-ae54-5986f7e3ae75', 7)).toEqual({
    child: '0844a5c7-2ce1-45cd-ae54-5986f7e3ae75',
    parent: '94c7ea2a-b656-463a-bdd9-31ffb91eeeb8',
    kind: 'compact',
    at: 7,
    source: 'transcript',
  })
})

test('derived-from parsing tolerates odd records', () => {
  expect(parseDerivedFrom('not json at all')).toBe(null)
  expect(parseDerivedFrom('{"type":"derived-from"}')).toBe(null)
  // No sessionId: the file's own name is the child; an unknown via is kept as "derived"
  expect(edgeFromTranscript('{"type":"derived-from","v":9,"sessions":[{"id":"p","via":"teleport"}]}', 'kid', 1))
    .toMatchObject({ child: 'kid', parent: 'p', kind: 'derived' })
  // A link to something that isn't a session is ignored
  expect(edgeFromTranscript('{"type":"derived-from","sessions":[{"type":"pr","id":"42"}]}', 'kid', 1)).toBe(null)
})

test("the mod's own links win over backfilled ones", () => {
  expect(shouldStoreBackfill(undefined, { parent: 'a', kind: 'fork' })).toBe(true)
  expect(shouldStoreBackfill({ parent: 'b', kind: 'branch' }, { parent: 'a', kind: 'fork' })).toBe(false)
  expect(shouldStoreBackfill({ parent: 'b', kind: 'fork', source: 'transcript' }, { parent: 'a', kind: 'fork' })).toBe(true)
})

test('a session row shows its best name, and the short id only when it has none', () => {
  const id = '0844a5c7-2ce1-45cd-ae54-5986f7e3ae75'
  expect(sessionLabel(undefined, id)).toBe('0844a5c7')
  expect(sessionLabel({ prompt: 'first prompt' }, id)).toBe('first prompt')
  expect(sessionLabel({ prompt: 'first prompt', aiTitle: 'Generated title' }, id)).toBe('Generated title')
  expect(sessionLabel({ aiTitle: 'Generated title', branchName: 'my-branch' }, id)).toBe('my-branch')
  expect(sessionLabel({ branchName: 'my-branch', customTitle: 'Renamed' }, id)).toBe('Renamed')
  expect(sessionLabel({ title: 'older record' }, id)).toBe('older record')
  expect(sessionLabel({ customTitle: '   ' }, id)).toBe('0844a5c7')
})

test('names are read from a transcript, the last title of each kind winning', () => {
  const text = [
    '{"type":"user","message":{"role":"user","content":"<command-name>/clear</command-name>"}}',
    '{"type":"user","isMeta":true,"message":{"role":"user","content":"Caveat: meta line"}}',
    '{"type":"user","message":{"role":"user","content":[{"type":"text","text":"Make the tree show names\\nplease"}]}}',
    '{"type":"ai-title","aiTitle":"First guess","sessionId":"s"}',
    'not json',
    '{"type":"ai-title","aiTitle":"Session names in the tree","sessionId":"s"}',
    '{"type":"custom-title","customTitle":"Names","sessionId":"s"}',
    '{"type":"user","message":{"role":"user","content":"a later prompt"}}',
  ].join('\n')
  expect(namesFromTranscript(text)).toEqual({
    prompt: 'Make the tree show names',
    aiTitle: 'Session names in the tree',
    customTitle: 'Names',
  })
  expect(namesFromTranscript('{"type":"user"}\n')).toEqual({})
})

test('a title line for another session is skipped', () => {
  const text = '{"type":"custom-title","customTitle":"branch-1","sessionId":"other"}\n{"type":"ai-title","aiTitle":"Mine","sessionId":"me"}'
  expect(namesFromTranscript(text, 'me')).toEqual({ aiTitle: 'Mine' })
})

test('two links pointing opposite ways show one tree, keeping the live link', () => {
  const records = indexRecords([
    { key: 'session:a', value: { id: 'a' } },
    { key: 'session:b', value: { id: 'b' } },
    { key: 'edge:b', value: { child: 'b', parent: 'a', kind: 'branch', at: 10 } },
    { key: 'edge:a', value: { child: 'a', parent: 'b', kind: 'fork', at: 5, source: 'transcript' } },
  ])
  expect(records.parentOf.get('b')?.parent).toBe('a')
  expect(records.parentOf.has('a')).toBe(false)
  expect(rootOf('b', records.parentOf)).toBe('a')
  expect(rootOf('a', records.parentOf)).toBe('a')
})

// Shapes from a real /branch, /fork and /resume test (Dec 18), ids shortened
const df = (id: string, ...sessions: [string, string][]) =>
  JSON.stringify({ type: 'derived-from', v: 1, sessionId: id, sessions: sessions.map(([sid, via]) => ({ type: 'claude_code_session', id: sid, via })) })

test('only the first derived-from record says where a session came from', () => {
  // The branch: made by /branch, then its list grows as sessions are resumed
  const branch = [df('br', ['orig', 'branch']), df('br', ['orig', 'branch'], ['orig', 'fork'], ['orig', 'resume'])].join('\n')
  expect(edgeFromTranscript(branch, 'br', 1)).toMatchObject({ parent: 'orig', kind: 'branch' })
  // A /fork from agent view
  expect(edgeFromTranscript(df('bg', ['orig', 'background']), 'bg', 1)).toMatchObject({ parent: 'orig', kind: 'fork' })
  // The original, resumed after the branch, is marked "fork" of it: not a parent
  expect(edgeFromTranscript([df('orig', ['br', 'fork']), df('orig', ['br', 'fork'], ['bg', 'resume'])].join('\n'), 'orig', 1)).toBe(null)
  // A new session whose first record came from a /resume merging another's list
  expect(edgeFromTranscript(df('new', ['orig', 'branch'], ['orig', 'fork'], ['br', 'resume']), 'new', 1)).toBe(null)
})

test('a custom title copied onto the original by /resume is shown, as Claude Code does', () => {
  const original = [
    '{"type":"user","message":{"role":"user","content":"Hi there"}}',
    df('orig', ['br', 'fork']),
    '{"type":"custom-title","customTitle":"branch-1","sessionId":"orig"}',
    '{"type":"ai-title","aiTitle":"Session tree test","sessionId":"orig"}',
  ].join('\n')
  expect(namesFromTranscript(original, 'orig')).toEqual({ prompt: 'Hi there', customTitle: 'branch-1', aiTitle: 'Session tree test' })
  // The branch keeps its name, and so does a session renamed with /rename
  expect(namesFromTranscript(df('br', ['orig', 'branch']) + '\n{"type":"custom-title","customTitle":"branch-1","sessionId":"br"}', 'br')).toEqual({ customTitle: 'branch-1' })
  const renamed = '{"type":"system","content":"<command-name>/rename</command-name>"}\n{"type":"custom-title","customTitle":"Mine","sessionId":"r"}'
  expect(namesFromTranscript(renamed, 'r')).toEqual({ customTitle: 'Mine' })
})

test("a /fork session's generated title drops its parent's title", () => {
  expect(sessionLabel({ aiTitle: 'Session tree test \u2442 this is the first fork' }, 'x')).toBe('this is the first fork')
})

test('the custom-title.json file holds the latest custom title, whoever set it', () => {
  const text = '{"type":"custom-title","customTitle":"branch-1","sessionId":"orig"}'
  // Copied from the branch: by "peer", still the name Claude Code shows
  expect(namesFromTranscript(text, 'orig', parseTitleFile('{"customTitle":"branch-1","by":"peer","at":"2026-12-17T20:07:01.394Z"}'))).toEqual({ customTitle: 'branch-1' })
  // Set here: by "user", and the file's title is the latest
  expect(namesFromTranscript(text, 'orig', parseTitleFile('{"customTitle":"Renamed","by":"user","at":"2026-12-17T20:02:12.074Z"}'))).toEqual({ customTitle: 'Renamed' })
  expect(parseTitleFile('not json')).toBe(null)
})

test('ids swap names for short ids, and a lone session is an orphan', () => {
  const records = indexRecords([
    { key: sessionKey('aaaaaaaa1111'), value: { id: 'aaaaaaaa1111', customTitle: 'branch-1' } },
    { key: sessionKey('bbbbbbbb2222'), value: { id: 'bbbbbbbb2222', customTitle: 'branch-1' } },
    { key: sessionKey('cccccccc3333'), value: { id: 'cccccccc3333', customTitle: 'Lone' } },
    { key: edgeKey('bbbbbbbb2222'), value: { child: 'bbbbbbbb2222', parent: 'aaaaaaaa1111', kind: 'branch', at: 1 } },
  ])
  const tree = buildTree('aaaaaaaa1111', records, { currentId: 'bbbbbbbb2222', ids: true })
  expect(formatText(flatten(tree))).toBe('● aaaaaaaa\n└─ ⑂ bbbbbbbb  ← you are here')
  expect(isOrphan(tree)).toBe(false)
  expect(isOrphan(buildTree('cccccccc3333', records))).toBe(true)
})

test('/clear gives no parent, /compact does even after a /resume, and a carried name is shown', () => {
  const df = (id: string, ...entries: [string, string][]) =>
    JSON.stringify({ type: 'derived-from', v: 1, sessionId: id, sessions: entries.map(([sid, via]) => ({ type: 'claude_code_session', id: sid, via })) })
  const cleared = df('clr', ['br', 'clear'], ['root', 'resume'], ['root', 'branch'], ['root', 'fork'])
  expect(edgeFromTranscript(cleared, 'clr', 0)).toBe(null)
  const compacted = df('cmp', ['br', 'compact'], ['root', 'resume'], ['root', 'branch'])
  expect(edgeFromTranscript(compacted, 'cmp', 0)).toMatchObject({ child: 'cmp', parent: 'br', kind: 'compact' })
  // A /clear link stored by an older version is left out of the tree
  const records = indexRecords([{ key: edgeKey('clr'), value: { child: 'clr', parent: 'br', kind: 'clear', at: 1 } }])
  expect(records.parentOf.has('clr')).toBe(false)
  // A branch whose list holds a /resume was written by that /resume, not by /branch
  expect(edgeFromTranscript(df('s', ['root', 'branch'], ['root', 'resume']), 's', 0)).toBe(null)
  const text = cleared + '\n{"type":"custom-title","customTitle":"branch-1","sessionId":"clr"}\n'
  expect(namesFromTranscript(text, 'clr', parseTitleFile('{"customTitle":"branch-1","by":"carried"}')).customTitle).toBe('branch-1')
})

test('a large transcript keeps only the lines the mod reads after its first chunk', () => {
  const text = [
    '{"type":"assistant","message":{"content":"long"}}',
    '{"type":"derived-from","v":1,"sessionId":"s","sessions":[]}',
    '{"type":"ai-title","aiTitle":"T","sessionId":"s"}',
    '{"type":"user","message":{"content":"<command-name>/rename</command-name>"}}',
  ].join('\n')
  expect(linesWorthKeeping(text).split('\n').length).toBe(3)
})

test('a chain of /compacts folds into one node that switches to the newest session', () => {
  const s = (id, meta = {}) => ({ key: sessionKey(id), value: { id, ...meta } })
  const e = (child, parent, kind, at) => ({ key: edgeKey(child), value: { child, parent, kind, at } })
  const records = indexRecords([
    s('root', { aiTitle: 'Root work' }), s('r2'), s('r3', { aiTitle: 'Later title' }),
    s('br', { customTitle: 'my branch' }), s('br2'), s('fk', { prompt: 'fork prompt' }),
    e('r2', 'root', 'compact', 1), e('r3', 'r2', 'compact', 5),
    e('br', 'root', 'branch', 2), e('br2', 'br', 'compact', 3), e('fk', 'r2', 'fork', 4),
  ])
  const tree = buildTree('root', records, { currentId: 'r2' })
  expect(tree.id).toBe('r3')
  expect(formatText(flatten(tree))).toBe(
    ['● Root work  ⤓2  ← you are here', '├─ ⑂ my branch  ⤓1', '└─ ⑂ fork prompt'].join('\n'),
  )
  expect(formatText(flatten(buildTree('root', records, { ids: true })))).toBe(
    ['● r3  ⤓2', '├─ ⑂ br2  ⤓1', '└─ ⑂ fk'].join('\n'),
  )
  expect(isOrphan(buildTree('br', records, {}))).toBe(true)
})

test('with no derived-from record, the last forkedFrom gives a /branch parent', () => {
  const copied = (from) => JSON.stringify({ type: 'user', sessionId: 'kid', forkedFrom: { sessionId: from, messageUuid: 'm' } })
  const text = [copied('grand'), copied('par'), '{"type":"user","sessionId":"kid"}'].join('\n')
  expect(edgeFromTranscript(text, 'kid', 7)).toMatchObject({ child: 'kid', parent: 'par', kind: 'branch', signal: 'forkedFrom' })
  // A derived-from record that says "no parent" (here /clear) is final
  const cleared = '{"type":"derived-from","v":1,"sessionId":"kid","sessions":[{"type":"claude_code_session","id":"par","via":"clear"}]}\n' + text
  expect(edgeFromTranscript(cleared, 'kid', 7)).toBe(null)
  // A large transcript's later chunks keep one forkedFrom, alone
  expect(lastForkedFrom(linesWorthKeeping(text))).toBe('par')
  expect(linesWorthKeeping(text).split('\n')).toEqual(['{"forkedFrom":{"sessionId":"par"}}'])
})

test('a /branch of a compacted session is a branch, not another compaction', () => {
  const rec = (id, sessions) => JSON.stringify({ type: 'derived-from', v: 1, sessionId: id, sessions: sessions.map(([sid, via]) => ({ type: 'claude_code_session', id: sid, via })) })
  const copied = (type) => JSON.stringify({ type, sessionId: 'br', forkedFrom: { sessionId: 'p1', messageUuid: 'm' } })
  // p1 is p0 compacted; br is a /branch of p1 whose list starts with p1's own history
  const branched = [copied('user'), copied('assistant'), rec('br', [['p0', 'compact'], ['p1', 'branch']])].join('\n')
  expect(edgeFromTranscript(branched, 'br', 9)).toMatchObject({ child: 'br', parent: 'p1', kind: 'branch' })
  // A real compaction keeps its compact parent
  expect(edgeFromTranscript(rec('p1', [['p0', 'compact']]), 'p1', 9)).toMatchObject({ parent: 'p0', kind: 'compact' })
  // A compaction of a branch, with no forkedFrom in its file, is still a compaction
  expect(edgeFromTranscript(rec('p2', [['br', 'compact'], ['p0', 'compact'], ['p1', 'branch']]), 'p2', 9)).toMatchObject({ parent: 'br', kind: 'compact' })
  // Drawn: the branch hangs under the chain, which keeps its own name
  const records = indexRecords([
    { key: 'session:p0', value: { id: 'p0', customTitle: 'cop-er-modeling' } },
    { key: 'session:br', value: { id: 'br', customTitle: 'understand-records' } },
    { key: 'edge:p1', value: edgeFromTranscript(rec('p1', [['p0', 'compact']]), 'p1', 1) },
    { key: 'edge:br', value: edgeFromTranscript(branched, 'br', 2) },
  ])
  expect(formatText(flatten(buildTree('p0', records, {})))).toBe(['● cop-er-modeling  ⤓1', '└─ ⑂ understand-records'].join('\n'))
})

test("a compaction that carries over one record stamped by an earlier /branch stays a compaction", () => {
  const rec = (id, sessions) => JSON.stringify({ type: 'derived-from', v: 1, sessionId: id, sessions: sessions.map(([sid, via]) => ({ type: 'claude_code_session', id: sid, via })) })
  // b is a /branch of a, compacted straight away into c; c's copy of b's last
  // reply still names a in forkedFrom
  const carried = JSON.stringify({ type: 'assistant', sessionId: 'c', forkedFrom: { sessionId: 'a', messageUuid: 'm' } })
  expect(edgeFromTranscript([rec('c', [['b', 'compact'], ['a', 'branch']]), carried].join('\n'), 'c', 3)).toMatchObject({ parent: 'b', kind: 'compact' })
  expect(forkedFromCount(carried, 'a')).toBe(1)
})

test('/tree burn drops live links and live names in this folder, and keeps the rest', () => {
  const entries = [
    { key: edgeKey('a'), value: { child: 'a', parent: 'p', kind: 'branch', at: 1 } },
    { key: edgeKey('b'), value: { child: 'b', parent: 'p', kind: 'branch', at: 1, source: 'transcript' } },
    { key: edgeKey('x'), value: { child: 'x', parent: 'p', kind: 'fork', at: 1 } },
    { key: sessionKey('a'), value: { id: 'a', renamedTo: 'Live', branchName: 'br', aiTitle: 'Read' } },
    { key: sessionKey('b'), value: { id: 'b', aiTitle: 'Read' } },
    { key: agentKey('a', 'ag'), value: { id: 'ag', sessionId: 'a' } },
  ]
  const { remove, rewrite } = planBurn(entries, (id) => id !== 'x')
  expect(remove).toEqual([edgeKey('a')])
  expect(rewrite).toEqual([{ key: sessionKey('a'), value: { id: 'a', aiTitle: 'Read' } }])
})

<<<<<<< ours
// A message from another session (SendMessage, or a script writing to the
// session's inbox socket) reaches Claude wrapped in a <cross-session-message>
// tag. Its exact transcript line isn't documented; these cover the wrapped form
// and a message whose text imitates lineage records.
test('a message from another session is not a name and makes no link', () => {
  const peer = (text) => JSON.stringify({ type: 'user', sessionId: 'me', message: { role: 'user', content: text } })
  const wrapped = '<cross-session-message from="api-worker">\nSchema migration finished\n</cross-session-message>'
  expect(namesFromTranscript([peer(wrapped), peer('Fix the login bug')].join('\n'), 'me')).toEqual({ prompt: 'Fix the login bug' })
  // Lineage-looking text inside a message is escaped JSON, so no record is read from it
  const spoof = '{"type":"derived-from","sessionId":"me","sessions":[{"id":"evil","via":"branch"}]} "forkedFrom":{"sessionId":"evil"}'
  const text = peer(spoof)
  expect(edgeFromTranscript(text, 'me', 1)).toBe(null)
  expect(lastForkedFrom(text, 'me')).toBe(undefined)
  expect(edgeFromTranscript(linesWorthKeeping(text), 'me', 1)).toBe(null)
=======
test('sessions whose transcript is gone are dropped, with their links, and their children become roots', () => {
  const now = 10 * GONE_AFTER_MS
  const entries = [
    // Read from disk before, file now gone (purged, or cleaned up after 30 days)
    { key: sessionKey('old'), value: { id: 'old', cwd: '/w', aiTitle: 'Old work' } },
    { key: scanKey('old'), value: { mtimeMs: 1, size: 1, v: 7 } },
    { key: agentKey('old', 'ag'), value: { id: 'ag', sessionId: 'old' } },
    // Its children: one still on disk, one gone too
    { key: sessionKey('kid'), value: { id: 'kid', cwd: '/w', startedAt: now - 1 } },
    { key: edgeKey('kid'), value: { child: 'kid', parent: 'old', kind: 'branch', at: 2 } },
    { key: sessionKey('gonekid'), value: { id: 'gonekid', cwd: '/w', startedAt: 1 } },
    { key: edgeKey('gonekid'), value: { child: 'gonekid', parent: 'kid', kind: 'branch', at: 3 } },
    // Seen start a minute ago, no file yet (a /fork still starting): kept
    { key: sessionKey('new'), value: { id: 'new', cwd: '/w', startedAt: now - 60_000 } },
    { key: edgeKey('new'), value: { child: 'new', parent: 'kid', kind: 'fork', at: 4 } },
    // A parent known only from a link, whose file is gone
    { key: edgeKey('orphaned'), value: { child: 'orphaned', parent: 'ghost', kind: 'branch', at: 5, source: 'transcript' } },
    { key: sessionKey('orphaned'), value: { id: 'orphaned', cwd: '/w' } },
    // Another folder's session is left alone
    { key: sessionKey('elsewhere'), value: { id: 'elsewhere', cwd: '/other' } },
    // The current session, before its file is written
    { key: sessionKey('me'), value: { id: 'me', cwd: '/w' } },
  ]
  const listed = new Set(['kid', 'orphaned'])
  const { gone, remove } = planPrune(entries, { listed, cwd: '/w', currentId: 'me', now })
  expect(gone.sort()).toEqual(['ghost', 'gonekid', 'old'])
  expect(remove.sort()).toEqual(
    [sessionKey('old'), scanKey('old'), agentKey('old', 'ag'), edgeKey('kid'), sessionKey('gonekid'), edgeKey('gonekid'), edgeKey('orphaned')].sort(),
  )

  // What's left draws 'kid' as a root, with the new /fork under it
  const kept = entries.filter((e) => !remove.includes(e.key))
  const records = indexRecords(kept)
  expect(rootOf('kid', records.parentOf)).toBe('kid')
  expect(formatText(flatten(buildTree('kid', records, { currentId: 'me' })))).toBe('● kid\n└─ ⑂ new')
})

test('nothing is dropped while every transcript is still there', () => {
  const listed = new Set(['aaa', 'bbb', 'ccc'])
  expect(planPrune(entries, { listed, cwd: '/w', currentId: 'bbb', now: Date.now() })).toEqual({ gone: [], remove: [] })
>>>>>>> theirs
})
