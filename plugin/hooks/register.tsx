import { atom, read } from 'claude-code'
import type { Register } from 'claude-code'

import type { FactoryView } from '../types'

const PANE = 'factory'
const TITLE = 'Factory'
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
    const { Box, Text } = $.ui.resolve(e)
    const now = await read($, view)

    return (
      <Box flexDirection="column">
        {now.kind === 'connecting' && (
          <Text dimColor>The pane connects to the factory process.</Text>
        )}
      </Box>
    )
  })
}
