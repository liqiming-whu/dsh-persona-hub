/* Offline transport/assembly acceptance, not a live session or model call.
 * Run after building, from a DSH Desktop shell:
 *   ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" scripts/verify-bare-runtime.cjs
 * --host-only checks the fixture/real host executors before a new build is available.
 * The profile is only a module-resolution anchor. No loader/profile config is read or written.
 */
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createRequire } = require('node:module')
const { fileURLToPath, pathToFileURL } = require('node:url')

async function main() {
  const hostOnly = process.argv.includes('--host-only')
  assert.ok(process.versions.electron && process.env.DSH_INSTALL_DIR && process.env.DSH_PROFILE_DIR,
    'Use the running Desktop Electron executable with ELECTRON_RUN_AS_NODE=1 in its shell.')
  const host = createRequire(path.join(process.env.DSH_INSTALL_DIR, 'package.json'))
  const profile = createRequire(path.join(process.env.DSH_PROFILE_DIR, 'package.json'))
  const hostManifest = host('./package.json')
  assert.equal(hostManifest.name, '@deepseek-ai/dsh')
  assert.equal(hostManifest.version, '0.2.2-rc.5', 'This acceptance targets the installed rc.5 API.')
  const hubFile = profile.resolve('dsh-persona-hub')
  assert.equal(fs.realpathSync(hubFile), fs.realpathSync(path.join(__dirname, '../lib/index.js')), 'desktop profile is not linked to this build')
  console.log(`DSH ${hostManifest.version}, Electron ${process.versions.electron}; linked bundle ${hubFile}`)
  // Read packaged preset definitions, never the user's loader/profile or executable !!js expressions.
  const contextIds = ['agent-instructions', 'time-context']
  function officialPresetRows(file, id) {
    const patch = host('yaml').parse(fs.readFileSync(file, 'utf8'), { customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: value => value }] })
    const preset = patch.flatMap(item => item.insert ?? []).filter(row => row.name === '@deepseek-ai/dsh-agent-preset' && row.config?.id === id)
    assert.equal(preset.length, 1, 'missing official preset: ' + id)
    const rows = preset[0].config.plugins.filter(row => contextIds.includes(row.id))
    assert.deepEqual(rows.map(row => row.id).sort(), [...contextIds].sort(), 'official context rows changed: ' + id)
    return rows
  }
  const standardRows = officialPresetRows(host.resolve('@deepseek-ai/dsh-web-app/presets/standard.patch.yml'), 'standard')
  const opsRows = officialPresetRows(path.join(path.dirname(profile.resolve('dsh-ops/package.json')), 'presets', 'ops-ptc.patch.yml'), 'ops-ptc')
  assert.deepEqual(opsRows, standardRows, 'standard and OPS-PTC context declarations disagree')
  console.log('PASS official standard + OPS context definitions: ' + contextIds.join(', '))
  const opsFile = profile.resolve('dsh-ops/integration')
  console.log(`OPS ${profile('dsh-ops/package.json').version}; ${opsFile}`)

  // OPS's host scope resolver intentionally resolves from the CLI argv entry, not from the plugin.
  process.argv[1] = path.resolve(process.env.DSH_INSTALL_DIR, typeof hostManifest.bin === 'string' ? hostManifest.bin : hostManifest.bin.dsh)
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-bare-acceptance-'))
  const cwd = process.cwd()
  Object.assign(process.env, { DSH_HOME: scratch, TMP: scratch, TEMP: scratch, TMPDIR: scratch, USERPROFILE: scratch, HOME: scratch })
  process.chdir(scratch)
  const projectRoot = path.join(scratch, 'fixture-project')
  fs.mkdirSync(path.join(projectRoot, '.git'), { recursive: true })
  const projectRule = 'offline project policy marker', childRule = 'offline child policy marker'
  fs.writeFileSync(path.join(projectRoot, 'AGENTS.md'), projectRule)
  const { Context } = host('@deepseek-ai/cordis')
  const { createScope, scopeTarget } = host('@deepseek-ai/dsh-scope')
  const dynamicScope = await import(pathToFileURL(host.resolve('@deepseek-ai/dsh-scope')).href)
  assert.equal(dynamicScope.createScope, createScope, 'ASAR ESM and require resolved different scope identities')
  const { SystemPrompt, renderPrompt, renderContextSnapshot } = host('@deepseek-ai/dsh-system-prompt')
  const { ToolsService } = host('@deepseek-ai/dsh-tools')
  const ctx = new Context()
  const agents = new Map(), selections = new WeakMap(), registry = new Map(), cleanups = []
  let modelToolCalls = 0, selected = []
  const tick = () => new Promise(resolve => setImmediate(resolve))
  const forbid = () => { modelToolCalls++; throw new Error('Execution is forbidden in this projection-only test') }
  const selectionKey = Symbol.for('dsh-persona-hub.limitedToolSelection')
  globalThis[selectionKey] ??= new WeakMap()
  globalThis[selectionKey].set(ctx.root, () => selected)
  const names = Array.from({ length: 132 }, (_, i) => `probe_${String(i).padStart(3, '0')}`)
  const modelSelection = { provider: 'offline', model: 'fixture' }
  const development = ['read', 'write', 'edit', process.platform === 'win32' ? 'pwsh' : 'bash', 'glob', 'grep', 'skill', 'plugin_manager', 'cordis_inspect_list', 'cordis_inspect_query', 'job_output']
  const developmentRows = ['tool-cordis', 'tool-skill', 'tool-plugin-manager', 'tool-bash', 'tool-pwsh', 'tool-fs', 'tool-fs-search', 'tool-jobs']
  const agentOnly = 'agent_only_probe'
  async function mount(owner, plugin, config) {
    const fiber = owner.plugin(plugin, config)
    await fiber.await()
    // await() also returns for a waiting (missing injection) fiber; rc.5 FiberState.ACTIVE is 2.
    assert.equal(fiber.state, 2, `inactive plugin: ${plugin.name ?? 'anonymous'}`)
    return fiber
  }
  const noWork = Object.freeze({ execute: forbid, run: forbid, spawn: forbid })
  const registerProbe = (owner, name, enabled = true) => owner.tools.register({
    name, description: 'Offline schema projection test', parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'string' }, render: value => [{ type: 'text', text: value }] }, execute: forbid,
  }, enabled ? {} : { when: () => false })
  const hostModule = id => host(`@deepseek-ai/${id}`)
  const hub = profile(hubFile)
  const blocked = 'not_admitted_probe'
  const rootMarker = 'GLOBAL_GUIDANCE_MUST_STAY_ONLY_IN_ORDINARY'
  try {
    ctx.provide('agents', { get: id => agents.get(id), list: () => [...agents.values()] })
    ctx.provide('agentPresets', { register: async def => { registry.set(def.id, def); return async () => { registry.delete(def.id) } },
      resolve: async id => registry.get(id), composedPreset: owner => selections.get(owner), presetForSession: s => s.header.agentPreset })
    ctx.provide('pluginManager', { listPlugins: async () => [{ moduleName: 'dsh-ops', enabled: true, fiberPhase: 'active' }] })
    ctx.provide('llm', { stream: forbid }); ctx.provide('subprocess', noWork); ctx.provide('sandbox', noWork)
    // Register the real Host tool plugins; service doubles cannot perform I/O or dispatch tools.
    for (const id of ['shell', 'shellEnv', 'cordisInspect']) ctx.provide(id, noWork)
    ctx.provide('skills', { snapshot: async () => ({ skills: [], complete: true }) })
    ctx.provide('jobs', { attachController() {}, events: { subscribe() { return () => {} } } })
    await mount(ctx, SystemPrompt)
    await mount(ctx, hostModule('dsh-session').SessionStore)
    await mount(ctx, hostModule('dsh-session-projection').SessionProjectionRegistry)
    await mount(ctx, hostModule('dsh-fs-local').LocalFileSystem, { cwd: scratch })
    await mount(ctx, hostModule('dsh-working-directory').WorkingDirectoryService, { defaultDirectory: scratch })
    await mount(ctx, hostModule('dsh-sandbox-policy').SandboxPolicyService, { mode: 'read-only', workspaceRoot: scratch })
    await mount(ctx, ToolsService)
    await mount(ctx, hostModule('dsh-tool-executor-native'))
    await mount(ctx, hostModule('dsh-ptc-runtime-node').NodePtcRuntime)
    assert.ok(ctx.get('ptcRuntime'), 'actual Node PTC runtime not mounted')
    await mount(ctx, { inject: ['tools', 'systemPrompt'], apply(owner) {
      owner.systemPrompt.section({ name: 'test:unrelated', order: 500, text: rootMarker })
      owner.systemPrompt.context({ name: 'test:required', order: 200, required: true, text: 'required context sentinel' })
      owner.systemPrompt.context({ name: 'test:optional', order: 201, text: 'optional context sentinel' })
      for (const name of names) registerProbe(owner, name)
      registerProbe(owner, blocked, false)
    } })
    if (!hostOnly) {
      await mount(ctx, { inject: ['agentPresets', 'agents', 'systemPrompt', 'pluginManager'], apply(owner) {
        hub.registerBareToolsPreset(owner, { resolvePrompt: () => 'literal {{offline}}' })
      } })
      for (let i = 0; i < 20 && registry.size < 3; i++) await tick()
      assert.deepEqual([...registry.keys()].sort(), ['bare-ops-ptc', 'bare-ptc', 'bare-tools'], 'unexpected registered preset IDs')
    }
    const fixtureRow = { name: '@deepseek-ai/dsh-tool-executor-ptc', id: 'tool-executor-ptc' }
    const fixtureOps = { name: 'dsh-ops/integration', id: 'ops-integration', config: { profile: 'ptc', preset: 'bare-ops-ptc', shell: true, required: true } }
    // Run official instruction/time providers, tool definitions and selected transports in preset scopes.
    // Other tools use inert registrations. Never start the production web/LLM/profile stack.
    async function makeAgent(id, mode) {
      // Distinct workspaces catch accidental reuse of another agent's cwd, policy, or instructions.
      const workspace = path.join(projectRoot, id), sessionId = 'test-' + id
      fs.mkdirSync(workspace)
      fs.writeFileSync(path.join(workspace, 'AGENTS.md'), childRule + ': ' + sessionId + '!')
      const presetKey = {}, session = ctx.sessions.create(sessionId, { meta: { cwd: workspace, agentPreset: id } })
      const preset = createScope(ctx, presetKey)
      const agent = { id: session.id, session, inbox: { nextStep: [] } }
      const scope = createScope(ctx, agent, { parent: presetKey })
      agent.ctx = scope.ctx
      selections.set(agent.ctx, id)
      cleanups.push(async () => { agents.delete(agent.id); await ctx.parallel(scopeTarget(ctx, agent), 'agent/disposed', { agent }); await scope.dispose(); await preset.dispose() })
      {
        const rowList = !mode ? standardRows : hostOnly ? [...standardRows, fixtureRow, ...(mode === 'ops-ptc' ? [fixtureOps] : [])] : registry.get(id).plugins
        for (const expected of standardRows) {
          const actual = rowList.filter(p => p.id === expected.id)
          assert.equal(actual.length, 1, id + ' missing/duplicated official context provider: ' + expected.id)
          assert.equal(actual[0].name, expected.name)
          assert.deepEqual(actual[0].config, expected.config, id + ' changed standard provider configuration')
          assert.ok(!actual[0].disabled)
        }
        for (const row of rowList) {
          if (row.disabled || !['persona', 'tool-executor-limited', 'tool-executor-ptc', 'ops-integration', ...developmentRows, ...contextIds].includes(row.id)) continue
          const target = row.name.startsWith('file:') ? fileURLToPath(row.name) : row.name.startsWith('@deepseek-ai/') ? host.resolve(row.name) : profile.resolve(row.name)
          await mount(preset.ctx, require(target), row.config)
        }
      }
      await mount(scope.ctx, { inject: ['tools'], apply(owner) { registerProbe(owner, agentOnly) } })
      agents.set(agent.id, agent)
      await ctx.serial(scopeTarget(ctx, agent), 'agent/created', { agent, session })
      await tick()
      session.append('turn/start', { turn: 1 })
      return agent
    }
    async function project(agent, beforeRefresh) {
      const signal = new AbortController().signal
      const toolSet = await ctx.tools.resolve({ agent, modelSelection, signal })
      try {
        const context = { agent, scope: agent, toolSet, modelSelection, signal }
        const assembly = await ctx.systemPrompt.assemble(context)
        beforeRefresh?.()
        const refreshed = ctx.systemPrompt.refreshContext(assembly, context)
        const sections = Object.fromEntries(assembly.sections.filter(s => s.text.trim()).map(s => [s.name, s.text]))
        return { tools: assembly.tools.map(t => t.name).sort(), sections, prompt: renderPrompt(assembly), context: renderContextSnapshot(refreshed), contextNames: refreshed.contexts.filter(s => s.text.trim()).map(s => s.name) }
      } finally { toolSet.dispose() }
    }
    async function checkDelivery(agent, projection) {
      // Workspace and time are user-message contributions to the scoped pre-step waterfall,
      // not system prompt sections. Stop at the next() decision, without running an LLM turn.
      const workspace = agent.session.header.cwd
      const input = hostModule('dsh-llm').createUserMessage({ content: [{ type: 'text', text: 'fixture request' }], source: { kind: 'user' } })
      const messages = [input], signal = new AbortController().signal
      const decision = await ctx.waterfall(scopeTarget(ctx, agent), 'agent/pre-step', { agent, turn: 1, step: 1, messages, signal }, () => ({ kind: 'accept', messages }))
      const byKind = kind => decision.messages.filter(m => m.source?.kind === kind)
      const rules = byKind('agent-instructions'), clock = byKind('time-context')
      assert.equal(rules.length, 1, agent.id + ': expected one workspace authority message')
      assert.equal(clock.length, 1, agent.id + ': expected one time message')
      const policy = rules[0].content.map(p => p.text ?? '').join(' ')
      assert.ok(policy.includes(projectRule) && policy.includes(childRule + ': ' + agent.id + '!'), 'expected root and nested fixture instructions')
      assert.equal(clock[0].source.form, 'snapshot')
      assert.match(clock[0].content[0].text, /\d{4}-\d{2}-\d{2}/)
      assert.ok(projection.contextNames.includes('working-directory:current'))
      assert.ok(projection.context.includes(JSON.stringify(workspace)), 'expected real working directory after admission refresh')
      assert.ok(!projection.prompt.includes(projectRule) && !projection.prompt.includes(childRule), 'pre-step instructions duplicated in system text')
      for (const name of ['test:required', 'test:optional']) assert.ok(projection.contextNames.includes(name), 'lost inherited context: ' + name)
      assert.ok(projection.context.includes('required context sentinel') && projection.context.includes('optional context sentinel'))
      assert.ok(projection.contextNames.includes('sandbox:policy') && projection.context.includes('read-only'), 'missing native sandbox policy')
      // Simulate a cwd change between proposal and admission: native refresh must sample the
      // latest session projection, not reuse the proposed snapshot or another agent's directory.
      const changed = path.join(workspace, 'after-proposal')
      fs.mkdirSync(changed)
      try {
        const updated = await project(agent, () => agent.session.append('working-directory/change', { cwd: changed }))
        assert.ok(updated.context.includes(JSON.stringify(changed)), 'admission refresh used the stale proposed cwd')
      } finally { agent.session.append('working-directory/change', { cwd: workspace }) }
      // Record the accepted snapshot only in this in-memory Session. The official cadence must
      // suppress fresh timestamps on the immediate next step (no model response or tool needed).
      agent.session.append('user/message', clock[0], { surfaceOp: 'append' })
      const next = await ctx.waterfall(scopeTarget(ctx, agent), 'agent/pre-step', { agent, turn: 1, step: 2, messages: [], signal }, () => ({ kind: 'accept', messages: [] }))
      assert.ok(!next.messages.some(m => m.source?.kind === 'time-context'), 'duplicate clock inside native refresh interval')
      console.log('PASS ' + agent.id + ': pre-step=AGENTS.md(root + child),time-context; clock cadence; runtime=working-directory:current,sandbox:policy')
    }
    const ordinary = await makeAgent('standard')
    const before = await project(ordinary)
    assert.ok(before.tools.includes(names[131]) && before.tools.includes(agentOnly) && !before.tools.includes(blocked))
    assert.ok(before.prompt.includes(rootMarker) && before.context.includes('required context sentinel'))
    await checkDelivery(ordinary, before)
    for (const mode of ['ptc', 'ops-ptc']) {
      const agent = await makeAgent(`bare-${mode}`, mode)
      const a = await project(agent)
      await checkDelivery(agent, a)
      assert.deepEqual(a.tools, ['run_code'])
      assert.ok(a.sections['tools:ptc-only'] && a.sections['tools:sdk']?.includes(names[131]), `missing actual PTC instructions or SDK in ${mode}`)
      assert.ok(!a.sections['tools:sdk'].includes(blocked), 'unadmitted tool leaked into SDK')
      if (!hostOnly) {
        assert.ok(!a.prompt.includes(rootMarker) && a.prompt.includes('literal {{offline}}'), 'prompt contamination or lost verbatim override')
        const declarations = new Set([...a.sections['tools:sdk'].matchAll(/^\s{2}(\w+):/gm)].map(match => match[1]))
        const missing = development.filter(name => !declarations.has(name))
        assert.deepEqual(missing, [], 'missing official SDK tool declarations for ' + mode)
        console.log('PASS ' + mode + ' SDK: ' + development.join(', '))
      }
      if (mode === 'ops-ptc') {
        assert.match(a.sections['tools:sdk'], /ops_load_sdk/, 'OPS SDK loader is not admitted')
        assert.ok(Object.entries(a.sections).some(([key, value]) => key.includes('ops') && /ops_/.test(value)), 'no actual OPS typed guidance')
      } else assert.ok(!a.sections['tools:sdk'].includes('ops_load_sdk'), 'OPS unexpectedly leaked into ordinary PTC')
      console.log(`PASS ${mode}: ${a.tools.join(',')}; sections=${Object.keys(a.sections).join(',')}`)
    }
    if (!hostOnly) {
      const agent = await makeAgent('bare-tools', 'limited')
      await checkDelivery(agent, await project(agent))
      for (const picks of [[], development, [names[2], agentOnly, blocked], names.slice(0, 128), names]) {
        selected = picks
        const a = await project(agent)
        assert.deepEqual(a.tools, picks.filter(n => n !== blocked).slice(0, 128).sort())
        assert.equal(a.prompt, 'literal {{offline}}')
      }
      console.log('PASS limited: 0 / selected subset / 128 / 132 capped to 128; omitted and conditionally denied tools absent')
    }
    assert.deepEqual(await project(ordinary), before, 'sibling transport/prompt changed')
    if (!hostOnly) {
      // A fresh rc.5 Host context, not the running GUI. No live configuration is changed.
      const fresh = new Context(), routes = new Map()
      try {
        await mount(fresh, SystemPrompt)
        fresh.provide('webServer', { register(route) { routes.set(route.path, route.handler); return () => routes.delete(route.path) } })
        fresh.provide('skills', { registerProvider() { return () => {} } })
        fresh.provide('pluginManager', { listPlugins: async () => [{ moduleName: 'dsh-status-card', enabled: true, fiberPhase: 'active' }] })
        const hub = await import(pathToFileURL(hubFile).href)
        const cfg = hub.Config({ scanExternalDirs: false, timeFallback: 'off', bareToolsPrompt: 'extra {{literal}}', bareIncludePersona: true, bareInjectionPlugins: ['dsh-status-card'] })
        await mount(fresh, { inject: hub.inject, apply: owner => hub.apply(owner, cfg) })
        fresh.systemPrompt.section({ name: 'status-card', text: 'synthetic allowed card', order: 51 })
        fresh.systemPrompt.section({ name: 'other:test', text: 'synthetic unrelated prompt', order: 52 })
        const url = '/api/persona-hub/bare-injection'
        assert.ok(routes.has(url), 'fresh rc.5 Host did not register injection API')
        let body
        const res = { setHeader() {}, end: json => { body = JSON.parse(json) } }
        await routes.get(url)({ method: 'GET', url }, res)
        assert.equal(res.statusCode, 200)
        assert.equal(body.persona, true)
        assert.ok(body.available.some(item => item.id === 'dsh-status-card' && item.supported))
        for (const mode of ['limited', 'ptc', 'ops-ptc']) {
          const key = {}, scope = createScope(fresh, key)
          try {
            const row = hub.buildBareToolsPresetDefinition(process.platform, mode, true).plugins.find(p => p.id === 'persona')
            await mount(scope.ctx, await import(row.name), row.config)
            const text = renderPrompt(await fresh.systemPrompt.assemble({ scope: key }))
            assert.ok(text.includes('hajimi-persona') && text.includes('extra {{literal}}') && text.includes('synthetic allowed card'))
            assert.ok(!text.includes('synthetic unrelated prompt'))
          } finally { await scope.dispose() }
        }
        console.log('PASS fresh rc.5 hub: GET injection API = 200; configured persona, extra and selected section in all three scopes')
      } finally { await fresh.fiber.dispose() }
    }
    assert.equal(modelToolCalls, 0)
    console.log('PASS ordinary sibling unchanged. No provider requests or tool dispatch.')
  } finally {
    try { for (const off of cleanups.reverse()) await off(); await ctx.fiber.dispose() }
    finally {
      globalThis[selectionKey].delete(ctx.root)
      process.chdir(cwd)
      // Only our exact mkdtemp result, never any path from a deployment setting.
      fs.rmSync(scratch, { recursive: true, force: true })
    }
  }
}
main().catch(err => { console.error(err); process.exitCode = 1 })
