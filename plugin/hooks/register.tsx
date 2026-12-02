import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { FactoryView } from '../types'

const PANE = 'factory'
const TITLE = 'Factory'
const POLL_MS = 2000
const STATUSES = [
  'backlog',
  'ready',
  'inProgress',
  'needsInput',
  'done',
  'cancelled',
] as const
// Change the tag when a field of FactoryView changes. A value of an earlier
// version stays in the session through a reload, and the tag declines it.
const view = atom(
  { plugin: 'factory', key: 'view' } as const,
  { kind: 'connecting' } as FactoryView,
  { shape: 'view-1' },
)

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'factory',
      description: 'Show the state of the factory in a pane',
    })
    void $.ui.open({ id: PANE, title: TITLE })
    void poll($)
    $.clock.every(POLL_MS, () => void poll($))

    return next(e)
  })

  on('command.run', { command: 'factory' }, async $ => {
    const opened = await $.ui.open({ id: PANE, title: TITLE })

    return {
      text: opened.isPlaced
        ? 'The pane "Factory" is open.'
        : `The pane "Factory" is not drawn: ${opened.reason}`,
    }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const now = await read($, view)

    if (now.kind === 'connecting') {
      return <Text dimColor>The pane connects to the factory process.</Text>
    }
    if (now.kind === 'noProcess') {
      return (
        <Box flexDirection="column">
          <Text>No factory process answers.</Text>
          <Text dimColor>{now.cause}</Text>
          <Text>Run `factory run` in the project directory.</Text>
        </Box>
      )
    }

    return (
      <Box flexDirection="column">
        <Text>loop {now.loop}</Text>
        {now.loop === 'running' && (
          <Button key="pause" label="Pause" onPress={() => command($, 'pause')} />
        )}
        {now.loop === 'paused' && (
          <Button key="resume" label="Resume" onPress={() => command($, 'resume')} />
        )}
        <Text bold>Running sessions {now.running.length}</Text>
        {now.running.map(session => (
          <Box flexDirection="column">
            <Text>
              {session.id} {session.title}
            </Text>
            <Text dimColor>
              {'  '}
              {session.turns} turns · {compact(session.tokens)} tokens ·{' '}
              {session.lastEvent ?? '-'}
            </Text>
          </Box>
        ))}
        <Text bold>Retry queue {now.retries.length}</Text>
        {now.retries.map(retry => (
          <Box flexDirection="column">
            <Text>
              {retry.id} {retry.title}
            </Text>
            <Text dimColor>
              {'  '}attempt {retry.attempt} · due{' '}
              {retry.due === null ? '-' : localTimeOfDay(retry.due)} ·{' '}
              {retry.error ?? '-'}
            </Text>
          </Box>
        ))}
        <Text bold>Blocked tasks {now.blocked.length}</Text>
        {now.blocked.map(task => (
          <Text>
            {task.id} {task.title} <Text dimColor>{task.reason}</Text>
          </Text>
        ))}
        <Text bold>Tasks</Text>
        <Text>
          {STATUSES.map(status => `${status} ${now.counts[status] ?? 0}`).join(
            ' · ',
          )}
        </Text>
      </Box>
    )
  })
}

let stateDir: string | undefined

let pollsStarted = 0
let newestPollShown = 0

async function poll($: EngineInterface): Promise<void> {
  pollsStarted += 1
  const number = pollsStarted
  const next = await currentView($)
  if (number < newestPollShown) return
  newestPollShown = number
  await update($, view, () => next)
  $.ui.status(
    next.kind === 'live'
      ? `factory: ${next.running.length} running, ${next.counts.needsInput ?? 0} needsInput`
      : 'factory: no process',
  )
}

async function command(
  $: EngineInterface,
  name: 'pause' | 'resume',
): Promise<void> {
  try {
    await request($, await endpoint($), 'POST', `/api/v1/project/${name}`)
  } catch (error) {
    $.ui.toast(`factory ${name}: ${causeOf(error)}`)
  }
  await poll($)
}

async function currentView($: EngineInterface): Promise<FactoryView> {
  try {
    const server = await endpoint($)
    const project = (await request($, server, 'GET', '/api/v1/project')) as {
      state?: unknown
    } | null
    const tasks = (await request($, server, 'GET', '/api/v1/tasks')) as
      | TaskInfo[]
      | null
    if (typeof project?.state !== 'string' || !Array.isArray(tasks)) {
      throw new Fault(
        'The factory process answered with a body that the plugin does not know. ' +
          'Make sure that the plugin and the factory process have the same version.',
      )
    }
    const titleOf = (info: TaskInfo) => info.task.desc.trim().split('\n')[0] ?? ''

    return {
      kind: 'live',
      loop: project.state,
      running: tasks
        .filter(info => info.live?.status === 'running')
        .map(info => ({
          id: info.task.id,
          title: titleOf(info),
          turns: info.session?.turns ?? 0,
          tokens: (info.session?.tokensIn ?? 0) + (info.session?.tokensOut ?? 0),
          lastEvent: info.session?.lastEvent ?? null,
        })),
      retries: tasks.flatMap(info =>
        info.live?.status === 'awaitingRetry'
          ? [
              {
                id: info.task.id,
                title: titleOf(info),
                attempt: info.live.retries + 1,
                due: info.live.nextAttempt ?? null,
                error: info.live.error ?? null,
              },
            ]
          : [],
      ),
      blocked: tasks.flatMap(info =>
        info.blockedReason === undefined
          ? []
          : [{ id: info.task.id, title: titleOf(info), reason: info.blockedReason }],
      ),
      counts: Object.fromEntries(
        STATUSES.map(status => [
          status,
          tasks.filter(info => info.task.status === status).length,
        ]),
      ),
    }
  } catch (error) {
    stateDir = undefined

    return { kind: 'noProcess', cause: causeOf(error) }
  }
}

/**
 * An error that the pane shows. Its message is fixed words of this module, or
 * the stderr of `factory state-dir`. It holds no text of another error,
 * because that text can hold the token.
 */
class Fault extends Error {}

function causeOf(error: unknown): string {
  return error instanceof Fault
    ? error.message
    : 'The plugin failed with an error that it does not name.'
}

/** The part of `TaskInfo` of `factory/src/orchestrator/types.ts` that the pane shows. */
type TaskInfo = {
  task: { id: string; status: string; desc: string }
  live?: { status: string; retries: number; nextAttempt?: string; error?: string }
  blockedReason?: string
  session?: {
    turns: number
    tokensIn: number
    tokensOut: number
    lastEvent: string | null
  }
}

type Endpoint = { url: string; token: string }

async function endpoint($: EngineInterface): Promise<Endpoint> {
  if (stateDir === undefined) {
    const ran = await $.process.run(['factory', 'state-dir']).catch(() => {
      throw new Fault(
        'The command `factory state-dir` did not start. Put the executable `factory` on PATH.',
      )
    })
    if (ran.exitCode !== 0) {
      throw new Fault(
        ran.stderr.trim() ||
          `The command \`factory state-dir\` ended with the status ${ran.exitCode} and wrote no error.`,
      )
    }
    stateDir = ran.stdout.trim()
  }
  const file = `${stateDir}/endpoint.json`
  const text = await $.fs.read(file).catch(() => {
    throw new Fault(`The file ${file} does not exist.`)
  })
  const value = parsed(text, `The file ${file} is not JSON.`) as {
    url?: unknown
    token?: unknown
  } | null
  if (typeof value?.url !== 'string' || typeof value.token !== 'string') {
    throw new Fault(`The file ${file} does not hold \`url\` and \`token\`.`)
  }

  return { url: value.url, token: value.token }
}

async function request(
  $: EngineInterface,
  { url, token }: Endpoint,
  method: 'GET' | 'POST',
  path: string,
): Promise<unknown> {
  const answer = await $.http
    .fetch(`${url}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}` },
    })
    .catch(() => {
      throw new Fault('The factory process of `endpoint.json` does not answer.')
    })
  if (!answer.ok) {
    throw new Fault(
      `The factory process answered \`${method} ${path}\` with the status ${answer.status}.`,
    )
  }

  return parsed(
    answer.text,
    `The factory process answered \`${method} ${path}\` with a body that is not JSON.`,
  )
}

function parsed(json: string, fault: string): unknown {
  try {
    return JSON.parse(json)
  } catch {
    throw new Fault(fault)
  }
}

function localTimeOfDay(isoTimestamp: string): string {
  const date = new Date(isoTimestamp)
  if (Number.isNaN(date.getTime())) return isoTimestamp

  return [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map(part => String(part).padStart(2, '0'))
    .join(':')
}

function compact(value: number): string {
  const units = ['', 'K', 'M', 'B', 'T']
  const roundsTo1000WithOneDecimal = 999.95
  let scaled = value
  let unit = 0
  while (scaled >= roundsTo1000WithOneDecimal && unit < units.length - 1) {
    scaled /= 1000
    unit += 1
  }

  return unit === 0 ? String(value) : `${scaled.toFixed(1)}${units[unit]}`
}
