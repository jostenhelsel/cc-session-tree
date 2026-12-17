// Hook tests: fire the events Claude Code would, with $.store and the session stubbed.
import { expect, test } from 'claude-code/testing'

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
function stubSession(on, saved: Map<string, unknown>, session: { id: string }) {
  on('store.get', ($, e) => ({ value: saved.get(e.key) }))
  on('store.set', ($, e) => {
    saved.set(e.key, e.value)
    return { value: undefined }
  })
  on('store.keys', () => ({ value: [...saved.keys()] }))
  on('session.id', () => ({ value: session.id }))
  on('session.cwd', () => ({ value: '/work' }))
  on('session.surfaces', () => ({ value: [] }))
  on('agent.list', () => ({ value: [] }))
  on('command.register', () => ({ value: undefined }))
  on('session.start', () => ({ cwd: '/work' }))
}

test('/branch records the new session as a child of the old one', async ($, on) => {
  const saved = new Map<string, unknown>()
  const session = { id: 'parent-id' }
  stubSession(on, saved, session)
  // Claude Code's own /branch prints nothing we need
  on('command.run', () => ({ text: '' }))
  // The swap: Claude Code binds the new session and answers its id
  on('session.load', () => {
    session.id = 'child-id'
    return { id: 'child-id' }
  })

  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await $.command.run({ command: 'branch', args: 'try-streaming' })
  await $.session.load({})

  expect(saved.get('edge:child-id')).toMatchObject({ child: 'child-id', parent: 'parent-id', kind: 'branch' })
  expect(saved.get('session:child-id')).toMatchObject({ title: 'try-streaming' })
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
  const session = { id: 'c' }
  stubSession(on, saved, session)
  const loaded: string[] = []
  // Claude Code's own swap: bind the session asked for
  on('session.load', ($, e) => {
    loaded.push(e.id)
    session.id = e.id
    return { id: e.id }
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'session:p' })
  expect(loaded).toEqual(['p'])
})
