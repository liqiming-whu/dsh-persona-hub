import type { Context } from '@deepseek-ai/cordis'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const name = 'persona-hub-bare-limited'
export const inject = ['tools', 'systemPrompt', 'agents', 'llm']
export const LIMITED_TOOL_CAP = 128
export const LIMITED_TOOL_SELECTION = Symbol.for('dsh-persona-hub.limitedToolSelection')

type Named = { readonly name: string }
type Reader = () => readonly string[]
type ToolHistory = { tools: readonly Named[]; updates: readonly { additions: readonly Named[] }[] }
type Agent = { session: { toolHistory(): ToolHistory } }
type ToolSet = { view(scope?: object): ReadonlyMap<string, Named>; dispose(): void }
type Assembly = { scope?: object; agent?: Agent; toolSet?: ToolSet }
type Batch = { agent?: Agent; toolSet?: ToolSet }
type ModelInput = { schemas: readonly Named[] }
type Executor = { describe(tools: readonly Named[]): ModelInput; execute(input: Batch): Promise<unknown> }
type Decision = { kind: 'reject' | 'enter'; startsRequestSeries?: true }
type Request = { sessionId?: string; tools?: readonly Named[]; toolHistory?: ToolHistory }

// Structural faces keep the separately loaded preset entry buildable with the hub's older
// development SDK. The runtime methods and routing semantics here are from 0.2.2-rc.5.
interface Host {
  tools: {
    setExecutor(executor: Executor): () => void
    definitions(scope?: object, toolSet?: ToolSet): readonly Named[]
    guard(check: (call: Batch & Named) => string | undefined): () => void
  }
  systemPrompt: { tools(provider: (input: Assembly) => ModelInput): () => void }
  agents: { get(id: string): Agent | undefined }
  on(event: 'agent/pre-step', fn: (input: { agent: Agent }, next: () => Promise<Decision>) => Promise<Decision>): void
  on(event: 'llm/stream', fn: (options: Request, next: () => AsyncIterable<unknown>) => AsyncIterable<unknown>): void
}

function requested(root: object): readonly string[] {
  try {
    const registry = (globalThis as Record<symbol, WeakMap<object, Reader> | undefined>)[LIMITED_TOOL_SELECTION]
    const result = registry?.get(root)?.()
    return Array.isArray(result) ? result : []
  } catch {
    // During cold start / teardown / a catalog failure the safe default is no tools.
    return []
  }
}

/** Keep the reader's priority (including its curated defaults), never synthesize a definition. */
function choose(available: readonly Named[], order: readonly string[]): Map<string, Named> {
  const byName = new Map(available.map(tool => [tool.name, tool]))
  const selected = new Map<string, Named>()
  for (const name of order) {
    if (!name || name === 'run_code' || selected.has(name)) continue
    const tool = byName.get(name)
    if (tool !== undefined) selected.set(name, tool)
    if (selected.size === LIMITED_TOOL_CAP) break
  }
  return selected
}

/** `in-history` adapters can put all these names in the top-level declarations. */
function historyOutside(history: ToolHistory | undefined, allowed: ReadonlySet<string>): boolean {
  const outside = (tools: readonly Named[]) => tools.some(tool => !allowed.has(tool.name))
  return history !== undefined && (outside(history.tools) || history.updates.some(update => outside(update.additions)))
}

// Resolve *exported* entry points from the running DSH first: a linked plugin's own
// node_modules can lack these packages, or contain a second, incompatible scope registry.
function hostModule(ctx: Context, specifier: string): Promise<unknown> {
  const base = (ctx as Context & { baseUrl?: string }).baseUrl
  const anchors = [process.env.DSH_INSTALL_DIR && join(process.env.DSH_INSTALL_DIR, 'package.json'), base, import.meta.url]
  for (const anchor of anchors) {
    if (!anchor) continue
    let entry: string
    try { entry = createRequire(anchor).resolve(specifier) } catch { continue }
    return import(pathToFileURL(entry).href)
  }
  throw new Error(`裸模直连模式未找到宿主模块 ${specifier}；请检查 DSH 版本及预设依赖。`)
}

export async function apply(ctx: Context): Promise<void> {
  const [nativeModule, scopeModule] = await Promise.all([
    hostModule(ctx, '@deepseek-ai/dsh-tool-executor-native'),
    hostModule(ctx, '@deepseek-ai/dsh-scope'),
  ])
  const { NativeToolExecutor } = nativeModule as { NativeToolExecutor: new (ctx: Context) => Executor }
  const { scopeOf, scopeChainOf } = scopeModule as {
    scopeOf(ctx: Context): object | undefined; scopeChainOf(key: object): object[]
  }
  const scope = scopeOf(ctx)
  if (!scope) throw new Error('裸模直连模式只能挂载在预设作用域，不能作为全局工具策略。')
  const host = ctx as unknown as Host
  const native = new NativeToolExecutor(ctx)
  const belongs = (agent: Agent) => scopeChainOf(agent).includes(scope)
  const empty: ReadonlySet<string> = new Set()
  const steps = new WeakMap<ToolSet, ReadonlySet<string>>()
  // Retain at most 128 names per live agent, not a disposed toolSet and its entire registry.
  const latest = new WeakMap<Agent, ReadonlySet<string>>()

  // Native.describe has no scope or ToolSet argument. Publish its unchanged projection
  // in the scoped provider below, where the host supplies that exact step identity.
  host.tools.setExecutor({
    describe: () => ({ schemas: [] }),
    execute: input => native.execute(input), // native parsing, guards, approval, logging, cancellation
  })
  host.systemPrompt.tools(({ scope, agent, toolSet }) => {
    const selected = choose(host.tools.definitions(scope, toolSet), requested(ctx.root))
    if (agent && toolSet && scope === agent) {
      const names = new Set(selected.keys())
      steps.set(toolSet, names)
      latest.set(agent, names)
    }
    return native.describe([...selected.values()])
  })
  host.tools.guard(({ name, agent, toolSet }) => {
    // Never promote a late selection into a model step that did not offer it. Native
    // lookup separately enforces when(), disposal, scope, shadowing and removal.
    const offered = toolSet ? steps.get(toolSet) : undefined
    if ((!toolSet || offered?.has(name)) &&
      choose(host.tools.definitions(agent, toolSet), requested(ctx.root)).has(name)) return
    return '此工具不在裸模直连模式当前允许的工具中。'
  })

  host.on('agent/pre-step', async ({ agent }, next) => {
    const decision = await next()
    if (decision.kind !== 'enter' || !belongs(agent)) return decision
    const offered = latest.get(agent) ?? empty
    // A new declaration series resets toolHistory, without dropping conversation
    // messages. Otherwise a rotating 128-name set can grow to 129 on the wire.
    return historyOutside(agent.session.toolHistory(), offered)
      ? { ...decision, startsRequestSeries: true } : decision
  })

  host.on('llm/stream', (request, next) => {
    // This waterfall is NOT scope-routed. Resolve the session's live Agent and
    // compare exact scope keys (not preset id, active tab, or a global boolean).
    const agent = request.sessionId && host.agents.get(request.sessionId)
    if (!agent || !belongs(agent)) return next()
    const offered = latest.get(agent) ?? empty
    const current = new Set(requested(ctx.root).filter(name => offered.has(name)))
    const tools = request.tools ?? []
    // Other plugins may publish independent systemPrompt.tools, which neither
    // tools.restrict nor an executor controls. A loop request is already frozen;
    // stop before provider I/O rather than rewrite logged history or leak schemas.
    if (tools.length > LIMITED_TOOL_CAP || new Set(tools.map(tool => tool.name)).size !== tools.length ||
        tools.some(tool => !current.has(tool.name)) || historyOutside(request.toolHistory, current)) {
      throw new Error('裸模直连模式已在请求发送前阻止未选、重复或超限的工具声明。请检查额外的工具提供插件或重开会话。')
    }
    return next()
  })
}
