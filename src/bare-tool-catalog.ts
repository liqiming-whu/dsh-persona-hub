import { Context } from '@deepseek-ai/cordis'
import { parseEntryYaml } from '@deepseek-ai/cordis-plugin-include'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type { ToolRegistry } from '@deepseek-ai/dsh-tools'
import { candidates, LIMITED_TOOL_CAP as MAX_LIMITED_TOOLS, selectable, selections } from './bare-selection.ts'

const SOURCE = 'cordis'
export { MAX_LIMITED_TOOLS }

// Ordered defaults for the native picker only. The shell tools follow the Host, not the
// browser: Windows recommends pwsh plus the win_bash plugin tool, other hosts bash.
export function defaultLimitedToolNames(platform: NodeJS.Platform): string[] {
  const shells = platform === 'win32' ? ['pwsh', 'win_bash'] : ['bash']
  return [
    'read', 'read_image', 'glob', 'grep', 'edit', 'write', 'apply_patch', ...shells,
    'job_output', 'job_list', 'job_kill', 'present', 'ask_user_question',
    'todo_write', 'cordis_inspect', 'skill', 'web_search', 'web_fetch',
    'codex_image_generate', 'load_workspace_dependencies', 'subagent', 'subagent_fork',
    'send_message', 'list_agents', 'create_goal', 'get_goal', 'update_goal', 'acp_cache',
    'acp_read_original_image', 'acp_status', 'browser_click', 'browser_close', 'browser_console',
    'browser_navigate', 'browser_network', 'browser_press', 'browser_screenshot', 'browser_scroll',
    'browser_snapshot', 'browser_tabs', 'browser_type', 'chatgpt_connectors_call',
    'chatgpt_connectors_describe', 'chatgpt_connectors_search', 'codex_subscription_preferences',
    'ffmpeg_adjust', 'ffmpeg_concat', 'ffmpeg_cut', 'ffmpeg_encode', 'ffmpeg_extract',
    'ffmpeg_frames', 'ffmpeg_gif', 'ffmpeg_health', 'ffmpeg_probe', 'ffmpeg_storyboard',
    'ffmpeg_subtitle', 'list_subagent_models', 'plugin_manager', 'schedule_create',
    'schedule_edit', 'schedule_list', 'schedule_view', 'search_context', 'compress', 'decompress',
    'subagent_codex', 'task_board_create', 'task_board_get', 'task_board_manage',
    'task_board_github_close_issue', 'task_board_github_comment', 'task_board_github_create_pr',
    'task_board_github_get', 'task_board_github_link_pr', 'task_board_github_list',
    'task_board_github_refresh', 'task_board_github_repositories', 'task_board_github_setup',
    'task_board_list', 'task_board_run', 'task_board_schedule', 'task_board_set_parent',
    'wait_agent', 'workflow',
  ]
}

const COMMON_TOOLS = defaultLimitedToolNames(process.platform)

type Lease = { key: object } & AsyncDisposable

export function checkLimitedSelection(value: unknown, available?: ReadonlySet<string>): string[] | null {
  if (value === null) return null
  if (!Array.isArray(value) || value.length > MAX_LIMITED_TOOLS) throw new Error('Select at most 128 tools, or null for the common defaults')
  const seen = new Set<string>()
  for (const name of value) {
    if (!selectable(name)) throw new Error('Invalid tool name')
    if (seen.has(name)) throw new Error('Duplicate tool name')
    if (available && !available.has(name)) throw new Error('Tool is not in the current Creator catalog')
    seen.add(name)
  }
  return [...seen]
}

// RC1 registers Web tools per Agent, never on a standing preset scope. Use only
// literal enabled declarations for the picker; native.get(name, agent) still
// requires the Host to grant the tool on that Agent's current model route.
async function webChoices(presets: Context['agentPresets'], id: string): Promise<string[]> {
  if (!presets.readDocument) return []
  try {
    const { content } = await presets.readDocument(id)
    const rows = parseEntryYaml(content) as { name: string; disabled?: unknown; config?: Record<string, unknown> }[]
    const web = rows.find(row => row.name === '@deepseek-ai/dsh-tool-web' && !row.disabled)
    if (!web) return []
    return ['search', 'fetch'].filter(key => (web.config?.[key] ?? true) === true).map(key => `web_${key}`)
  } catch { return [] }
}

function catalogView(tools: Pick<ToolRegistry, 'getAll'>, source: Lease, target: Lease, web: readonly string[]) {
  // The target root already filters selections. Read its original preset-level
  // names, not the filtered list or the private tools of any running Agent.
  const from = new Set(tools.getAll(source.key).map(tool => tool.name).filter(selectable))
  const to = new Set(candidates.get(target.key)?.() ?? [])
  const names = [...new Set([...from].filter(name => to.has(name)).concat(web))].sort()
  const available = new Set(names)
  const recommended = COMMON_TOOLS.filter(name => available.has(name)).slice(0, MAX_LIMITED_TOOLS)
  return { names, available, recommended, sourceLabel: '创造模式（cordis）' }
}

const emptyView = () => ({
  names: [] as string[], available: new Set<string>(), recommended: [] as string[],
  sourceLabel: '创造模式（cordis，目录暂不可用）',
})

async function release(lease?: Lease) {
  await lease?.[Symbol.asyncDispose]()
}

/** One picker/reader per Host root. No tools are registered, copied or executed here. */
export function registerBareToolCatalog(ctx: Context, targetId: string, readConfig: () => unknown) {
  let view = emptyView
  let ready = async () => {}
  function saved(): string[] | null {
    try {
      const value = readConfig() ?? null
      // Strip retired names from old profiles without turning a hand-picked
      // (possibly now empty) list back into the automatic defaults.
      return checkLimitedSelection(Array.isArray(value) ? value.filter(n => typeof n !== 'string' || !n.startsWith('ops_')) : value)
    }
    catch { return [] } // corrupt profile values never become automatic/full access
  }
  function snapshot() {
    // Keep a saved offline choice visible/removable, without admitting it to a step.
    const { names, recommended, sourceLabel } = view()
    return { ok: true as const, names, selected: saved(), recommended, sourceLabel }
  }
  const reader = Object.assign(() => {
    const { available, recommended } = view()
    return saved()?.filter(name => available.has(name)) ?? recommended.slice()
  }, { ready: () => ready() })
  ctx.effect(() => {
    const root = ctx[Context.root]
    selections.set(root, reader)
    return () => { if (selections.get(root) === reader) selections.delete(root) }
  })

  ctx.inject(['agentPresets', 'tools'], child => {
    const { agentPresets: presets, tools } = child
    if (!presets.acquireScope || !tools.getAll) return
    let alive = true, revision = 0
    let source: Lease | undefined, target: Lease | undefined
    let web: string[] = []
    let cached = emptyView()
    // A setRoot() registry must never re-enter ctx.tools. Take the intersection
    // outside lookups and publish only this snapshot to the synchronous reader.
    function update() {
      try { cached = alive && source && target ? catalogView(tools, source, target, web) : emptyView() }
      catch { cached = emptyView() }
    }
    let pending: Promise<void> | undefined
    async function acquire(id: string) {
      try {
        const lease = await presets.acquireScope(id)
        // Passing undefined to getAll() would read the global registry.
        if (lease?.key && typeof lease.key === 'object') return lease
        await release(lease)
      } catch { /* missing/broken preset; do not substitute another mode */ }
      return undefined
    }
    // Retain both leases for synchronous updates after tools/change.
    // On replacement/disposal every superseded lease (even a late one) is returned.
    function refresh(): Promise<void> {
      if (!alive) return Promise.resolve()
      return pending ??= Promise.resolve().then(async () => {
        try {
          let at: number
          do {
            at = revision
            const pair = await Promise.all([acquire(SOURCE), acquire(targetId)])
            const [creatorWeb, targetWeb] = await Promise.all([webChoices(presets, SOURCE), webChoices(presets, targetId)])
            let retired = pair
            if (alive && at === revision) {
              retired = [source, target]; [source, target] = pair
              web = creatorWeb.filter(name => targetWeb.includes(name))
              update()
            }
            await Promise.allSettled(retired.map(release))
          } while (alive && at !== revision)
        } finally { pending = undefined }
      })
    }
    const current = () => cached
    ready = refresh; view = current
    child.effect(() => () => {
      alive = false; cached = emptyView()
      if (view === current) { view = emptyView; ready = async () => {} }
      const held = [source, target]; source = target = undefined
      return Promise.allSettled(held.map(release)).then(() => {})
    })
    const reload = () => { revision++; update(); void refresh() }
    child.on('tools/change', update)
    child.on('agent-preset/selected', reload)
    child.on('agent/created', async ({ agent }) => {
      if (presets.composedPreset(agent.ctx) === targetId) await refresh()
    })
    // Profile plugins are optional on SDK-only hosts.
    const events = child as unknown as {
      on(name: 'app-boot/config-reload' | 'plugin-manager/changed', listener: () => void): unknown
    }
    events.on('app-boot/config-reload', reload)
    events.on('plugin-manager/changed', reload)
    // Do not await scope acquisition inside plugin apply: the Host registry may
    // itself be waiting for boot-time plugin application to finish.
    void refresh()
  })
  return { ready: reader.ready, snapshot, validate: (value: unknown) => checkLimitedSelection(value, view().available) }
}

export type BareToolCatalog = ReturnType<typeof registerBareToolCatalog>
