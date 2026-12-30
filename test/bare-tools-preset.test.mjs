import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { Readable } from 'node:stream'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { parseEntryYaml } from '@deepseek-ai/cordis-plugin-include'
import { createScope } from '@deepseek-ai/dsh-scope'
import { SessionStore } from '@deepseek-ai/dsh-session-store'
import { renderContextSnapshot, renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import { memorySession, mountPrompt } from './prompt-service.mjs'
import {
  BARE_TOOLS_PRESET_ID,
  Config,
  apply,
  buildBareToolsPresetDefinition,
} from '../lib/index.js'
import * as bareToolsPersona from '../lib/bare-tools-persona.js'

const sessionA = 'session-bare-a'
const sessionB = 'session-bare-b'

test('the published Host and declaration imports are covered by peers, not just the dev SDK', async () => {
  const { default: ts } = await import('typescript')
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(pkg.engines.dsh, '>=0.4.0-rc.2')
  for (const [name, range] of Object.entries(pkg.peerDependencies)) {
    if (name.startsWith('@deepseek-ai/dsh-')) assert.equal(range, pkg.engines.dsh, name)
  }
  for (const [name, version] of Object.entries(pkg.devDependencies)) {
    if (name.startsWith('@deepseek-ai/dsh-')) assert.equal(version, '0.4.0-rc.2', name)
  }
  const files = ['.', './bare-tools-persona', './client'].flatMap(entry => Object.values(pkg.exports[entry]))
  for (const file of [...files, './lib/bare-limited.js']) {
    const source = readFileSync(new URL('../' + file, import.meta.url), 'utf8')
    for (const { fileName } of ts.preProcessFile(source).importedFiles) {
      if (!fileName.startsWith('@deepseek-ai/')) continue
      const id = fileName.split('/').slice(0, 2).join('/')
      assert.ok(pkg.peerDependencies[id], `${file}: missing peer ${id}`)
    }
  }
})

async function createHost(t, raw = {}, manager) {
  const ctx = new Context()
  const routes = new Map()
  const promptFiber = await mountPrompt(ctx)
  await ctx.plugin(SessionStore).await()
  for (const id of [sessionA, sessionB]) memorySession(ctx, id)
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
    const session = ctx.sessions.get(id)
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
  assert.equal(winDef.name, '裸模 · 工具模式')
  assert.ok(winDef.plugins.some(row => row.name.endsWith('/bare-limited.js')))
  const def = buildBareToolsPresetDefinition('win32', 'ptc')
  assert.equal(def.id, 'bare-ptc')
  assert.equal(def.name, '裸模 · PTC 模式')
  assert.deepEqual(def.plugins.filter(row => row.id.startsWith('tool-registry')).map(row => row.name), ['@deepseek-ai/dsh-tool-registry-ptc'])
  assert.equal(def.plugins.find(row => row.id === 'persona').config.complete, false)
  assert.throws(() => buildBareToolsPresetDefinition('win32', 'ops-ptc'), /Unknown bare mode/)
  assert.doesNotMatch(JSON.stringify([winDef, def]), /dsh-ops|ops_|tool-executor/)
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
  assert.ok(!names.has('@deepseek-ai/dsh-tool-registry-ptc'))
  assert.ok(names.has('@deepseek-ai/dsh-tool-cordis'))
})

test('both modes follow RC1 Web preset rows, including nested groups and profile gates', () => {
  for (const platform of ['win32', 'linux', 'darwin']) {
    for (const mode of ['limited', 'ptc']) {
      const { plugins } = buildBareToolsPresetDefinition(platform, mode)
      const id = mode === 'limited' ? 'cordis' : 'ptc'
      const url = import.meta.resolve(`@deepseek-ai/dsh-web-app/presets/${id}.patch.yml`)
      const original = parseEntryYaml(readFileSync(new URL(url), 'utf8'))[0].insert[0].config.plugins
      const unchanged = rows => rows.filter(row => !['persona', 'tool-bash', 'tool-pwsh', 'tool-registry-limited'].includes(row.id))
      assert.deepEqual(unchanged(plugins), unchanged(original))
      assert.doesNotMatch(JSON.stringify(plugins), /You are a coding agent|help the user customize/)
      const active = plugins.filter(row => !row.disabled).map(row => row.name)
      assert.equal(active.includes('@deepseek-ai/dsh-tool-cordis'), mode === 'limited')
      assert.equal(active.includes('@deepseek-ai/dsh-tool-document'), mode === 'ptc')
      assert.deepEqual(active.filter(name => /dsh-tool-(bash|pwsh)$/.test(name)), [
        platform === 'win32' ? '@deepseek-ai/dsh-tool-pwsh' : '@deepseek-ai/dsh-tool-bash',
      ])
    }
  }
})

test('only tool and PTC modes register and unrelated plugin changes do not replace either', async t => {
  const h = await createHost(t, {}, { listPlugins: async () => [{ moduleName: 'dsh-ops', enabled: true, fiberPhase: 'active' }] })
  const before = new Map(h.registeredPresets)
  assert.deepEqual([...before.keys()].sort(), ['bare-ptc', 'bare-tools'])
  h.ctx.emit('plugin-manager/changed')
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual([...h.registeredPresets.keys()].sort(), ['bare-ptc', 'bare-tools'])
  for (const [id, def] of before) assert.equal(h.registeredPresets.get(id), def)
  assert.equal(h.unregisterCalls(), 0)
})

test('limited persona filters system sections, inherits runtime context, and supports live custom prompt', async t => {
  const h = await createHost(t, { activePersona: 'hajimi-persona' })
  assert.ok(h.registeredPresets.has(BARE_TOOLS_PRESET_ID), 'bare-tools preset should be registered')

  const { agent: bareAgent } = await h.createAgentScope(sessionA, BARE_TOOLS_PRESET_ID)
  const { agent: stdAgent } = await h.createAgentScope(sessionB, 'standard')

  // Turn boundaries must not replace context providers on either agent.
  for (const agent of [bareAgent, stdAgent]) agent.session.append('turn/start', { turn: 1 })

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
  assert.equal(h.unregisterCalls(), 2, 'both registrations are retired')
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

test('choosing a registered contribution through the API retains only its existing section in both presets', async t => {
  const manager = { listPlugins: async () => ['dsh-status-card', 'unknown-package'].map(moduleName => ({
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
  const scopes = await Promise.all(['bare-tools', 'bare-ptc'].map(id => h.createAgentScope(sessionA, id)))
  const standard = await h.createAgentScope(sessionB, 'standard')
  async function sections({ agent }) {
    return (await h.ctx.systemPrompt.assemble({ scope: agent, agent })).sections.filter(s => s.text.trim()).map(s => s.name)
  }
  for (const scope of scopes) {
    const names = await sections(scope)
    assert.ok(names.includes('status-card'))
    assert.ok(!names.includes('unknown-package'))
  }
  assert.equal((await set([])).status, 200)
  for (const scope of scopes) assert.ok(!(await sections(scope)).includes('status-card'))
  assert.ok((await sections(standard)).includes('status-card'))
  assert.ok((await sections(standard)).includes('unknown-package'))
})

test('a previously selected missing extension may be retained or removed, but not newly added', async t => {
  const h = await createHost(t, { bareInjectionPlugins: ['previously-installed'] })
  const save = plugins => h.request('bare-injection', { method: 'POST', body: { persona: false, plugins } })
  assert.deepEqual((await h.request('bare-injection')).body.plugins, ['previously-installed'])
  assert.equal((await save(['previously-installed'])).status, 200)
  assert.equal((await save([])).status, 200)
  assert.equal((await save(['previously-installed'])).status, 400)
})
