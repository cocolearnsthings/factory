export type FactoryView =
  | { kind: 'connecting' }
  | { kind: 'noProcess'; cause: string }
  | {
      kind: 'live'
      loop: string
      running: RunningSession[]
      retries: Retry[]
      blocked: BlockedTask[]
      counts: Record<string, number>
    }

export type RunningSession = {
  id: string
  title: string
  turns: number
  tokens: number
  lastEvent: string | null
}

export type Retry = {
  id: string
  title: string
  attempt: number
  due: string | null
  error: string | null
}

export type BlockedTask = { id: string; title: string; reason: string }

declare module 'claude-code' {
  interface PluginState {
    factory: { view: Shaped<FactoryView> }
  }
}
