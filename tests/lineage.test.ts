// Unit tests for the pure lineage logic. No hooks fire here.
import { expect, test } from 'claude-code/testing'
import {
  agentKey,
  buildTree,
  classifySwap,
  edgeKey,
  findSessionId,
  flatten,
  formatText,
  indexRecords,
  rootOf,
  sessionKey,
} from '../hooks/lineage.js'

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
