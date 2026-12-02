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

test('an older poll that ends late does not replace the answer of a newer poll', async ($, on) => {
  const clock = mock.clock(on)
  let endOlderPoll = () => {}
  const factory = _makeFactory(on, {
    loop: 'running',
    tasks: [],
    answersWait: new Promise<void>(resolve => {
      endOlderPoll = resolve
    }),
  })
  await $.session.start(SESSION)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  delete factory.world.answersWait
  factory.world.loop = 'paused'
  factory.world.tasks = TASKS
  await clock.advance(2000)
  expect(await ui.find({ type: 'Text', text: 'loop paused' })).toBeDefined()

  endOlderPoll()
  await clock.settle()

  expect(await ui.find({ type: 'Text', text: 'loop paused' })).toBeDefined()
  expect(factory.statuses).toEqual(['factory: 1 running, 1 needsInput'])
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

test('a press that fails shows fixed words in a toast, and the token stays out of each output', async ($, on) => {
  const clock = mock.clock(on)
  const factory = _makeFactory(on, { loop: 'running', tasks: TASKS })
  const stored: unknown[] = []
  on('state.set', (_, e, next) => {
    stored.push(e.value)

    return next(e)
  })
  await $.session.start(SESSION)
  await clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  factory.world.endpointText = `{"url":"${URL}","token":${TOKEN}}`
  await ui.press({ key: 'pause' })

  expect(factory.toasts).toEqual([
    'factory pause: The file /state/demo/endpoint.json is not JSON.',
  ])
  expect(factory.requests.map(({ method }) => method)).not.toContain('POST')
  expect(await ui.find({ type: 'Text', text: 'No factory process answers.' })).toBeDefined()
  expect(JSON.stringify(await ui.drawn())).not.toContain(TOKEN)
  expect(JSON.stringify(stored)).toContain('"kind":"noProcess"')
  expect(JSON.stringify(stored)).not.toContain(TOKEN)
  expect(JSON.stringify(factory.statuses)).not.toContain(TOKEN)
  await ui.unmount()
})

for (const [fault, cause] of [
  ['noEndpointFile', 'The file /state/demo/endpoint.json does not exist.'],
  ['status401', 'The factory process answered `GET /api/v1/project` with the status 401.'],
  ['refusedConnection', 'The factory process of `endpoint.json` does not answer.'],
  ['stateDirFails', 'factory state-dir: /project/factory.yaml: the file does not exist.'],
  ['stateDirFailsWithNoStderr', 'The command `factory state-dir` ended with the status 1 and wrote no error.'],
  ['factoryNotOnPath', 'The command `factory state-dir` did not start. Put the executable `factory` on PATH.'],
] as const) {
  test(`with the fault ${fault}, the pane names factory run, and shows the data after the fault ends`, async ($, on) => {
    const clock = mock.clock(on)
    const factory = _makeFactory(on, { loop: 'running', tasks: TASKS, fault })
    await $.session.start(SESSION)
    await clock.settle()
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

    expect((await ui.findAll({ type: 'Text' })).map(({ text }) => text)).toEqual([
      'No factory process answers.',
      cause,
      'Run `factory run` in the project directory.',
    ])
    expect(factory.statuses).toEqual(['factory: no process'])

    delete factory.world.fault
    await clock.advance(2000)

    expect(await ui.find({ type: 'Text', text: 'loop running' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /factory run/ })).toBeUndefined()
    expect(factory.statuses.at(-1)).toBe('factory: 1 running, 1 needsInput')
    await ui.unmount()
  })
}

for (const [content, staleEndpointIn, cause] of [
  ['no endpoint.json', undefined, 'The file /state/old/endpoint.json does not exist.'],
  [
    'the endpoint.json of a factory process that ended',
    '/state/old',
    'The factory process of `endpoint.json` does not answer.',
  ],
] as const) {
  test(`with ${content} in the state directory, the pane reads the state directory again, and shows the data of the new one`, async ($, on) => {
    const clock = mock.clock(on)
    const factory = _makeFactory(on, {
      loop: 'running',
      tasks: TASKS,
      stateDir: '/state/old',
      staleEndpointIn,
    })
    await $.session.start(SESSION)
    await clock.settle()
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    expect(await ui.find({ type: 'Text', text: cause })).toBeDefined()

    factory.world.stateDir = '/state/demo'
    await clock.advance(2000)

    expect(await ui.find({ type: 'Text', text: 'loop running' })).toBeDefined()
    await ui.unmount()
  })
}

for (const [content, endpointText, cause] of [
  [
    'a text that is not JSON',
    `{"url":"${URL}","token":${TOKEN}}`,
    'The file /state/demo/endpoint.json is not JSON.',
  ],
  [
    'a token and no URL',
    JSON.stringify({ token: TOKEN }),
    'The file /state/demo/endpoint.json does not hold `url` and `token`.',
  ],
] as const) {
  test(`with ${content} in endpoint.json, the pane shows fixed words, and the token stays out of each output`, async ($, on) => {
    const clock = mock.clock(on)
    const factory = _makeFactory(on, { loop: 'running', tasks: TASKS, endpointText })
    const stored: unknown[] = []
    on('state.set', (_, e, next) => {
      stored.push(e.value)

      return next(e)
    })
    await $.session.start(SESSION)
    await clock.settle()
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

    expect((await ui.findAll({ type: 'Text' })).map(({ text }) => text)).toEqual([
      'No factory process answers.',
      cause,
      'Run `factory run` in the project directory.',
    ])
    expect(JSON.stringify(await ui.drawn())).not.toContain(TOKEN)
    expect(JSON.stringify(stored)).toContain('"kind":"noProcess"')
    expect(JSON.stringify(stored)).not.toContain(TOKEN)
    expect(JSON.stringify(factory.statuses)).not.toContain(TOKEN)
    await ui.unmount()
  })
}

for (const [content, world, cause] of [
  [
    'a body that is not JSON',
    { loop: 'running', tasks: TASKS, bodyText: `<html>${TOKEN}` },
    'The factory process answered `GET /api/v1/project` with a body that is not JSON.',
  ],
  [
    'a task that the plugin does not know',
    { loop: 'running', tasks: [{ id: TOKEN }] },
    'The plugin failed with an error that it does not name.',
  ],
] as const) {
  test(`with ${content} in an answer of the factory process, the pane shows fixed words`, async ($, on) => {
    const clock = mock.clock(on)
    _makeFactory(on, world)
    await $.session.start(SESSION)
    await clock.settle()
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

    expect((await ui.findAll({ type: 'Text' })).map(({ text }) => text)).toEqual([
      'No factory process answers.',
      cause,
      'Run `factory run` in the project directory.',
    ])
    await ui.unmount()
  })
}

test('/factory says why, when no surface draws the pane', async ($, on) => {
  const clock = mock.clock(on)
  _makeFactory(on, { loop: 'running', tasks: TASKS, paneWaits: 'the terminal has 100 columns' })
  await $.session.start(SESSION)
  await clock.settle()

  const answer = await $.command.run({
    command: 'factory',
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 100 },
  })

  expect(answer).toEqual({ text: 'The pane "Factory" is not drawn: the terminal has 100 columns' })
})

test('/factory confirms, when a surface draws the pane', async ($, on) => {
  const clock = mock.clock(on)
  _makeFactory(on, { loop: 'running', tasks: TASKS })
  await $.session.start(SESSION)
  await clock.settle()

  const answer = await $.command.run({
    command: 'factory',
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 200 },
  })

  expect(answer).toEqual({ text: 'The pane "Factory" is open.' })
})

test('the pane declines a value that an earlier version stored', async ($, on) => {
  on('state.get', () => ({ value: { value: { kind: 'live', loop: 'OLD' }, version: 1 } }))

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

  expect((await ui.findAll({ type: 'Text' })).map(({ text }) => text)).toEqual([
    'The pane connects to the factory process.',
  ])
  await ui.unmount()
})

type World = {
  loop: string
  tasks: readonly object[]
  fault?:
    | 'noEndpointFile'
    | 'status401'
    | 'refusedConnection'
    | 'stateDirFails'
    | 'stateDirFailsWithNoStderr'
    | 'factoryNotOnPath'
  paneWaits?: string
  endpointText?: string
  bodyText?: string
  answersWait?: Promise<void>
  stateDir?: string
  staleEndpointIn?: string
}

/** Stands for the engine and for a factory process that answers at `URL` with `TOKEN`. */
function _makeFactory(on: On, world: World) {
  const requests: { method: string; url: string; authorization: string | undefined }[] = []
  const statuses: (string | undefined)[] = []
  const toasts: string[] = []
  on('command.register', () => ({ value: { command: 'factory' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.open', () => ({
    value: world.paneWaits === undefined ? { isPlaced: true } : { isPlaced: false, reason: world.paneWaits },
  }))
  on('ui.status', (_, e) => {
    statuses.push(e.text)

    return { value: undefined }
  })
  on('ui.toast', (_, e) => {
    toasts.push(e.text)

    return { value: undefined }
  })
  on('process.run', (_, e) => {
    if (world.fault === 'factoryNotOnPath') throw new Error('spawn factory ENOENT')
    const isSilent = world.fault === 'stateDirFailsWithNoStderr'
    const fails =
      isSilent || world.fault === 'stateDirFails' || e.argv.join(' ') !== 'factory state-dir'

    return {
      value: {
        exitCode: fails ? 1 : 0,
        stdout: fails ? '' : `${world.stateDir ?? '/state/demo'}\n`,
        stderr:
          fails && !isSilent
            ? 'factory state-dir: /project/factory.yaml: the file does not exist.\n'
            : '',
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    }
  })
  on('fs.read', (_, e) => {
    if (e.path === '/state/demo/endpoint.json' && world.fault !== 'noEndpointFile') {
      return { value: world.endpointText ?? JSON.stringify({ url: URL, token: TOKEN, pid: 1 }) }
    }
    if (e.path === `${world.staleEndpointIn}/endpoint.json`) {
      return { value: JSON.stringify({ url: 'http://127.0.0.1:4999', token: 'stale', pid: 2 }) }
    }

    return { deny: 'ENOENT' }
  })
  on('http.fetch', async (_, e) => {
    const method = e.init?.method ?? 'GET'
    requests.push({ method, url: e.url, authorization: e.init?.headers?.Authorization })
    if (world.fault === 'refusedConnection' || !e.url.startsWith(URL)) throw new Error('ECONNREFUSED')
    if (world.fault === 'status401') return { value: { status: 401, ok: false, headers: {}, text: '' } }
    const answers: Record<string, () => unknown> = {
      [`GET ${URL}/api/v1/project`]: () => ({ state: world.loop }),
      [`GET ${URL}/api/v1/tasks`]: () => world.tasks,
      [`POST ${URL}/api/v1/project/pause`]: () => ({ state: (world.loop = 'paused') }),
      [`POST ${URL}/api/v1/project/resume`]: () => ({ state: (world.loop = 'running') }),
    }
    const answer = answers[`${method} ${e.url}`]
    const text = world.bodyText ?? JSON.stringify(answer?.() ?? null)
    await world.answersWait

    return {
      value: {
        status: answer === undefined ? 404 : 200,
        ok: answer !== undefined,
        headers: {},
        text,
      },
    }
  })

  return { world, requests, statuses, toasts }
}
