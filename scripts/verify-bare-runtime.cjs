/* Offline Desktop acceptance. Build first, then run in a DSH Desktop shell:
 *   ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" scripts/verify-bare-runtime.cjs
 * Uses the installed Host's Loader, preset registry and complete Web preset trees.
 * No user profile, server, provider, tool dispatch, or persisted Session is needed.
 */
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createRequire } = require('node:module')
const { pathToFileURL } = require('node:url')

async function verify(scratch) {
  const base = path.join(process.env.DSH_INSTALL_DIR, 'package.json')
  const host = createRequire(base)
  const load = id => host(`@deepseek-ai/${id}`)
  assert.equal(host('./package.json').name, '@deepseek-ai/dsh')
  const runtime = host('./package.json').version
  assert.equal(load('dsh-app-boot').evaluatePluginCompatibility(require('../package.json'), {}, runtime), undefined, runtime)
  const { Context } = load('cordis')
  const { Loader, Group } = load('cordis-plugin-loader')
  const { parseEntryYaml } = load('cordis-plugin-include')
  const { createScope, scopeTarget } = load('dsh-scope')
  const { ArraySessionData, SessionDataService } = load('dsh-session-data')
  const { checkSessionLog, buildSessionHeader } = load('dsh-session')
  const { renderPrompt, renderContextSnapshot } = load('dsh-system-prompt')
  const { ToolStep } = load('dsh-tools/pipeline')
  const ctx = new Context()
  ctx.logger.exporter({ colors: false, export: m => { if (['error', 'warn'].includes(m.type)) console.error(...m.args) } })
  const agents = new Map(), routes = new Map(), cleanups = []
  const modelSelection = { provider: 'offline', model: 'fixture' }
  const rootMarker = 'GLOBAL_GUIDANCE_MUST_STAY_ONLY_IN_ORDINARY'
  const projectRoot = path.join(scratch, 'fixture-project')
  const projectRule = 'offline project policy marker', childRule = 'offline child policy marker'
  fs.mkdirSync(path.join(projectRoot, '.git'), { recursive: true })
  fs.writeFileSync(path.join(projectRoot, 'AGENTS.md'), projectRule)
  let calls = 0
  function forbid() { calls++; throw new Error('Execution is forbidden in this projection-only test') }
  class MemoryData extends SessionDataService {
    async createData() { forbid() }
    async open() { forbid() }
  }
  async function mount(plugin, config) {
    const fiber = ctx.plugin(plugin, config)
    await fiber.await()
    assert.equal(fiber.state, 2, `inactive plugin: ${plugin.name ?? 'anonymous'}`)
    return fiber
  }
  async function get(endpoint) {
    const url = `/api/persona-hub/${endpoint}`
    let body
    const res = { setHeader() {}, end(json) { body = JSON.parse(json) } }
    await routes.get(url)({ method: 'GET', url }, res)
    assert.equal(res.statusCode, 200, url)
    return body
  }
  async function makeAgent(id) {
    const workspace = path.join(projectRoot, id), sessionId = 'test-' + id
    fs.mkdirSync(workspace)
    fs.writeFileSync(path.join(workspace, 'AGENTS.md'), childRule + ': ' + sessionId + '!')
    const header = buildSessionHeader(sessionId, { cwd: workspace, agentPreset: id })
    const data = new ArraySessionData(checkSessionLog(sessionId, header, [], 0, 'snapshot'), ctx.sessionData)
    const session = ctx.sessions.prepare(data, { mode: 'create' })
    cleanups.push(ctx.sessions.enter(session))
    ctx.sessions.announce(session)
    const agent = { id: session.id, session, options: {}, model: { current: () => modelSelection }, inbox: { nextStep: [] }, signal: new AbortController().signal }
    const scope = createScope(ctx, agent)
    agent.ctx = scope.ctx
    await ctx.agentPresets.mount(scope.ctx, id)
    cleanups.push(async () => {
      agents.delete(agent.id)
      await ctx.parallel(scopeTarget(ctx, agent), 'agent/disposed', { agent })
      await scope.dispose()
    })
    agents.set(agent.id, agent)
    await ctx.serial(scopeTarget(ctx, agent), 'agent/created', { agent, session })
    session.append('turn/start', { turn: 1 })
    return agent
  }
  async function project(agent, beforeRefresh) {
    const toolStep = ToolStep.capture(ctx.tools, agent)
    const context = { agent, session: agent.session, scope: agent, toolStep, modelSelection, signal: agent.signal }
    const assembly = await ctx.systemPrompt.assemble(context)
    beforeRefresh?.()
    const refreshed = ctx.systemPrompt.refreshContext(assembly, context)
    return {
      tools: assembly.tools.map(t => t.name).sort(),
      sections: Object.fromEntries(assembly.sections.filter(s => s.text.trim()).map(s => [s.name, s.text])),
      prompt: renderPrompt(assembly), context: renderContextSnapshot(refreshed),
      contextNames: refreshed.contexts.filter(s => s.text.trim()).map(s => s.name),
    }
  }
  async function preStep(agent, step, messages = []) {
    const decision = await ctx.waterfall(scopeTarget(ctx, agent), 'agent/pre-step',
      { agent, turn: 1, step, messages, signal: agent.signal, modelSelection }, async () => ({ kind: 'enter', messages }))
    assert.equal(decision.kind, 'enter')
    return decision.messages
  }
  async function checkDelivery(agent, projection) {
    const workspace = agent.session.header.cwd
    const input = load('dsh-llm').createUserMessage({ content: [{ type: 'text', text: 'fixture request' }], source: { kind: 'user' } })
    const messages = await preStep(agent, 1, [input])
    const byKind = kind => messages.filter(m => m.source?.kind === kind)
    const rules = byKind('agent-instructions'), clock = byKind('time-context')
    assert.equal(rules.length, 1, agent.id + ': expected one workspace authority message')
    assert.equal(clock.length, 1, agent.id + ': expected one time message')
    const policy = rules[0].content.map(p => p.text ?? '').join(' ')
    assert.ok(policy.includes(projectRule) && policy.includes(childRule + ': ' + agent.id + '!'))
    assert.equal(clock[0].source.form, 'snapshot')
    assert.match(clock[0].content[0].text, /\d{4}-\d{2}-\d{2}/)
    assert.ok(projection.contextNames.includes('working-directory:current'))
    assert.ok(projection.context.includes(JSON.stringify(workspace)))
    assert.ok(!projection.prompt.includes(projectRule) && !projection.prompt.includes(childRule))
    for (const name of ['test:required', 'test:optional']) assert.ok(projection.contextNames.includes(name))
    assert.ok(projection.contextNames.includes('sandbox:policy') && projection.context.includes('read-only'))
    const changed = path.join(workspace, 'after-proposal')
    fs.mkdirSync(changed)
    try {
      const updated = await project(agent, () => agent.session.append('workspace-root/change', { cwd: changed }))
      assert.ok(updated.context.includes(JSON.stringify(changed)), 'admission refresh used the stale proposed cwd')
    } finally { agent.session.append('workspace-root/change', { cwd: workspace }) }
    agent.session.append('user/message', clock[0], { surfaceOp: 'append' })
    assert.ok(!(await preStep(agent, 2)).some(m => m.source?.kind === 'time-context'), 'duplicate clock inside native refresh interval')
    console.log('PASS ' + agent.id + ': scoped AGENTS.md, time cadence, cwd refresh, policy and runtime contexts')
  }
  async function checkPlan(agent, isPtc) {
    const plan = ctx.agentPresets.serviceFor(agent, 'planMode')
    assert.equal(plan.set(agent, true), 'queued')
    await preStep(agent, 3)
    const active = await project(agent)
    assert.match(active.sections['plan:policy'], /exit_plan_mode/)
    assert.match(active.sections['plan:status'], /Plan mode is active/)
    if (isPtc) {
      assert.deepEqual(active.tools, ['run_code'])
      assert.match(active.sections['tools:sdk'], /exit_plan_mode/)
    } else assert.ok(active.tools.includes('exit_plan_mode') && active.tools.length <= 128)
    assert.equal(plan.set(agent, false), 'queued')
    await preStep(agent, 4)
    const inactive = await project(agent)
    assert.match(inactive.sections['plan:status'], /Plan mode is inactive/)
    assert.equal(plan.get(agent).active, false)
    console.log('PASS ' + agent.id + ': real plan entry, review declaration and manual exit notice')
  }
  try {
    // Host-independent I/O boundaries only. The real tool plugins register on
    // their own, including all enabled nested groups in both official presets.
    ctx.baseUrl = pathToFileURL(base).href
    const loader = new Loader(ctx)
    loader.builtins.group = Group
    ctx.provide('agents', { get: id => agents.get(id), list: () => [...agents.values()], turnBoundaryOf: () => ({ openTurnStartSeq: 0 }) })
    ctx.provide('webServer', { register(route) { routes.set(route.path, route.handler); return () => routes.delete(route.path) } })
    ctx.provide('pluginManager', { listPlugins: async () => [{ moduleName: 'dsh-status-card', enabled: true, fiberPhase: 'active' }] })
    ctx.provide('commands', { register: () => () => {} })
    ctx.provide('jobs', { attachController() {}, events: { subscribe() { return () => {} } } })
    ctx.provide('subagents', {
      getProvider: name => ({ name, capabilities: { depthLimit: true, agentOptions: true }, inheritsParentContext: name === 'fork', start: forbid }),
      resolveMaxDepth: () => 1, namesOf: () => ({ self: 'lead' }),
    })
    let webReady = true
    ctx.provide('web', { searchReady: async () => webReady, fetchReady: async () => webReady, search: forbid, fetch: forbid })
    for (const id of ['shell', 'shellEnv', 'cordisInspect', 'llm', 'subprocess', 'sandbox', 'goals', 'tokenMeter', 'userQuestions']) {
      ctx.provide(id, { stream: forbid, execute: forbid, run: forbid, spawn: forbid, ask: forbid })
    }
    await mount(MemoryData)
    for (const id of ['dsh-session-projection', 'dsh-session-store', 'dsh-system-prompt', 'dsh-skill']) await mount(load(id).default)
    await mount(load('dsh-fs-local').LocalFileSystem, { cwd: scratch })
    await mount(load('dsh-working-directory').WorkingDirectoryService, { defaultDirectory: scratch })
    await mount(load('dsh-working-directory-context'))
    await mount(load('dsh-sandbox-policy').SandboxPolicyService, { mode: 'read-only', workspaceRoot: scratch })
    await mount(load('dsh-tools').ToolsService)
    await mount(load('dsh-tool-registry-native'))
    await mount(load('dsh-ptc-runtime-node').NodePtcRuntime)
    await mount(load('dsh-agent-preset-registry').AgentPresetRegistry, { default: 'cordis' })
    ctx.systemPrompt.variable('model', () => modelSelection.model)
    ctx.systemPrompt.section({ name: 'test:unrelated', order: 500, text: rootMarker })
    ctx.systemPrompt.section({ name: 'status-card', text: 'synthetic allowed card', order: 51 })
    ctx.systemPrompt.context({ name: 'test:required', order: 200, required: true, text: 'required context sentinel' })
    ctx.systemPrompt.context({ name: 'test:optional', order: 201, text: 'optional context sentinel' })
    const names = Array.from({ length: 132 }, (_, i) => `probe_${String(i).padStart(3, '0')}`)
    for (const name of names) ctx.tools.register({
      name, description: 'Offline schema projection test', parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'string' }, render: () => [] }, execute: forbid,
    })
    for (const id of ['cordis', 'ptc']) {
      const path = host.resolve(`@deepseek-ai/dsh-web-app/presets/${id}.patch.yml`)
      const original = parseEntryYaml(fs.readFileSync(path, 'utf8'))[0].insert[0].config
      cleanups.push(await ctx.agentPresets.register(original))
      assert.equal((await ctx.agentPresets.resolve(id)).broken, undefined)
    }
    const name = pathToFileURL(path.resolve(__dirname, '../lib/index.js')).href
    const config = { scanExternalDirs: false, timeFallback: 'off' }
    async function configure(patch = {}) {
      Object.assign(config, patch)
      await loader.root.update([{ id: 'persona-hub', name, config: { ...config } }])
      await loader.await()
    }
    await configure()
    await new Promise(resolve => setImmediate(resolve))
    const roster = await ctx.agentPresets.list()
    assert.deepEqual(roster.map(p => p.id).sort(), ['bare-ptc', 'bare-tools', 'cordis', 'ptc'])
    assert.ok(roster.every(p => !p.broken), JSON.stringify(roster))
    assert.ok(ctx.agentPresets.inspectCompositions().every(p => !p.leakedServices.length))
    const catalog = await get('tool-list')
    assert.ok((await get('bare-injection')).available.some(item => item.id === 'dsh-status-card' && item.supported))
    const ordinary = await makeAgent('cordis'), program = await makeAgent('ptc')
    const direct = await makeAgent('bare-tools'), sdk = await makeAgent('bare-ptc')
    const before = await project(ordinary), reference = await project(program)
    assert.ok(before.prompt.includes(rootMarker) && before.prompt.includes('You are a coding agent'))
    assert.deepEqual(catalog.names, before.tools)
    assert.ok(catalog.names.includes('cordis_inspect') && catalog.names.includes('apply_patch'))
    assert.deepEqual((await project(direct)).tools, [...catalog.recommended].sort())
    assert.equal((await project(direct)).prompt, '')
    const ptc = await project(sdk)
    assert.deepEqual(ptc.tools, ['run_code'])
    assert.deepEqual(Object.keys(ptc.sections).sort(), ['tools:ptc-only', 'tools:sdk'])
    assert.equal(ptc.sections['tools:sdk'], reference.sections['tools:sdk'])
    assert.ok(ptc.sections['tools:sdk'].includes(names.at(-1)))
    assert.ok(!ptc.prompt.includes(rootMarker) && !ptc.prompt.includes('You are a coding agent'))
    console.log('PASS full official trees: native Creator catalog & filtered defaults; PTC run_code + unchanged SDK')
    const web = ['web_fetch', 'web_search']
    assert.ok(web.every(name => catalog.recommended.includes(name)))
    for (webReady of [false, true]) {
      ctx.emit('web/providers-changed')
      await new Promise(resolve => setImmediate(resolve))
      for (const agent of [ordinary, direct]) {
        const actual = (await project(agent)).tools
        assert.deepEqual(actual.filter(name => web.includes(name)), webReady ? web : [])
      }
      const actual = (await project(sdk)).sections['tools:sdk']
      assert.equal(actual, (await project(program)).sections['tools:sdk'])
      for (const name of web) assert.equal(actual.includes(`tools.${name}: `), webReady, name)
    }
    console.log('PASS Web tools follow Host route readiness in both modes, without opening the picker again')
    for (const selected of [[], ['read', 'apply_patch', 'cordis_inspect'], names.slice(0, 128)]) {
      await configure({ limitedToolSelection: selected })
      assert.deepEqual((await project(direct)).tools, [...selected].sort())
      assert.deepEqual((await project(sdk)).tools, ['run_code'])
    }
    await configure({ bareToolsPrompt: 'extra {{literal}}', bareIncludePersona: true, bareInjectionPlugins: ['dsh-status-card'] })
    for (const agent of [direct, sdk]) {
      const projection = await project(agent)
      for (const text of ['hajimi-persona', 'extra {{literal}}', 'synthetic allowed card']) assert.ok(projection.prompt.includes(text), text)
      assert.ok(!projection.prompt.includes(rootMarker) && !projection.prompt.includes('You are a coding agent'))
      await checkDelivery(agent, projection)
      await checkPlan(agent, agent === sdk)
    }
    assert.deepEqual(await project(ordinary), before)
    assert.deepEqual(await project(program), reference)
    assert.equal(calls, 0)
    console.log('PASS ordinary siblings unchanged; no provider requests or tool dispatch')
  } finally {
    for (const off of cleanups.reverse()) await off()
    await ctx.fiber.dispose()
  }
}

async function main() {
  assert.ok(process.versions.electron && process.env.DSH_INSTALL_DIR, 'Run via Desktop with ELECTRON_RUN_AS_NODE=1.')
  const temp = os.tmpdir(), cwd = process.cwd()
  const scratch = fs.mkdtempSync(path.join(temp, 'dsh-bare-acceptance-'))
  try {
    Object.assign(process.env, { DSH_HOME: scratch, DSH_PROFILE_DIR: scratch, TMP: scratch, TEMP: scratch, TMPDIR: scratch, USERPROFILE: scratch, HOME: scratch })
    process.chdir(scratch)
    await verify(scratch)
  } finally {
    process.chdir(cwd)
    assert.equal(path.dirname(scratch), path.resolve(temp))
    assert.match(path.basename(scratch), /^dsh-bare-acceptance-[\w-]{6}$/)
    fs.rmSync(scratch, { recursive: true, force: true })
  }
}
main().catch(err => { console.error(err); process.exitCode = 1 })
