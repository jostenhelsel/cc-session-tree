// Hook tests: fire the events Claude Code would, with $.store and the session stubbed.
import { expect, test } from 'claude-code/testing'
import { recordSwap } from '../hooks/register.js'

const PANE = {
  plugin: 'session-tree',
  component: 'Pane',
  requestId: 'session-tree',
  viewport: { columns: 100, rows: 30 },
  props: {
    title: 'Session tree',
    isFocused: true,
    bodyColumns: 60,
    placement: 'inline',
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

// Stubs every test needs: a Map-backed store, a session id we control, no live agents
function stubSession(on, saved: Map<string, unknown>, session: { id: string; toasts?: string[] }, transcriptPath = '') {
  on('store.get', ($, e) => ({ value: saved.get(e.key) }))
  on('store.set', ($, e) => {
    saved.set(e.key, e.value)
    return { value: undefined }
  })
  on('store.delete', ($, e) => {
    saved.delete(e.key)
    return { value: undefined }
  })
  on('store.keys', () => ({ value: [...saved.keys()] }))
  on('session.id', () => ({ value: session.id }))
  on('session.cwd', () => ({ value: '/work' }))
  // No transcript folder unless a test gives one, so the backfill finds nothing
  on('session.info', () => ({ value: { transcriptPath } }))
  on('session.surfaces', () => ({ value: [] }))
  on('agent.list', () => ({ value: [] }))
  on('command.register', () => ({ value: undefined }))
  on('ui.toast', ($, e) => {
    session.toasts?.push(e.text)
    return { value: undefined }
  })
  on('ui.log', () => ({ value: undefined }))
  on('session.start', () => ({ cwd: '/work' }))
}

// Only core can answer session.load with a new id (a test's hook may only skip),
// so these call the mod's swap step directly, with a small stand-in for the $ a
// plugin gets (the test's own $ is the engine's, which has no store of its own).
function fakePlugin$(saved: Map<string, unknown>) {
  return {
    store: {
      get: async (key: string) => saved.get(key),
      set: async (key: string, value: unknown) => {
        saved.set(key, value)
      },
    },
    session: { cwd: async () => '/work' },
    ui: { invalidate: () => {} },
  }
}

test('/branch records the new session as a child of the old one', async () => {
  const saved = new Map<string, unknown>()

  await recordSwap(fakePlugin$(saved), { parent: 'parent-id', child: 'child-id', command: 'branch', args: 'try-streaming', input: {} })

  expect(saved.get('edge:child-id')).toMatchObject({ child: 'child-id', parent: 'parent-id', kind: 'branch' })
  expect(saved.get('session:child-id')).toMatchObject({ branchName: 'try-streaming', cwd: '/work' })
})

test('/resume of a saved session adds no link', async () => {
  const saved = new Map<string, unknown>()

  await recordSwap(fakePlugin$(saved), { parent: 'parent-id', child: 'other-id', command: 'resume', args: '', input: { id: 'other-id' } })

  expect(saved.size).toBe(0)
})

test('/tree prints the tree as text where nothing draws', async ($, on) => {
  const saved = new Map<string, unknown>([
    ['session:p', { id: 'p', title: 'Main', cwd: '/work' }],
    ['session:c', { id: 'c', title: 'Side quest', cwd: '/work' }],
    ['edge:c', { child: 'c', parent: 'p', kind: 'branch', at: 1 }],
  ])
  stubSession(on, saved, { id: 'c' })

  const answer = await $.command.run({ command: 'tree', args: '' })
  expect(answer.text).toBe('● Main\n└─ ⑂ Side quest  ← you are here')
})

test('the pane draws the current session in bold', async ($, on) => {
  const saved = new Map<string, unknown>([['session:p', { id: 'p', title: 'Main', cwd: '/work' }]])
  stubSession(on, saved, { id: 'p' })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const row = await ui.find({ type: 'Text', text: /Main/ })
  expect(row?.props.bold).toBe(true)
})

test('pressing another session in the pane switches to it', async ($, on) => {
  const saved = new Map<string, unknown>([
    ['session:p', { id: 'p', title: 'Main', cwd: '/work' }],
    ['session:c', { id: 'c', title: 'Side quest', cwd: '/work' }],
    ['edge:c', { child: 'c', parent: 'p', kind: 'branch', at: 1 }],
  ])
  const toasts: string[] = []
  stubSession(on, saved, { id: 'c', toasts })
  const loaded: string[] = []
  // Stand in for core: note the id asked for, then refuse, since a test may only skip
  on('session.load', ($, e) => {
    loaded.push(e.id)
    return { skip: 'test stand-in' }
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'session:p' })
  // The press starts the switch without waiting on it, so let it finish
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(toasts).toEqual(['Session tree: test stand-in'])
  expect(loaded).toEqual(['p'])
})

test('/tree rescan links sessions from derived-from records in transcripts', async ($, on) => {
  const saved = new Map<string, unknown>()
  const dir = '/home/me/.claude/projects/-work'
  stubSession(on, saved, { id: 'child' }, dir + '/child.jsonl')
  on('fs.list', () => ({
    value: [
      { name: 'child.jsonl', kind: 'file', size: 100, mtimeMs: 5 },
      { name: 'parent.jsonl', kind: 'file', size: 50, mtimeMs: 4 },
      { name: 'notes.txt', kind: 'file', size: 1, mtimeMs: 1 },
    ],
  }))
  on('fs.read', ($, e) => ({
    value: e.path.endsWith('/child.jsonl')
      ? '{"type":"user"}\n{"type":"derived-from","v":1,"sessionId":"child","sessions":[{"type":"claude_code_session","id":"parent","via":"branch"}]}\n{"type":"custom-title","customTitle":"Try streaming","sessionId":"child"}\n'
      : '{"type":"user","message":{"role":"user","content":"Set up the API client"}}\n{"type":"ai-title","aiTitle":"API client setup","sessionId":"parent"}\n',
  }))

  const answer = await $.command.run({ command: 'tree', args: 'rescan' })
  expect(answer.text).toBe('Session tree: read every transcript in this project, 1 parent link added, updated or removed.')
  expect(saved.get('edge:child')).toMatchObject({ parent: 'parent', kind: 'branch', source: 'transcript' })
  expect(saved.get('scan:parent')).toEqual({ mtimeMs: 4, size: 50, v: 9 })
  // Every transcript gives its session a name
  expect(saved.get('session:child')).toMatchObject({ customTitle: 'Try streaming' })
  expect(saved.get('session:parent')).toMatchObject({ aiTitle: 'API client setup', prompt: 'Set up the API client' })

  const tree = await $.command.run({ command: 'tree', args: 'text' })
  expect(tree.text).toBe('● API client setup\n└─ ⑂ Try streaming  ← you are here')
})

test('/rename names the session in the tree at once', async ($, on) => {
  const saved = new Map<string, unknown>([['session:s', { id: 's', cwd: '/work', prompt: 'fix the flaky test' }]])
  stubSession(on, saved, { id: 's' })
  on('command.run', () => ({ text: '' }))

  await $.command.run({ command: 'rename', args: 'Flaky test hunt' })

  expect(saved.get('session:s')).toMatchObject({ renamedTo: 'Flaky test hunt' })
})

test('/tree text ids shows short ids in place of names', async ($, on) => {
  const saved = new Map<string, unknown>([
    ['session:aaaaaaaa1111', { id: 'aaaaaaaa1111', customTitle: 'branch-1', cwd: '/work' }],
    ['session:bbbbbbbb2222', { id: 'bbbbbbbb2222', customTitle: 'branch-1', cwd: '/work' }],
    ['edge:bbbbbbbb2222', { child: 'bbbbbbbb2222', parent: 'aaaaaaaa1111', kind: 'branch', at: 1 }],
  ])
  stubSession(on, saved, { id: 'bbbbbbbb2222' })

  const answer = await $.command.run({ command: 'tree', args: 'text ids' })
  expect(answer.text).toBe('● aaaaaaaa\n└─ ⑂ bbbbbbbb  ← you are here')
})

test('the pane buttons hide lone sessions and swap names for ids', async ($, on) => {
  const saved = new Map<string, unknown>([
    ['session:p', { id: 'p', customTitle: 'Main', cwd: '/work' }],
    ['session:c', { id: 'c', customTitle: 'Side quest', cwd: '/work' }],
    ['edge:c', { child: 'c', parent: 'p', kind: 'branch', at: 1 }],
    ['session:lonely99', { id: 'lonely99', customTitle: 'Lone', cwd: '/work' }],
  ])
  stubSession(on, saved, { id: 'c' })

  expect((await $.command.run({ command: 'tree', args: 'all text' })).text).toContain('Lone')
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'toggle:orphans' })
  expect((await $.command.run({ command: 'tree', args: 'all text' })).text).not.toContain('Lone')
  await ui.press({ key: 'toggle:ids' })
  expect((await $.command.run({ command: 'tree', args: 'text' })).text).toBe('● p\n└─ ⑂ c  ← you are here')
  // Put both back, since the toggles last as long as the mod is loaded
  await ui.press({ key: 'toggle:orphans' })
  await ui.press({ key: 'toggle:ids' })
  expect((await $.command.run({ command: 'tree', args: 'text' })).text).toBe('● Main\n└─ ⑂ Side quest  ← you are here')
})

test('a transcript over the 4 MiB read limit is read in chunks', async ($, on) => {
  const saved = new Map<string, unknown>()
  const dir = '/home/me/.claude/projects/-work'
  stubSession(on, saved, { id: 'big' }, dir + '/big.jsonl')
  const MiB = 1024 * 1024
  const head = '{"type":"user","message":{"role":"user","content":"Huge session"}}\n'
  const pad = '{"type":"assistant"}\n'.padStart(MiB, ' ')
  const tail = '{"type":"derived-from","v":1,"sessionId":"big","sessions":[{"type":"claude_code_session","id":"small","via":"branch"}]}\n'
  const file = head + pad.repeat(5) + tail
  const reads: string[] = []
  on('fs.list', () => ({
    value: [
      { name: 'big.jsonl', kind: 'file', size: file.length, mtimeMs: 2 },
      { name: 'small.jsonl', kind: 'file', size: 60, mtimeMs: 1 },
    ],
  }))
  on('fs.read', ($, e) => {
    if (e.path.endsWith('/small.jsonl')) return { value: '{"type":"ai-title","aiTitle":"Small one","sessionId":"small"}\n' }
    // The mod must ask for ranges; a whole read of this file would be refused
    reads.push(e.offset === undefined ? 'whole' : 'range')
    return { value: file.slice(e.offset ?? 0, (e.offset ?? 0) + (e.length ?? file.length)) }
  })

  const answer = await $.command.run({ command: 'tree', args: 'rescan' })
  expect(answer.text).toContain('1 parent link')
  expect(saved.get('edge:big')).toMatchObject({ parent: 'small', kind: 'branch' })
  expect(saved.get('session:big')).toMatchObject({ prompt: 'Huge session' })
  expect(reads).toEqual(['range', 'range'])
})

test('/tree rescan drops sessions whose transcript was deleted, and their children become roots', async ($, on) => {
  const saved = new Map<string, unknown>([
    ['session:parent', { id: 'parent', cwd: '/work', aiTitle: 'Purged work' }],
    ['scan:parent', { mtimeMs: 4, size: 50, v: 7 }],
    ['edge:child', { child: 'child', parent: 'parent', kind: 'branch', at: 1, source: 'transcript' }],
  ])
  const dir = '/home/me/.claude/projects/-work'
  stubSession(on, saved, { id: 'child' }, dir + '/child.jsonl')
  // parent.jsonl is gone; child's transcript still names it
  on('fs.list', () => ({ value: [{ name: 'child.jsonl', kind: 'file', size: 100, mtimeMs: 5 }] }))
  on('fs.read', () => ({
    value: '{"type":"derived-from","v":1,"sessionId":"child","sessions":[{"type":"claude_code_session","id":"parent","via":"branch"}]}\n{"type":"custom-title","customTitle":"Try streaming","sessionId":"child"}\n',
  }))

  const answer = await $.command.run({ command: 'tree', args: 'rescan' })
  expect(answer.text).toBe('Session tree: read every transcript in this project, 0 parent links added, updated or removed, 1 session with no transcript left dropped.')
  expect(saved.has('session:parent')).toBe(false)
  expect(saved.has('scan:parent')).toBe(false)
  expect(saved.has('edge:child')).toBe(false)

  const tree = await $.command.run({ command: 'tree', args: 'all text' })
  expect(tree.text).toBe('● Try streaming  ← you are here')
})
