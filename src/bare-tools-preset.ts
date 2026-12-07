import type { Context } from '@deepseek-ai/cordis'
import type { AssembleContext } from '@deepseek-ai/dsh-system-prompt'
import type { BareToolsPromptReader } from './bare-tools-persona.ts'

const BARE_TOOLS_PROMPT_READERS_SYMBOL = Symbol.for('dsh-persona-hub.bareToolsPromptReaders')
import { createTurnTextCache } from './turn-text.ts'

export const BARE_TOOLS_PRESET_ID = 'bare-tools'
export type BareMode = 'limited' | 'ptc' | 'ops-ptc'
const variants = {
  limited: { id: BARE_TOOLS_PRESET_ID, name: '裸模 · 工具清单（最多 128）', description: '从创造模式中勾选直接提供给模型的工具，最多 128 个。', order: 7 },
  ptc: { id: 'bare-ptc', name: '裸模 · PTC', description: '只提供 run_code，通过官方工具 SDK 调用，不需要 OPS。', order: 8 },
  'ops-ptc': { id: 'bare-ops-ptc', name: '裸模 · OPS-PTC', description: '只提供 run_code，并接入 OPS 文件与终端能力；需要已启用的 dsh-ops。', order: 9 },
} as const

export interface BareToolsPresetPluginRow {
  id?: string
  name: string
  disabled?: boolean
  group?: boolean
  isolate?: Record<string, boolean>
  config?: unknown
}

export interface BareToolsPresetDefinition {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly order: number
  readonly plugins: readonly BareToolsPresetPluginRow[]
}

interface AgentPresetsService {
  register(definition: BareToolsPresetDefinition): Promise<() => Promise<void>>
  resolve?(id: string): Promise<{broken?: string}>
}

function getReaderRegistry(): WeakMap<object, BareToolsPromptReader> {
  const g = globalThis as Record<PropertyKey, unknown>
  let map = g[BARE_TOOLS_PROMPT_READERS_SYMBOL] as WeakMap<object, BareToolsPromptReader> | undefined
  if (!map) {
    map = new WeakMap()
    g[BARE_TOOLS_PROMPT_READERS_SYMBOL] = map
  }
  return map
}

export function resolveBareToolsPersonaUrl(): string {
  return new URL('./bare-tools-persona.js', import.meta.url).href
}

/** Serializable child rows. Only the OPS variant requires an OPS installation. */
export function buildBareToolsPresetDefinition(
  platform: NodeJS.Platform = process.platform,
  mode: BareMode = 'limited',
  opsAvailable = false,
): BareToolsPresetDefinition {
  const isWin32 = platform === 'win32'
  const limited = mode === 'limited'
  const variant = variants[mode]
  return {
    ...variant,
    plugins: [
      {
        id: 'persona',
        name: resolveBareToolsPersonaUrl(),
        config: {
          mode,
          complete: false,
        },
      },
      // Match the standard and OPS presets: the Host owns dynamic context delivery.
      { id: 'agent-instructions', name: '@deepseek-ai/dsh-agent-instructions', config: { maxBytes: 65536 } },
      { id: 'time-context', name: '@deepseek-ai/dsh-time-context' },
      limited
        ? { id: 'tool-executor-limited', name: new URL('./bare-limited.js', import.meta.url).href }
        : { id: 'tool-executor-ptc', name: '@deepseek-ai/dsh-tool-executor-ptc' },
      ...(mode === 'ops-ptc' || (limited && opsAvailable) ? [{
        id: 'ops-integration', name: 'dsh-ops/integration',
        config: mode === 'ops-ptc'
          ? { preset: variant.id, profile: 'ptc', shell: true, required: true }
          : { preset: variant.id, profile: 'native', shell: true, discovery: false, promptPolicy: false },
      }] : []),
      { id: 'tool-cordis', name: '@deepseek-ai/dsh-tool-cordis' },
      { id: 'tool-skill', name: '@deepseek-ai/dsh-tool-skill' },
      { id: 'skill-filesystem', name: '@deepseek-ai/dsh-skill-filesystem' },
      { id: 'tool-goal', name: '@deepseek-ai/dsh-tool-goal' },
      { id: 'tool-plugin-manager', name: '@deepseek-ai/dsh-plugin-manager/tools' },
      ...(limited ? [
        { id: 'tool-plugin-market', name: '@deepseek-ai/dsh-plugin-market/tools' },
      ] : []),
      {
        id: 'tool-bash',
        name: '@deepseek-ai/dsh-tool-bash',
        disabled: isWin32,
      },
      {
        id: 'tool-pwsh',
        name: '@deepseek-ai/dsh-tool-pwsh',
        disabled: !isWin32,
      },
      {
        id: 'tool-fs',
        name: '@deepseek-ai/dsh-tool-fs',
        config: {
          applyPatch: false,
        },
      },
      {
        id: 'tool-fs-search',
        name: '@deepseek-ai/dsh-tool-fs-search',
        config: {
          sampleOverCapGlobResults: false,
        },
      },
      {
        id: 'tool-jobs',
        name: '@deepseek-ai/dsh-tool-jobs',
      },
      {
        id: 'tool-schedule',
        name: '@deepseek-ai/dsh-tool-schedule',
      },
      {
        id: 'tool-web',
        name: '@deepseek-ai/dsh-tool-web',
        config: {
          fetch: true,
          searchTimeoutMs: 60000,
        },
      },
      {
        id: 'tool-ask-user',
        name: '@deepseek-ai/dsh-tool-ask-user',
      },
      {
        id: 'tool-todo',
        name: '@deepseek-ai/dsh-tool-todo',
        config: {
          allowParallelInProgress: true,
        },
      },
      {
        id: 'present',
        name: '@deepseek-ai/dsh-tool-present',
      },
      {
        id: 'delegation', name: 'cordis:group', group: true, isolate: { workflowEngine: true },
        config: [
          { id: 'tool-subagent-control', name: '@deepseek-ai/dsh-tool-subagent-control', config: { interrupt: false } },
          { id: 'tool-subagent', name: '@deepseek-ai/dsh-tool-subagent', config: { provider: 'spawn', toolName: 'subagent', modelSelection: true, modelDiscovery: true } },
          { id: 'tool-subagent-fork', name: '@deepseek-ai/dsh-tool-subagent', config: { provider: 'fork', toolName: 'subagent_fork' } },
          ...(limited ? [
            { id: 'workflow-ptc', name: '@deepseek-ai/dsh-workflow-ptc', config: { provider: 'spawn' } },
            { id: 'tool-workflow', name: '@deepseek-ai/dsh-tool-workflow' },
          ] : []),
        ],
      },
      {
        id: 'compaction',
        name: 'cordis:group',
        group: true,
        isolate: {
          compaction: true,
          toolResultPruner: true,
        },
        config: [
          { id: 'compaction-basic', name: '@deepseek-ai/dsh-compaction-basic' },
          { id: 'command-compact', name: '@deepseek-ai/dsh-command-compact' },
          {
            id: 'tool-result-pruner',
            name: '@deepseek-ai/dsh-compaction-tool-result-pruner',
            config: {
              thresholdChars: 8192,
              headChars: 4096,
              tailChars: 1024,
            },
          },
        ],
      },
    ],
  }
}

export interface RegisterBareToolsPresetOptions {
  resolvePrompt(assembly: AssembleContext): string
}

export interface BareToolsPresetHandle {
  isRegistered(id?: string): boolean
}

export function registerBareToolsPreset(
  ctx: Context,
  options: RegisterBareToolsPresetOptions,
): BareToolsPresetHandle {
  const registered = new Set<string>()
  const turnText = createTurnTextCache()
  const reader: BareToolsPromptReader = (assembly: AssembleContext) => {
    const prompt = options.resolvePrompt(assembly)
    return turnText(assembly, JSON.stringify([prompt]), () => prompt)
  }

  // Register reader immediately so any bare-tools-persona mounted under this root can resolve it.
  ctx.effect(() => {
    const registry = getReaderRegistry()
    registry.set(ctx.root, reader)
    return () => {
      if (registry.get(ctx.root) === reader) registry.delete(ctx.root)
    }
  }, 'bare-tools-preset.reader()')

  // Optional dependency: hosts/tests without agentPresets continue working seamlessly.
  ctx.inject(['agentPresets'] as any, (presetCtx: Context) => {
    const presets = (presetCtx as any).get?.('agentPresets') as AgentPresetsService | undefined
    if (!presets || typeof presets.register !== 'function') return

    // Only the optional OPS transport follows the OPS lifecycle. Never write selectedDefault,
    // OPS settings, or the four official definitions. Registry diagnostics must run after apply.
    type Inventory = { listPlugins(): Promise<{moduleName: string; enabled: boolean; fiberPhase: string | null}[]> }
    const manager = () => (presetCtx as any).get?.('pluginManager') as Inventory | undefined
    let alive = true
    const leases = new Map<BareMode, {withOps: boolean; undo: () => Promise<void>}>()
    const warn = (error: unknown) => presetCtx.logger?.warn(`persona-hub: ${String(error)}`)
    const release = async (mode: BareMode) => {
      const lease = leases.get(mode)
      leases.delete(mode)
      registered.delete(variants[mode].id)
      if (lease) await lease.undo()
    }
    const mount = async (mode: BareMode, withOps: boolean): Promise<void> => {
      if (!alive || leases.get(mode)?.withOps === withOps) return
      await release(mode)
      if (!alive) return
      const def = buildBareToolsPresetDefinition(process.platform, mode, withOps)
      const undo = await presets.register(def)
      let keep = false
      try {
        if (!alive) return
        const outcome = await presets.resolve?.(def.id)
        if (!alive) return
        if (outcome?.broken) throw new Error(`${def.id}: ${outcome.broken}`)
        leases.set(mode, {withOps, undo})
        registered.add(def.id)
        keep = true
      } finally {
        if (!keep) await undo()
      }
    }
    let queue = Promise.resolve()
    const refresh = () => {
      queue = queue.then(async () => {
        if (!alive) return
        let ops = false
        try { ops = (await manager()?.listPlugins())?.some(p => p.moduleName === 'dsh-ops' && p.enabled && p.fiberPhase === 'active') ?? false }
        catch (error) { warn(error) }
        if (!alive) return
        await Promise.all([
          mount('ptc', false).catch(warn),
          mount('limited', ops).catch(async error => {
            warn(error)
            if (ops) await mount('limited', false)
          }),
          ops ? mount('ops-ptc', true).catch(warn) : release('ops-ptc'),
        ])
      }).catch(warn)
    }
    ;(presetCtx as any).on('plugin-manager/changed', refresh)
    ;(presetCtx as any).on('app-boot/config-reload', refresh)
    presetCtx.inject(['pluginManager'] as any, () => { refresh() })
    presetCtx.effect(() => {
      refresh()
      return () => {
        alive = false
        for (const mode of [...leases.keys()]) void release(mode).catch(warn)
      }
    }, 'bare-tools-preset.register()')
  })

  return {
    isRegistered: (id = BARE_TOOLS_PRESET_ID) => registered.has(id),
  }
}
