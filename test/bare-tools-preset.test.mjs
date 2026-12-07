import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { Readable } from 'node:stream'
import test from 'node:test'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { SystemPrompt, renderContextSnapshot, renderPrompt } from '@deepseek-ai/dsh-system-prompt'

const requireFromHere = createRequire(import.meta.url)
const requireFromSystemPrompt = createRequire(requireFromHere.resolve('@deepseek-ai/dsh-system-prompt'))
const { createScope } = await import(pathToFileURL(requireFromSystemPrompt.resolve('@deepseek-ai/dsh-scope')).href)
import {
  BARE_TOOLS_PRESET_ID,
  Config,
  apply,
  buildBareToolsPresetDefinition,
} from '../lib/index.js'
import * as bareToolsPersona from '../lib/bare-tools-persona.js'

const sessionA = 'session-bare-a'
const sessionB = 'session-bare-b'

const makeSession = (id, time = Date.now()) => ({
  id,
  header: { createdAt: time },
  snapshotEvents: () => [],
})

async function createHost(t, raw = {}, manager) {
  const ctx = new Context()
  const routes = new Map()
  const sessions = new Map([
    [sessionA, makeSession(sessionA)],
    [sessionB, makeSession(sessionB)],
  ])
  const profileEntry = { options: { id: 'persona-hub' } }
  let stored = { scanExternalDirs: false, timeFallback: 'off', ...raw }
  let resolved = Config(stored)
  const live = Object.fromEntries(Object.entries(resolved).map(([key, value]) => [
    key,
    typeof value?.get === 'function' ? { get: () => resolved[key].get() } : value,
  ]))
  let queue = Promise.resolve()
  let changes = 0

  const registeredPresets = new Map()
  let unregisterCalls = 0
  const agentPresetMap = new WeakMap()
  const sessionPresetMap = new Map([[sessionA, BARE_TOOLS_PRESET_ID], [sessionB, 'standard']])
  const agents = new Map()

  ctx.provide('webServer', {
    getOrigin: () => '',
    register(route) {
      routes.set(route.path, route.handler)
      return () => routes.delete(route.path)
    },
  })
  ctx.provide('sessions', {
    get: id => sessions.get(id),
    list: () => [...sessions.values()],
  })
  ctx.provide('agents', {
    get: id => agents.get(id),
    list: () => [...agents.values()],
  })
  if (manager) ctx.provide('pluginManager', manager)
  ctx.provide('agentPresets', {
    async register(definition) {
      registeredPresets.set(definition.id, definition)
      return async () => {
        unregisterCalls++
        registeredPresets.delete(definition.id)
      }
    },
    composedPreset(agentCtx) {
      return agentPresetMap.get(agentCtx)
    },
    presetForSession(session) {
      return sessionPresetMap.get(session.id) ?? null
    },
  })
  ctx.provide('configEditor', {
    entries: () => [profileEntry],
    edit(entry, change) {
      assert.equal(entry, profileEntry)
      const op = queue.then(async () => {
        const next = change(structuredClone(stored))
        const validated = Config(next)
        resolved = validated
        stored = next
      })
      queue = op.catch(() => {})
      return op
    },
  })

  const promptFiber = ctx.plugin(SystemPrompt)
  await promptFiber.await()

  // Simulate global tool schemas, global tool guidance section, and global required + optional contexts.
  ctx.systemPrompt.section({
    name: 'tool:global-guide',
    order: 1000,
    text: 'Global tool usage guidelines that must not leak into bare-tools.',
  })
  ctx.systemPrompt.context({
    name: 'global:required-cwd',
    order: 100,
    required: true,
    text: 'Working directory: /workspace',
  })
  ctx.systemPrompt.context({
    name: 'global:optional-env',
    order: 110,
    text: 'Optional environment info',
  })
  ctx.systemPrompt.tools(() => ({
    schemas: [
      { name: 'read_image', description: 'Read an image', parameters: { type: 'object', properties: {} } },
      { name: 'codex_image_generate', description: 'Generate image', parameters: { type: 'object', properties: {} } },
    ],
  }))

  const loaderFiber = ctx.plugin({
    inject: ['systemPrompt', 'webServer'],
    apply(owner) {
      owner.fiber.entry = profileEntry
      apply(owner, live)
    },
  })
  await loaderFiber.await()
  // Allow async presets.register() promise microtasks to settle.
  await new Promise(resolve => setImmediate(resolve))

  const off = ctx.on('system-prompt/change', () => changes++)
  t.after(async () => {
    off()
    await loaderFiber.dispose()
    await promptFiber.dispose()
  })

  async function request(path, { method = 'GET', body } = {}) {
    const data = body === undefined ? '' : JSON.stringify(body)
    const req = Object.assign(Readable.from([Buffer.from(data)]), {
      method,
      url: `/api/persona-hub/${path}`,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    })
    let result
    const res = { setHeader() {}, end: value => { result = JSON.parse(value) } }
    const handler = routes.get(new URL(req.url, 'http://localhost').pathname)
    assert.ok(handler, `${method} ${path} is registered`)
    await handler(req, res)
    return { status: res.statusCode, body: result }
  }

  async function createAgentScope(id, presetId) {
    const session = sessions.get(id)
    const agent = { id, session, ctx: null }
    const scope = createScope(ctx, agent)
    agent.ctx = scope.ctx
    agentPresetMap.set(scope.ctx, presetId)
    agents.set(id, agent)
    t.after(() => scope.dispose())
    const persona = registeredPresets.get(presetId)?.plugins.find(row => row.id === 'persona')
    if (persona) {
      const personaFiber = scope.ctx.plugin(bareToolsPersona, persona.config)
      await personaFiber.await()
      t.after(() => personaFiber.dispose())
    }
    return { agent, scope }
  }

  return {
    ctx,
    registeredPresets,
    unregisterCalls: () => unregisterCalls,
    changes: () => changes,
    request,
    createAgentScope,
    loaderFiber,
    config: () => stored,
  }
}

test('buildBareToolsPresetDefinition builds a pure serializable preset with core tools and bare-tools-persona', () => {
  const winDef = buildBareToolsPresetDefinition('win32')
  assert.equal(winDef.id, BARE_TOOLS_PRESET_ID)
  assert.equal(winDef.name, '裸模 · 工具清单（最多 128）')
  assert.ok(winDef.plugins.some(row => row.name.endsWith('/bare-limited.js')))
  for (const [mode, id] of [['ptc', 'bare-ptc'], ['ops-ptc', 'bare-ops-ptc']]) {
    const def = buildBareToolsPresetDefinition('win32', mode, mode === 'ops-ptc')
    assert.equal(def.id, id)
    assert.deepEqual(def.plugins.filter(row => row.id.startsWith('tool-executor')).map(row => row.name), ['@deepseek-ai/dsh-tool-executor-ptc'])
    assert.equal(def.plugins.find(row => row.id === 'persona').config.complete, false)
    assert.equal(def.plugins.find(row => row.name === 'dsh-ops/integration')?.config.required, mode === 'ops-ptc' ? true : undefined)
  }
  assert.doesNotThrow(() => JSON.stringify(winDef))

  const personaRow = winDef.plugins.find(p => p.id === 'persona')
  assert.ok(personaRow)
  assert.ok(personaRow.name.startsWith('file://'))
  assert.ok(existsSync(fileURLToPath(personaRow.name)), 'built lib/bare-tools-persona.js must exist')
  assert.equal(personaRow.config.complete, false)

  const names = new Set(winDef.plugins.map(p => p.name))
  assert.ok(names.has('@deepseek-ai/dsh-tool-fs'))
  assert.ok(names.has('@deepseek-ai/dsh-tool-fs-search'))
  assert.ok(names.has('@deepseek-ai/dsh-tool-web'))
  assert.ok(!names.has('@deepseek-ai/dsh-tool-executor-ptc'))
  assert.ok(names.has('@deepseek-ai/dsh-tool-cordis'))
  assert.ok(!names.has('dsh-ops/integration'), 'limited works without OPS')
})

test('each transport mounts the development providers and exactly its Host shell', () => {
  for (const platform of ['win32', 'linux', 'darwin']) {
    for (const mode of ['limited', 'ptc', 'ops-ptc']) {
      const { plugins } = buildBareToolsPresetDefinition(platform, mode, mode === 'ops-ptc')
      assert.deepEqual(plugins.filter(row => ['agent-instructions', 'time-context'].includes(row.id)), [
        { id: 'agent-instructions', name: '@deepseek-ai/dsh-agent-instructions', config: { maxBytes: 65536 } },
        { id: 'time-context', name: '@deepseek-ai/dsh-time-context' },
      ])
      const active = plugins.filter(row => !row.disabled).map(row => row.name)
      for (const module of ['dsh-tool-fs', 'dsh-tool-fs-search', 'dsh-tool-skill', 'dsh-skill-filesystem',
        'dsh-plugin-manager/tools', 'dsh-tool-cordis', 'dsh-tool-jobs']) {
        assert.ok(active.includes('@deepseek-ai/' + module), [mode, platform, module].join(':'))
      }
      assert.deepEqual(active.filter(name => /dsh-tool-(bash|pwsh)$/.test(name)), [
        platform === 'win32' ? '@deepseek-ai/dsh-tool-pwsh' : '@deepseek-ai/dsh-tool-bash',
      ])
    }
  }
})

test('OPS activation controls only the optional OPS integration; official PTC stays independently mounted', async t => {
  let active = true
  const h = await createHost(t, {}, { listPlugins: async () => [{ moduleName: 'dsh-ops', enabled: active, fiberPhase: active ? 'active' : null }] })
  assert.deepEqual([...h.registeredPresets.keys()].sort(), ['bare-ops-ptc', 'bare-ptc', 'bare-tools'])
  const official = h.registeredPresets.get('bare-ptc')
  active = false
  h.ctx.emit('plugin-manager/changed')
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual([...h.registeredPresets.keys()].sort(), ['bare-ptc', 'bare-tools'])
  assert.equal(h.registeredPresets.get('bare-ptc'), official)
  assert.ok(!h.registeredPresets.get('bare-tools').plugins.some(p => p.name === 'dsh-ops/integration'))
  active = true
  h.ctx.emit('plugin-manager/changed')
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(h.registeredPresets.has('bare-ops-ptc'))
})

test('limited persona filters system sections, inherits runtime context, and supports live custom prompt', async t => {
  const h = await createHost(t, { activePersona: 'hajimi-persona' })
  assert.ok(h.registeredPresets.has(BARE_TOOLS_PRESET_ID), 'bare-tools preset should be registered')

  const { agent: bareAgent } = await h.createAgentScope(sessionA, BARE_TOOLS_PRESET_ID)
  const { agent: stdAgent } = await h.createAgentScope(sessionB, 'standard')

  // Turn boundaries must not replace context providers on either agent.
  h.ctx.emit('session/event', { id: sessionA }, { type: 'turn/start' })
  h.ctx.emit('session/event', { id: sessionB }, { type: 'turn/start' })

  const bareSignal = new AbortController().signal
  const bareAssembly = await h.ctx.systemPrompt.assemble({ scope: bareAgent, agent: bareAgent, signal: bareSignal })
  assert.equal(renderPrompt(bareAssembly), '', 'empty custom prompt must produce zero system prompt')
  assert.match(renderContextSnapshot(bareAssembly), /Working directory/)
  assert.deepEqual(
    bareAssembly.tools.map(tool => tool.name),
    ['codex_image_generate', 'read_image'],
    'all tools must remain injected and intact',
  )

  // Non-bare-tools standard agent must remain completely unaffected.
  const stdAssembly = await h.ctx.systemPrompt.assemble({ scope: stdAgent, agent: stdAgent })
  assert.match(renderPrompt(stdAssembly), /DeepSeek Harness/, 'standard agent keeps harness identity')
  assert.match(renderPrompt(stdAssembly), /哈基米/, 'standard agent keeps active persona prompt')
  assert.match(renderContextSnapshot(stdAssembly), /Working directory/, 'standard agent keeps global required context')
  assert.deepEqual(bareAssembly.contexts, stdAssembly.contexts, 'bare context values and required flags follow the Host')

  // Check status endpoint reports preset and prompt state.
  const statusA = await h.request(`status?sessionId=${sessionA}`)
  assert.equal(statusA.status, 200)
  assert.equal(statusA.body.sessionPreset, BARE_TOOLS_PRESET_ID)
  assert.equal(statusA.body.bareToolsPresetRegistered, true)
  assert.equal(statusA.body.sessionBareToolsPrompt, null)
  assert.equal(statusA.body.effectiveBareToolsPrompt, '')

  // Update global custom prompt (including literal {{mustache}} which must not throw).
  const changesBefore = h.changes()
  const globalUpdate = await h.request('switch', {
    method: 'POST',
    body: { bareToolsPrompt: 'You are a custom {{literal}} assistant.' },
  })
  assert.equal(globalUpdate.status, 200)
  assert.equal(globalUpdate.body.settings.bareToolsPrompt, 'You are a custom {{literal}} assistant.')
  assert.ok(h.changes() > changesBefore)

  const bareAfterGlobal = await h.ctx.systemPrompt.assemble({ scope: bareAgent, agent: bareAgent, signal: bareSignal })
  assert.equal(renderPrompt(bareAfterGlobal), 'You are a custom {{literal}} assistant.')
  assert.deepEqual(bareAfterGlobal.tools.map(tool => tool.name), ['codex_image_generate', 'read_image'])

  // Set per-session override for sessionA.
  const sessionUpdate = await h.request('bare-tools-prompt', {
    method: 'POST',
    body: { sessionId: sessionA, prompt: 'Session A only prompt' },
  })
  assert.equal(sessionUpdate.status, 200)
  assert.equal(sessionUpdate.body.sessionBareToolsPrompt, 'Session A only prompt')
  assert.equal(sessionUpdate.body.effectiveBareToolsPrompt, 'Session A only prompt')

  const bareAfterSession = await h.ctx.systemPrompt.assemble({ scope: bareAgent, agent: bareAgent, signal: bareSignal })
  assert.equal(renderPrompt(bareAfterSession), 'Session A only prompt')

  // Explicit empty string override forces pure bare on sessionA even while global default is non-empty.
  const clearSession = await h.request('bare-tools-prompt', {
    method: 'POST',
    body: { sessionId: sessionA, prompt: '' },
  })
  assert.equal(clearSession.status, 200)
  assert.equal(clearSession.body.sessionBareToolsPrompt, '')
  assert.equal(clearSession.body.effectiveBareToolsPrompt, '')
  const bareCleared = await h.ctx.systemPrompt.assemble({ scope: bareAgent, agent: bareAgent, signal: bareSignal })
  assert.equal(renderPrompt(bareCleared), '')

  // Passing null removes override and restores following global default.
  const followDefault = await h.request('bare-tools-prompt', {
    method: 'POST',
    body: { sessionId: sessionA, prompt: null },
  })
  assert.equal(followDefault.status, 200)
  assert.equal(followDefault.body.sessionBareToolsPrompt, null)
  assert.equal(followDefault.body.effectiveBareToolsPrompt, 'You are a custom {{literal}} assistant.')
  const bareFollowed = await h.ctx.systemPrompt.assemble({ scope: bareAgent, agent: bareAgent, signal: bareSignal })
  assert.equal(renderPrompt(bareFollowed), 'You are a custom {{literal}} assistant.')

  // Validation checks.
  const badGlobal = await h.request('switch', { method: 'POST', body: { bareToolsPrompt: 123 } })
  assert.equal(badGlobal.status, 400)
  const badSessionPrompt = await h.request('bare-tools-prompt', {
    method: 'POST',
    body: { sessionId: sessionA, prompt: 456 },
  })
  assert.equal(badSessionPrompt.status, 400)
  const missingSession = await h.request('bare-tools-prompt', {
    method: 'POST',
    body: { sessionId: 'session-does-not-exist', prompt: 'hi' },
  })
  assert.equal(missingSession.status, 404)

  // Disposal unregisters the preset cleanly.
  await h.loaderFiber.dispose()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.unregisterCalls(), 2, 'without OPS exactly the limited and official PTC registrations are retired')
  assert.equal(h.registeredPresets.has(BARE_TOOLS_PRESET_ID), false)
})

test('bare injection choices persist independently and resolve the effective persona on each assembly', async t => {
  const h = await createHost(t, { activePersona: 'hajimi-persona', bareToolsPrompt: 'EXTRA {{literal}}' })
  const { agent } = await h.createAgentScope(sessionA, BARE_TOOLS_PRESET_ID)
  const ctx = { scope: agent, agent, signal: new AbortController().signal }
  const text = async () => renderPrompt(await h.ctx.systemPrompt.assemble(ctx))
  const save = (persona, plugins = []) => h.request('bare-injection', { method: 'POST', body: { persona, plugins } })
  const read = () => h.request('bare-injection')
  const defaults = await read()
  assert.equal(defaults.status, 200)
  assert.equal(defaults.body.persona, false)
  assert.deepEqual(defaults.body.plugins, [])
  assert.equal(await text(), 'EXTRA {{literal}}')
  assert.equal((await save(true)).status, 200)
  assert.equal(h.config().bareIncludePersona, true)
  assert.equal((await read()).body.persona, true)
  assert.match(await text(), /哈基米/)
  const bind = personaId => h.request('session', { method: 'POST', body: { sessionId: sessionA, personaId } })
  assert.equal((await bind('xiaoke-persona')).status, 200)
  const updated = await text()
  assert.match(updated, /小克/)
  assert.ok(!updated.includes('hajimi-persona'))
  assert.ok(updated.endsWith('EXTRA {{literal}}'))
  assert.equal((await bind('none')).status, 200)
  assert.equal(await text(), 'EXTRA {{literal}}')
  assert.equal((await bind(null)).status, 200)
  assert.match(await text(), /哈基米/)
  for (const [persona, plugins] of [[null, []], [true, ['unknown-package']], [true, ['a', 'a']], [false, {}]]) {
    assert.equal((await save(persona, plugins)).status, 400)
  }
  assert.equal((await read()).body.persona, true, 'invalid writes are atomic')
  assert.equal((await save(false)).status, 200)
  assert.equal(await text(), 'EXTRA {{literal}}')
})

test('choosing a registered contribution through the API retains only its existing section in all three presets', async t => {
  const manager = { listPlugins: async () => ['dsh-ops', 'dsh-status-card', 'unknown-package'].map(moduleName => ({
    moduleName, displayName: moduleName, enabled: true, fiberPhase: 'active',
  })) }
  const h = await createHost(t, {}, manager)
  h.ctx.systemPrompt.section({ name: 'status-card', text: 'card sentinel', order: 48 })
  h.ctx.systemPrompt.section({ name: 'unknown-package', text: 'unadapted sentinel', order: 49 })
  const get = () => h.request('bare-injection')
  const set = plugins => h.request('bare-injection', { method: 'POST', body: { persona: false, plugins } })
  assert.ok((await get()).body.available.find(p => p.id === 'dsh-status-card')?.supported)
  assert.equal((await set(['unknown-package'])).status, 400)
  assert.equal((await set(['dsh-status-card'])).status, 200)
  const scopes = await Promise.all(['bare-tools', 'bare-ptc', 'bare-ops-ptc', 'standard'].map(id => h.createAgentScope(sessionA, id)))
  async function sections({ agent }) {
    return (await h.ctx.systemPrompt.assemble({ scope: agent, agent })).sections.map(s => s.name)
  }
  for (const scope of scopes.slice(0, 3)) {
    const names = await sections(scope)
    assert.ok(names.includes('status-card'))
    assert.ok(!names.includes('unknown-package'))
  }
  assert.equal((await set([])).status, 200)
  for (const scope of scopes.slice(0, 3)) assert.ok(!(await sections(scope)).includes('status-card'))
  assert.ok((await sections(scopes[3])).includes('status-card'))
  assert.ok((await sections(scopes[3])).includes('unknown-package'))
})

test('a previously selected missing extension may be retained or removed, but not newly added', async t => {
  const h = await createHost(t, { bareInjectionPlugins: ['previously-installed'] })
  const save = plugins => h.request('bare-injection', { method: 'POST', body: { persona: false, plugins } })
  assert.deepEqual((await h.request('bare-injection')).body.plugins, ['previously-installed'])
  assert.equal((await save(['previously-installed'])).status, 200)
  assert.equal((await save([])).status, 200)
  assert.equal((await save(['previously-installed'])).status, 400)
})
