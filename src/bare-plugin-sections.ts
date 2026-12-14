import { Context } from '@deepseek-ai/cordis'
import type { AssembleContext } from '@deepseek-ai/dsh-system-prompt'

export interface BarePluginContribution {
  id: string
  label: string
  supported: boolean
  reason?: string
}

// Exact section contracts only. An inventory entry is never an import target.
const adapters = new Map<string, { label: string; sections: string[] }>([
  ['dsh-status-card', { label: '状态卡片', sections: ['status-card'] }],
  ['@changfenhuang/dsh-genui', { label: 'GenUI', sections: ['genui:fence', 'genui:reference', 'genui:native'] }],
])
export const barePluginSectionNames: readonly string[] = [...adapters.values()].flatMap(adapter => adapter.sections)
const packageId = /^(?:@[a-z0-9][a-z0-9._-]*[/])?[a-z0-9][a-z0-9._-]*$/u

type InventoryRow = { moduleName: string; enabled: boolean; fiberPhase: string | null }
type Manager = { listPlugins(): Promise<InventoryRow[]> }
async function inventory(ctx: Context): Promise<BarePluginContribution[]> {
  const manager = ctx.get('pluginManager') as Manager | undefined
  const rows = await manager?.listPlugins?.() ?? []
  const active = new Map<string, boolean>()
  for (const row of rows) {
    const id = row.moduleName
    // Hide host infrastructure, ourselves, local paths and individual preset modules.
    if (typeof id !== 'string' || !packageId.test(id) || id === 'dsh-persona-hub' || id.startsWith('@deepseek-ai/')) continue
    active.set(id, !!active.get(id) || (row.enabled === true && row.fiberPhase === 'active'))
  }
  return [...active].map(([id, running]) => {
    const adapter = adapters.get(id)
    const reason = !running ? '插件未启用或未运行。'
      : id === 'dsh-environment-context' ? '提供运行时上下文，不是可选系统提示段。'
      : !adapter ? '宿主没有公开可核对归属的提示段；当前不支持此插件。' : undefined
    return { id, label: adapter?.label ?? id, supported: !reason, ...(reason ? { reason } : {}) }
  }).sort((a, b) => Number(b.supported) - Number(a.supported) || a.id.localeCompare(b.id))
}

type Allowlist = (context: AssembleContext) => readonly string[]
interface Bridge { selected: Allowlist; list(): Promise<BarePluginContribution[]> }
const BRIDGE = Symbol.for('dsh-persona-hub.barePluginSections')
function bridges(): WeakMap<object, Bridge> {
  const g = globalThis as typeof globalThis & { [BRIDGE]?: WeakMap<object, Bridge> }
  return g[BRIDGE] ??= new WeakMap()
}

/** Root-local metadata only. No prompt, provider function or assembled text is cached. */
export function registerBarePluginSections(ctx: Context, readAllowlist: Allowlist): void {
  let live = true, generation = 0
  let available = new Set<string>()
  async function refresh() {
    const current = ++generation
    let rows: BarePluginContribution[]
    try { rows = await inventory(ctx) } catch { rows = [] }
    if (live && generation === current) available = new Set(rows.filter(row => row.supported).map(row => row.id))
    return rows
  }
  const bridge: Bridge = {
    list: refresh,
    selected: context => {
      const ids = readAllowlist(context)
      return Array.isArray(ids) ? ids.filter(id => available.has(id)) : []
    },
  }
  const registry = bridges()
  const root = ctx[Context.root]
  ctx.effect(() => {
    registry.set(root, bridge)
    return () => { live = false; if (registry.get(root) === bridge) registry.delete(root) }
  })
  // Never run plugin-manager inventory on the model path: it also inspects preset
  // compositions. A missing/stopped/reloading manager cannot authorize a section.
  ctx.inject(['pluginManager'], child => {
    const invalidate = () => { available.clear(); void refresh() }
    const events = child as unknown as { on(name: string, cb: () => void): unknown }
    events.on('plugin-manager/changed', invalidate)
    events.on('app-boot/config-reload', invalidate)
    child.effect(() => { invalidate(); return () => { generation++; available.clear() } })
  })
}

// RC1's public presentation does not identify section owners. Isolate the
// optional adapter check here: require one global registration, with no
// closer owner. Never run providers or fall back to matching text by name.
type Layer = { sections: ReadonlyMap<string, readonly unknown[]> }
type Layers = { global: Layer; chainLayers(scope: AssembleContext['scope']): Layer[] }
function globalContributions(ctx: Context, scope?: AssembleContext['scope']): Set<string> {
  try {
    const { layers } = ctx.get('systemPrompt') as unknown as { layers: Layers }
    const scoped = layers.chainLayers(scope)
    return new Set(barePluginSectionNames.filter(name =>
      layers.global.sections.get(name)?.length === 1 && !scoped.some(layer => layer.sections.has(name))))
  } catch {
    // A changed/absent index must not authorize optional content, or break bare prompts.
    return new Set()
  }
}

export async function listBarePluginContributions(ctx: Context): Promise<BarePluginContribution[]> {
  const rows = await (bridges().get(ctx[Context.root])?.list() ?? inventory(ctx).catch(() => []))
  const sections = globalContributions(ctx)
  return rows.map(row => !row.supported || adapters.get(row.id)?.sections.some(name => sections.has(name))
    ? row : { ...row, supported: false, reason: '当前宿主未注册可识别的全局提示段。' })
}

/** Intersect explicit, live profile selections with the *current* assembly's original
 * names. Capture names before next(): a waterfall may mutate its input in place. */
export function selectedBareSectionNames(ctx: Context, context: AssembleContext, originalNames: readonly string[]): Set<string> {
  const selected = bridges().get(ctx[Context.root])?.selected(context) ?? []
  if (!selected.length) return new Set()
  const global = globalContributions(ctx, context.scope)
  return new Set(selected.flatMap(id => adapters.get(id)?.sections ?? [])
    .filter(name => global.has(name) && originalNames.includes(name)))
}
