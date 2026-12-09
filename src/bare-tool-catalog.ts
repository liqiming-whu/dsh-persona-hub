import type { Context } from '@deepseek-ai/cordis'

const SOURCE = 'cordis'
export const MAX_LIMITED_TOOLS = 128
const BRIDGE = Symbol.for('dsh-persona-hub.limitedToolSelection')
const NAME = /^[A-Za-z0-9_-]{1,64}$/
const legal = (name: unknown): name is string => typeof name === 'string' && NAME.test(name) && name !== 'run_code'

// Ordered defaults for the native picker only. The shell follows the Host, not the browser.
export function defaultLimitedToolNames(platform: NodeJS.Platform): string[] {
  return [
    'read', 'read_image', 'glob', 'grep', 'edit', 'write', platform === 'win32' ? 'pwsh' : 'bash',
    'job_output', 'job_list', 'job_kill', 'working_directory', 'present', 'ask_user_question',
    'todo_write', 'cordis_inspect_list', 'cordis_inspect_query', 'skill', 'web_search', 'web_fetch',
    'codex_image_generate', 'load_workspace_dependencies', 'subagent', 'subagent_fork',
    'send_message', 'list_agents', 'create_goal', 'get_goal', 'update_goal', 'acp_cache',
    'acp_read_original_image', 'acp_status', 'browser_click', 'browser_close', 'browser_console',
    'browser_navigate', 'browser_network', 'browser_press', 'browser_screenshot', 'browser_scroll',
    'browser_snapshot', 'browser_tabs', 'browser_type', 'chatgpt_connectors_call',
    'chatgpt_connectors_describe', 'chatgpt_connectors_search', 'codex_subscription_preferences',
    'ffmpeg_adjust', 'ffmpeg_concat', 'ffmpeg_cut', 'ffmpeg_encode', 'ffmpeg_extract',
    'ffmpeg_frames', 'ffmpeg_gif', 'ffmpeg_health', 'ffmpeg_probe', 'ffmpeg_storyboard',
    'ffmpeg_subtitle', 'list_subagent_models', 'plugin_manager', 'render_ui', 'schedule_create',
    'schedule_edit', 'schedule_list', 'schedule_view', 'search_context', 'compress', 'decompress',
    'validate_dsh_ui', 'subagent_codex', 'task_board_create', 'task_board_get', 'task_board_manage',
    'task_board_github_close_issue', 'task_board_github_comment', 'task_board_github_create_pr',
    'task_board_github_get', 'task_board_github_link_pr', 'task_board_github_list',
    'task_board_github_refresh', 'task_board_github_repositories', 'task_board_github_setup',
    'task_board_list', 'task_board_run', 'task_board_schedule', 'task_board_set_parent',
    'wait_agent', 'workflow', 'ops_glob', 'ops_bash', 'ops_grep', 'ops_inspect_local_file',
    'ops_status',
  ]
}

const COMMON_TOOLS = defaultLimitedToolNames(process.platform)

// Only these documented, public OPS Native names can supplement a cold scope.
// Do not union agents' tools: MCP activations and third-party discovery tools
// may belong exclusively to a single session, even when it is a Creator session.
const PUBLIC_OPS = new Set([
  'ops_bash', 'ops_status', 'ops_discover_tools', 'ops_inspect_local_file', 'ops_glob', 'ops_grep',
  'ops_read_files', 'ops_result', 'ops_replace', 'ops_write_file', 'ops_edit_file', 'ops_diff',
  'ops_stat', 'ops_copy', 'ops_move', 'ops_remove', 'ops_read_table', 'ops_read_docx', 'ops_read_pdf',
])

interface Lease {
  key: object
  [Symbol.asyncDispose]?(): Promise<void>
  dispose?(): void | Promise<void>
}
interface Presets {
  acquireScope?(id: string): Promise<Lease>
  composedPreset?(ctx: Context): string | undefined
}
interface AgentView { ctx: Context }
interface Tools { definitions(scope: object): readonly { name: string }[] }
type SelectionReader = (() => readonly string[]) & { ready(): Promise<void> }

export function checkLimitedSelection(value: unknown, available?: ReadonlySet<string>): string[] | null {
  if (value === null) return null
  if (!Array.isArray(value) || value.length > MAX_LIMITED_TOOLS) throw new Error('Select at most 128 tools, or null for the common defaults')
  const seen = new Set<string>()
  for (const name of value) {
    if (!legal(name)) throw new Error('Invalid tool name')
    if (seen.has(name)) throw new Error('Duplicate tool name')
    if (available && !available.has(name)) throw new Error('Tool is not in the current Creator catalog')
    seen.add(name)
  }
  return [...seen]
}

function catalogView(tools: Tools, presets: Presets, agents: readonly AgentView[], targetId: string, source: Lease, target: Lease) {
  const namesFor = (lease: Lease) => new Set(tools.definitions(lease.key).map(tool => tool.name).filter(legal))
  const from = namesFor(source)
  const to = namesFor(target)
  for (const agent of agents) {
    const id = presets.composedPreset?.(agent.ctx)
    const side = id === SOURCE ? from : id === targetId ? to : undefined
    if (!side) continue
    for (const { name } of tools.definitions(agent)) if (PUBLIC_OPS.has(name)) side.add(name)
  }
  const names = [...from].filter(name => to.has(name)).sort()
  const available = new Set(names)
  const recommended = COMMON_TOOLS.filter(name => available.has(name)).slice(0, MAX_LIMITED_TOOLS)
  return { names, available, recommended, sourceLabel: '创造模式（cordis）' }
}

const emptyView = () => ({
  names: [] as string[], available: new Set<string>(), recommended: [] as string[],
  sourceLabel: '创造模式（cordis，目录暂不可用）',
})

async function release(lease?: Lease) {
  const dispose = lease?.[Symbol.asyncDispose] ?? lease?.dispose
  await dispose?.call(lease) // dispose() is used by older test doubles
}

/** One picker/reader per Host root. No tools are registered, copied or executed here. */
export function registerBareToolCatalog(ctx: Context, targetId: string, readConfig: () => unknown) {
  let view = emptyView
  let ready = async () => {}
  function saved(): string[] | null {
    try { return checkLimitedSelection(readConfig() ?? null) }
    catch { return [] } // corrupt profile values never become automatic/full access
  }
  function snapshot() {
    // Keep a saved offline choice visible/removable, without admitting it to a step.
    const { names, recommended, sourceLabel } = view()
    return { ok: true as const, names, selected: saved(), recommended, sourceLabel }
  }
  const reader: SelectionReader = Object.assign(() => {
    const { available, recommended } = view()
    return saved()?.filter(name => available.has(name)) ?? recommended.slice()
  }, { ready: () => ready() })
  ctx.effect(() => {
    const g = globalThis as typeof globalThis & { [BRIDGE]?: WeakMap<object, SelectionReader> }
    const registry = g[BRIDGE] ??= new WeakMap()
    registry.set(ctx.root, reader)
    return () => { if (registry.get(ctx.root) === reader) registry.delete(ctx.root) }
  })

  ctx.inject(['agentPresets', 'tools'] as any, (child: Context) => {
    const presets = child.get('agentPresets') as Presets | undefined
    const tools = child.get('tools') as Tools | undefined
    if (!presets?.acquireScope || !tools?.definitions) return
    let alive = true, revision = 0
    let source: Lease | undefined, target: Lease | undefined
    let cached: ReturnType<typeof emptyView> | undefined
    let pending: Promise<void> | undefined
    async function acquire(id: string) {
      try {
        const lease = await presets!.acquireScope!(id)
        // Passing undefined to definitions() would read the global registry.
        if (lease?.key && typeof lease.key === 'object') return lease
        await release(lease)
      } catch { /* missing/broken preset; do not substitute another mode */ }
      return undefined
    }
    // Retain the current leases so a synchronous executor can re-read the exact
    // registrations after tools/change without briefly opening or closing all tools.
    // On replacement/disposal every superseded lease (even a late one) is returned.
    function refresh(): Promise<void> {
      if (!alive) return Promise.resolve()
      return pending ??= Promise.resolve().then(async () => {
        try {
          let at: number
          do {
            at = revision
            const pair = await Promise.all([acquire(SOURCE), acquire(targetId)])
            let retired = pair
            if (alive && at === revision) {
              retired = [source, target]; [source, target] = pair
              cached = undefined
            }
            await Promise.allSettled(retired.map(release))
          } while (alive && at !== revision)
        } finally { pending = undefined }
      })
    }
    const current = () => {
      if (cached) return cached
      if (!alive || !source || !target) return emptyView()
      try {
        const agents = child.get('agents') as { list?(): AgentView[] } | undefined
        return cached = catalogView(tools, presets, agents?.list?.() ?? [], targetId, source, target)
      } catch { return emptyView() }
    }
    ready = refresh; view = current
    child.effect(() => () => {
      alive = false; cached = undefined
      if (view === current) { view = emptyView; ready = async () => {} }
      const held = [source, target]; source = target = undefined
      return Promise.allSettled(held.map(release)).then(() => {})
    })
    const invalidate = () => { cached = undefined }
    const reload = () => { revision++; invalidate(); void refresh() }
    // The compatibility SDK doesn't augment Context.Events for these optional
    // services. Keep the shim local and match the current Host event signatures.
    const events = child as unknown as {
      on(name: 'agent/created', listener: (payload: { agent: AgentView }) => Promise<void>): unknown
      on(name: 'tools/change' | 'agent/disposed' | 'agent-preset/selected' | 'app-boot/config-reload' | 'plugin-manager/changed', listener: () => void): unknown
    }
    events.on('tools/change', invalidate)
    events.on('agent/disposed', invalidate)
    events.on('agent-preset/selected', reload)
    events.on('app-boot/config-reload', reload)
    events.on('plugin-manager/changed', reload)
    events.on('agent/created', async ({ agent }) => {
      invalidate()
      if (presets.composedPreset?.(agent.ctx) === targetId) await refresh()
    })
    // Do not await scope acquisition inside plugin apply: the Host registry may
    // itself be waiting for boot-time plugin application to finish.
    void refresh()
  })
  return { ready: reader.ready, snapshot, validate: (value: unknown) => checkLimitedSelection(value, view().available) }
}

export type BareToolCatalog = ReturnType<typeof registerBareToolCatalog>
