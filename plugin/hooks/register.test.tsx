import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const PANE = {
  plugin: 'factory',
  component: 'Pane',
  requestId: 'factory',
  props: {
    title: 'Factory',
    isFocused: false,
    bodyColumns: 40,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 20 },
    view: {},
  },
} as const
const SURFACES = ['terminal', 'desktop', 'vscode', 'mobile'] as const
const SESSION = { cwd: '/project', surface: 'terminal', isInteractive: true } as const
const URL = 'http://127.0.0.1:4000'
const TOKEN = 'test-token-0f3a'
const TASKS = [
  {
    task: { id: 'DEMO-1', status: 'inProgress', desc: 'Add a flag\n\nMore text.' },
    live: { status: 'running', retries: 0 },
    session: { turns: 3, tokensIn: 12_000, tokensOut: 345, lastEvent: 'Edit main.ts' },
  },
  {
    task: { id: 'DEMO-2', status: 'inProgress', desc: 'Fix the build' },
    live: { status: 'awaitingRetry', retries: 1, nextAttempt: 'soon', error: 'the harness ended' },
  },
  { task: { id: 'DEMO-3', status: 'ready', desc: 'Write the notes' }, blockedReason: 'dependsOn' },
  { task: { id: 'DEMO-4', status: 'needsInput', desc: 'Choose a name' } },
  { task: { id: 'DEMO-5', status: 'done', desc: 'Old work' } },
]

test('the pane shows the groups, on every surface', async ($, on) => {
  const clock = mock.clock(on)
  _makeFactory(on, { loop: 'running', tasks: TASKS })

  await $.session.start(SESSION)
  await clock.settle()

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const texts = (await ui.findAll({ type: 'Text' })).map(({ text }) => text)

    expect(texts).toContain('loop running')
    expect(texts).toContain('Running sessions 1')
    expect(texts).toContain('DEMO-1 Add a flag')
    expect(texts).toContain('  3 turns · 12.3K tokens · Edit main.ts')
    expect(texts).toContain('Retry queue 1')
    expect(texts).toContain('DEMO-2 Fix the build')
    expect(texts).toContain('  attempt 2 · due soon · the harness ended')
    expect(texts).toContain('Blocked tasks 1')
    expect(texts).toContain('DEMO-3 Write the notes dependsOn')
    expect(texts).toContain(
      'backlog 0 · ready 1 · inProgress 2 · needsInput 1 · done 1 · cancelled 0',
    )
    await ui.unmount()
  }
})

test('the status line names the counts', async ($, on) => {
  const clock = mock.clock(on)
  const factory = _makeFactory(on, { loop: 'running', tasks: TASKS })

  await $.session.start(SESSION)
  await clock.settle()

  expect(factory.statuses).toEqual(['factory: 1 running, 1 needsInput'])
})

test('the pane shows the second answer after the clock advances', async ($, on) => {
  const clock = mock.clock(on)
  const factory = _makeFactory(on, { loop: 'running', tasks: [] })
  await $.session.start(SESSION)
  await clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: 'Running sessions 0' })).toBeDefined()

  factory.world.tasks = TASKS
  await clock.advance(2000)

  expect(await ui.find({ type: 'Text', text: 'Running sessions 1' })).toBeDefined()
  expect(factory.statuses.at(-1)).toBe('factory: 1 running, 1 needsInput')
  await ui.unmount()
})

for (const [command, before, after] of [
  ['pause', 'running', 'paused'],
  ['resume', 'paused', 'running'],
] as const) {
  test(`a press on the ${command} button sends the command with the token, and the token stays out of each output`, async ($, on) => {
    const clock = mock.clock(on)
    const factory = _makeFactory(on, { loop: before, tasks: TASKS })
    const stored: unknown[] = []
    on('state.set', (_, e, next) => {
      stored.push(e.value)

      return next(e)
    })
    await $.session.start(SESSION)
    await clock.settle()

    for (const surface of SURFACES) {
      factory.world.loop = before
      await clock.advance(2000)
      const ui = await $.ui.mount({ ...PANE, surface })

      await ui.press({ key: command })

      expect(factory.requests.at(-3)).toEqual({
        method: 'POST',
        url: `${URL}/api/v1/project/${command}`,
        authorization: `Bearer ${TOKEN}`,
      })
      expect(await ui.find({ type: 'Text', text: `loop ${after}` })).toBeDefined()
      expect(await ui.find({ key: command })).toBeUndefined()
      expect(JSON.stringify(await ui.drawn())).not.toContain(TOKEN)
      await ui.unmount()
    }
    expect(JSON.stringify(stored)).toContain(`"loop":"${after}"`)
    expect(JSON.stringify(stored)).not.toContain(TOKEN)
    expect(JSON.stringify(factory.statuses)).not.toContain(TOKEN)
    expect(JSON.stringify(factory.toasts)).not.toContain(TOKEN)
  })
}

type World = { loop: string; tasks: readonly object[] }

/** Stands for the engine and for a factory process that answers at `URL` with `TOKEN`. */
function _makeFactory(on: On, world: World) {
  const requests: { method: string; url: string; authorization: string | undefined }[] = []
  const statuses: (string | undefined)[] = []
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push(e.text)

    return { value: undefined }
  })
  on('command.register', () => ({ value: { command: 'factory' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.status', (_, e) => {
    statuses.push(e.text)

    return { value: undefined }
  })
  on('process.run', (_, e) => ({
    value: {
      exitCode: e.argv.join(' ') === 'factory state-dir' ? 0 : 2,
      stdout: '/state/demo\n',
      stderr: '',
      isStdoutTruncated: false,
      isStderrTruncated: false,
    },
  }))
  on('fs.read', (_, e) =>
    e.path === '/state/demo/endpoint.json'
      ? { value: JSON.stringify({ url: URL, token: TOKEN, pid: 1 }) }
      : { deny: 'ENOENT' },
  )
  on('http.fetch', (_, e) => {
    const method = e.init?.method ?? 'GET'
    requests.push({ method, url: e.url, authorization: e.init?.headers?.Authorization })
    if (method === 'POST' && e.url === `${URL}/api/v1/project/pause`) world.loop = 'paused'
    if (method === 'POST' && e.url === `${URL}/api/v1/project/resume`) world.loop = 'running'
    const isCommand = method === 'POST' && e.url.startsWith(`${URL}/api/v1/project/`)
    const body = isCommand
      ? {}
      : e.url === `${URL}/api/v1/project` ? { state: world.loop } : e.url === `${URL}/api/v1/tasks` ? world.tasks : null

    return {
      value: {
        status: body === null ? 404 : 200,
        ok: body !== null,
        headers: {},
        text: JSON.stringify(body),
      },
    }
  })

  return { world, requests, statuses, toasts }
}
