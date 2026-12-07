import type { Context } from '@deepseek-ai/cordis'
import type { AssembleContext } from '@deepseek-ai/dsh-system-prompt'

export interface BarePluginContribution {
  id: string
  label: string
  supported: boolean
  reason?: string
}

// DSH rc.5 exposes no public section→owner index. These are the exact section
// names published by the verified adapters, never an importable module list.
const adapters = new Map<string, { label: string; sections: string[] }>([
  ['dsh-status-card', { label: '状态卡片', sections: ['status-card'] }],
  ['@changfenhuang/dsh-genui', { label: 'GenUI', sections: ['genui:fence', 'genui:reference', 'genui:native'] }],
])
const unsupported = new Map([
  ['dsh-environment-context', '提供运行时上下文，不是可选系统提示段。'],
  ['dsh-ops', 'OPS 工具协议由预设维护，不作为可选提示注入。'],
])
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
    const reason = !running ? '插件未启用或未运行。' : !adapter
      ? unsupported.get(id) ?? '宿主没有公开可核对归属的提示段；当前不支持此插件。' : undefined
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
  ctx.effect(() => {
    registry.set(ctx.root, bridge)
    return () => { live = false; if (registry.get(ctx.root) === bridge) registry.delete(ctx.root) }
  })
  // Never run plugin-manager inventory on the model path: it also inspects preset
  // compositions. A missing/stopped/reloading manager cannot authorize a section.
  ctx.inject(['pluginManager'] as any, child => {
    const invalidate = () => { available.clear(); void refresh() }
    const events = child as unknown as { on(name: string, cb: () => void): unknown }
    events.on('plugin-manager/changed', invalidate)
    events.on('app-boot/config-reload', invalidate)
    child.effect(() => { invalidate(); return () => { generation++; available.clear() } })
  })
}

export async function listBarePluginContributions(ctx: Context): Promise<BarePluginContribution[]> {
  const rows = await (bridges().get(ctx.root)?.list() ?? inventory(ctx).catch(() => []))
  // No public section index in rc.5: inspect only exact known names, without
  // evaluating providers or searching another scope. An active package whose
  // section contract changed must not become a selectable but inert checkbox.
  const layers = (ctx.systemPrompt as unknown as {
    layers?: { global?: { sections?: { has?(name: string): boolean } } }
  })?.layers
  const sections = layers?.global?.sections
  return rows.map(row => !row.supported || adapters.get(row.id)?.sections.some(name => sections?.has?.(name))
    ? row : { ...row, supported: false, reason: '当前宿主未注册可识别的全局提示段。' })
}

/** Intersect explicit, live profile selections with the *current* assembly's original
 * names. Capture names before next(): a waterfall may mutate its input in place. */
export function selectedBareSectionNames(root: object, context: AssembleContext, originalNames: readonly string[]): Set<string> {
  const selected = bridges().get(root)?.selected(context) ?? []
  const allowed = new Set(selected.flatMap(id => adapters.get(id)?.sections ?? []))
  return new Set(originalNames.filter(name => allowed.has(name)))
}
