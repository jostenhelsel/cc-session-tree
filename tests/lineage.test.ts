// Unit tests for the pure lineage logic. No hooks fire here.
import { expect, test } from 'claude-code/testing'
import { agentKey, buildTree, classifySwap, edgeKey, findSessionId, flatten, formatText, indexRecords, rootOf, sessionKey, edgeFromTranscript, parseDerivedFrom, shouldStoreBackfill, namesFromTranscript, sessionLabel } from '../hooks/lineage.js'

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
      '└─ ⇉ ccc',
    ].join('\n'),
  )
})

test('only /branch and /clear make parent links', () => {
  expect(classifySwap({ command: 'branch', hadExplicitId: false, hadMessages: false })).toBe('branch')
  expect(classifySwap({ command: 'clear', hadExplicitId: false, hadMessages: false })).toBe('clear')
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

test('a derived-from record gives the session its parent, preferring fork over compact', () => {
  const text = ['{"type":"user"}', DERIVED_FROM, '{not json', ''].join('\n')
  expect(edgeFromTranscript(text, 'file-name-id', 7)).toEqual({
    child: '0844a5c7-2ce1-45cd-ae54-5986f7e3ae75',
    parent: '94c7ea2a-b656-463a-bdd9-31ffb91eeeb8',
    kind: 'fork',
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
