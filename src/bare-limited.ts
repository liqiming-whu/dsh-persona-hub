import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolHistory } from '@deepseek-ai/dsh-llm'
import type { ToolDefinition, ToolRegistry } from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tool-registry-native'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { candidates, LIMITED_TOOL_CAP, selectable, selections } from './bare-selection.ts'

export { LIMITED_TOOL_CAP, LIMITED_TOOL_SELECTION } from './bare-selection.ts'
export const name = 'persona-hub-bare-limited'
export const inject = ['tools', 'agents', 'llm']

function requested(root: object): readonly string[] {
  try {
    const result = selections.get(root)?.()
    return Array.isArray(result) ? result : []
  } catch {
    // During cold start / teardown / a catalog failure the safe default is no tools.
    return []
  }
}

/** `in-history` adapters can put all these names in the top-level declarations. */
function historyOutside(history: ToolHistory | undefined, allowed: ReadonlySet<string>): boolean {
  const outside = (tools: ToolHistory['tools']) => tools.some(tool => !allowed.has(tool.name))
  return history !== undefined && (outside(history.tools) || history.updates.some(update => outside(update.additions)))
}

// dsh-scope stores the parent chain in a module-local WeakMap. A plugin linked
// from another node_modules must resolve the Host's copy, not a second registry.
async function scopeApi(ctx: Context): Promise<typeof import('@deepseek-ai/dsh-scope')> {
  const install = process.env.DSH_INSTALL_DIR
  for (const anchor of [install && join(install, 'package.json'), ctx.baseUrl, import.meta.url]) {
    if (!anchor) continue
    let entry: string
    try { entry = createRequire(anchor).resolve('@deepseek-ai/dsh-scope') } catch { continue }
    return import(pathToFileURL(entry).href)
  }
  throw new Error('裸模工具模式未找到宿主的 dsh-scope，请检查 DSH 版本及预设依赖。')
}

export async function apply(ctx: Context): Promise<void> {
  const { scopeOf, scopeChainOf } = await scopeApi(ctx)
  const scope = scopeOf(ctx)
  if (!scope) throw new Error('裸模工具模式只能挂载在预设作用域，不能作为全局工具策略。')
  const root = ctx[Context.root]
  const native = new NativeToolRegistry('persona-hub tool mode')
  const belongs = (agent: Agent) => scopeChainOf(agent).includes(scope)

  // Resolve each preferred name through the included source. Listing alone can
  // contain duplicate candidates; get() enforces the Host's shadowing/conflicts.
  function selected(viewer?: object) {
    const result = new Map<string, ToolDefinition>()
    // RC1 discloses this review action to an individual Agent only after it
    // enters plan mode. It never appears in the standing preset catalogs.
    // Count it inside the cap, and never admit a global tool by this name.
    if (viewer && viewer !== scope && !native.get('exit_plan_mode', scope)) {
      const exit = native.get('exit_plan_mode', viewer)
      if (exit) result.set(exit.name, exit)
    }
    for (const name of requested(root)) {
      if (!selectable(name) || result.has(name)) continue
      const tool = native.get(name, viewer)
      if (tool) result.set(name, tool)
      if (result.size === LIMITED_TOOL_CAP) break
    }
    return result
  }
  const registry: ToolRegistry = {
    register: tool => native.register(tool),
    include: source => native.include(source),
    getAll: viewer => [...selected(viewer).values()],
    get: (name, viewer) => selected(viewer).get(name),
  }
  ctx.effect(() => {
    candidates.set(scope, () => native.getAll(scope).map(tool => tool.name))
    return () => { candidates.delete(scope) }
  })
  // RC1 captures the exact definitions for each ToolStep and checks them again
  // at dispatch. Do not add a second schema provider, executor or approval path.
  ctx.tools.setRoot(registry)

  const allowed = (agent: Agent) => new Set(ctx.tools.getAll(agent).map(tool => tool.name))
  ctx.on('agent/pre-step', async ({ agent }, next) => {
    const decision = await next()
    if (decision.kind !== 'enter' || !belongs(agent)) return decision
    // A new declaration series resets toolHistory, not the conversation. A
    // rotating set of 128 tools could otherwise put 129 names on the wire.
    return historyOutside(agent.session.toolHistory(), allowed(agent))
      ? { ...decision, startsRequestSeries: true } : decision
  })
  ctx.on('llm/stream', (request, next) => {
    // This waterfall is not scope-routed. Only check the exact preset revision
    // of the requesting Agent, never unrelated sessions in the same process.
    const agent = request.sessionId && ctx.agents.get(request.sessionId)
    if (!agent || !belongs(agent)) return next()
    const current = allowed(agent)
    const tools = request.tools ?? []
    // Independent systemPrompt.tools providers and retained declarations are
    // outside the root registry. Reject a dirty frozen request before any I/O.
    if (tools.length > LIMITED_TOOL_CAP || new Set(tools.map(tool => tool.name)).size !== tools.length ||
        tools.some(tool => !current.has(tool.name)) || historyOutside(request.toolHistory, current)) {
      throw new Error('裸模工具模式已在请求发送前阻止未选、重复或超限的工具声明。请检查额外的工具提供插件或重开会话。')
    }
    return next()
  })
}
