import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { mountPrompt } from './prompt-service.mjs'
import { candidates as presetTools } from '../src/bare-selection.ts'
import { apply, Config } from '../lib/index.js'
import { defaultLimitedToolNames } from '../src/bare-tool-catalog.ts'

const bridge = Symbol.for('dsh-persona-hub.limitedToolSelection')
const target = 'bare-tools', source = 'cordis'
const deck = Array.from({ length: 140 }, (_, i) => `aaa_${i}`)
const windowsHost = process.platform === 'win32'
const shells = windowsHost ? ['pwsh', 'win_bash'] : ['bash']
const expectedDefaults = ['read', 'read_image', 'glob', 'grep', 'edit', 'write', 'apply_patch', ...shells, 'job_output',
  'cordis_inspect', 'skill', 'acp_cache', 'browser_tabs',
  'chatgpt_connectors_search', 'ffmpeg_probe', 'plugin_manager',
  'task_board_run', 'wait_agent']
// Tools dropped from the defaults stay selectable by hand but are never recommended.
const dropped = ['working_directory', 'render_ui', 'validate_dsh_ui']
const optIn = ['mcp__windows__click', 'list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource',
  'remote_list_hosts', 'squad_member_add', 'squads_list', 'custom_tool', 'pwsh_persistent',
  ...dropped, ...(windowsHost ? [] : ['win_bash'])]
// Register in reverse preference order; retired names must never be admitted.
const both = [...deck, ...expectedDefaults.slice().reverse(), ...optIn]

async function host(t, { selection = null, old = false, waitForAcquire, candidates = both, readDocument } = {}) {
  const root = new Context(), ownerEntry = {}, routes = new Map(), scopes = new Map()
  const agents = [source, target, 'standard'].map(id => ({ ctx: { preset: id } }))
  const definitions = new Map([
    [agents[0], ['ops_bash', 'private_creator', 'ops_private_creator']],
    [agents[1], ['ops_bash', 'private_target', 'ops_private_creator']],
  ])
  const add = (preset, names) => {
    const key = {}; scopes.set(preset, key); definitions.set(key, names)
    if (preset === target) presetTools.set(key, () => definitions.get(key))
  }
  add(source, [...candidates, 'only_creator', 'ops_bash', 'run_code', 'illegal name'])
  add(target, [...candidates, 'only_target', 'ops_bash', 'run_code', 'illegal name'])
  const opened = [], closed = []
  let stored = { activePersona: 'none', bareToolsPrompt: 'keep me', limitedToolSelection: selection }
  let config = Config(stored)
  const entryConfig = Object.fromEntries(Object.entries(config).map(([key, value]) => [key,
    typeof value?.get === 'function' ? { get: () => config[key].get() } : value]))
  root.provide('webServer', { getOrigin: () => '', register: route => {
    routes.set(route.path, route.handler); return () => routes.delete(route.path)
  } })
  root.provide('configEditor', { entries: () => [ownerEntry], async edit(entry, change) {
    assert.equal(entry, ownerEntry); const next = change(structuredClone(stored)); config = Config(next); stored = next
  } })
  root.provide('agents', { list: () => agents })
  root.provide('agentPresets', old ? {} : {
    readDocument,
    composedPreset: c => c.preset,
    async acquireScope(id) {
      assert.ok(id === source || id === target, 'must not query any other mode')
      await waitForAcquire?.()
      const key = scopes.get(id)
      if (!key) throw new Error('Missing preset')
      const lease = { key, async [Symbol.asyncDispose]() { closed.push(lease) } }
      opened.push(lease); return lease
    },
  })
  if (!old) root.provide('tools', { getAll: scope => {
    assert.ok(definitions.has(scope), 'must not read global or unrelated session tools')
    return definitions.get(scope).map(name => ({ name }))
  } })
  const prompt = await mountPrompt(root)
  const owner = root.plugin({ inject: ['systemPrompt', 'webServer'], apply(ctx) { ctx.fiber.entry = ownerEntry; apply(ctx, entryConfig) } })
  await owner.await()
  t.after(async () => { await owner.dispose(); await prompt.dispose() })
  const reader = globalThis[bridge].get(root)
  assert.equal(typeof reader, 'function')
  const path = '/api/persona-hub/tool-list'
  async function request(body, method = body === undefined ? 'GET' : 'POST') {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body) ?? '')]), {
      url: path, method, headers: { 'content-type': 'application/json' },
    })
    let value
    const res = { setHeader() {}, end: text => { value = JSON.parse(text) } }
    await routes.get(path)(req, res)
    return { status: res.statusCode, value }
  }
  return { root, request, reader, owner, opened, closed, scopes, definitions, agents, add, stored: () => stored }
}

test('Creator intersection, first-step readiness, curated defaults without catalog filler and cleanup', async t => {
  const h = await host(t)
  // Serial agent creation must make the bridge usable even if nobody opens the picker.
  await h.root.serial('agent/created', { agent: h.agents[1] })
  const first = h.reader()
  assert.deepEqual(first, expectedDefaults)
  const { status, value } = await h.request()
  assert.equal(status, 200)
  assert.deepEqual(Object.keys(value).sort(), ['names', 'ok', 'recommended', 'selected', 'sourceLabel'])
  assert.equal(value.selected, null); assert.deepEqual(first, value.recommended)
  assert.deepEqual(value.names, [...both].sort())
  assert.deepEqual((await h.request({ selected: optIn })).value.selected, optIn)
  assert.deepEqual(h.reader(), optIn)
  await h.owner.dispose()
  assert.equal(globalThis[bridge].has(h.root), false)
  assert.deepEqual(h.reader(), [])
  assert.equal(new Set(h.closed).size, h.opened.length)
  assert.equal(h.closed.length, h.opened.length, 'each lease must be released exactly once')
})

test('legacy selections discard retired tools without silently opting in to defaults', async t => {
  for (const selection of [['ops_bash', 'read'], ['ops_bash']]) {
    const h = await host(t, { selection })
    const expected = selection.slice(1)
    assert.deepEqual((await h.request()).value.selected, expected)
    assert.deepEqual(h.reader(), expected)
    assert.deepEqual(h.stored().limitedToolSelection, selection)
    assert.equal((await h.request({ selected: ['ops_bash'] })).status, 400)
  }
})

test('per-Agent Web choices require both preset declarations and honor disabled providers', async t => {
  const config = { [source]: { fetch: false }, [target]: {} }
  const h = await host(t, { candidates: [], readDocument: async id => ({
    content: JSON.stringify([{ name: '@deepseek-ai/dsh-tool-web', config: config[id] }]),
  }) })
  assert.deepEqual((await h.request()).value.names, ['web_search'])
  assert.deepEqual(h.reader(), ['web_search'])
  config[target].search = false
  assert.deepEqual((await h.request()).value.names, [])
})

test('full catalog restores the ordered 84 defaults; only the shell tools vary by Host', async t => {
  const windows = defaultLimitedToolNames('win32')
  assert.equal(windows.length, 84); assert.equal(new Set(windows).size, 84)
  assert.ok(!windows.includes('workflow'), 'DSH 0.4 removed workflow')
  assert.ok(!windows.some(name => name.startsWith('ops_')))
  assert.ok(windows.includes('pwsh') && windows.includes('win_bash')); assert.ok(!windows.includes('bash'))
  for (const name of dropped) assert.ok(!windows.includes(name), `${name} is no longer a default`)
  for (const platform of ['linux', 'darwin']) {
    assert.deepEqual(defaultLimitedToolNames(platform),
      windows.filter(n => n !== 'win_bash').map(n => n === 'pwsh' ? 'bash' : n))
  }
  const defaults = defaultLimitedToolNames(process.platform)
  const h = await host(t, { selection: [], candidates: [...defaults].reverse().concat(optIn) })
  assert.deepEqual((await h.request()).value.recommended, defaults)
  assert.deepEqual(h.reader(), [])
  await h.request({ selected: null })
  assert.deepEqual(h.reader(), defaults)
})

test('serialized, independent selection: 128 / none / automatic; invalid posts do not change state', async t => {
  const h = await host(t)
  const selected = [...deck.slice(0, 127), 'apply_patch']
  assert.deepEqual((await h.request({ selected })).value.selected, selected)
  assert.deepEqual(h.reader(), selected)
  assert.deepEqual(h.stored(), { activePersona: 'none', bareToolsPrompt: 'keep me', limitedToolSelection: selected })
  for (const bad of [{}, { selected: false }, { selected: ['read', 'read'] }, { selected: deck.slice(0, 129) },
    { selected: ['run_code'] }, { selected: [' read'] }, { selected: ['only_creator'] }, { selected: ['only_target'] },
    { selected: ['ops_private_creator'] }, { selected: ['not_in_creator'] }]) {
    assert.equal((await h.request(bad)).status, 400)
    assert.deepEqual(h.reader(), selected)
  }
  assert.deepEqual((await h.request({ selected: [] })).value.selected, []); assert.deepEqual(h.reader(), [])
  assert.equal((await h.request({ selected: null })).value.selected, null); assert.deepEqual(h.reader(), expectedDefaults)
  assert.equal((await h.request(undefined, 'DELETE')).status, 405)
})

test('tool withdrawal immediately closes admission while preserving saved selection; replace cold revisions', async t => {
  const h = await host(t, { selection: ['edit', 'read'] })
  await h.reader.ready()
  assert.deepEqual(h.reader(), ['edit', 'read'])
  h.definitions.set(h.scopes.get(source), ['read'])
  h.root.emit('tools/change')
  assert.deepEqual(h.reader(), ['read'])
  const { value } = await h.request()
  assert.deepEqual(value.selected, ['edit', 'read']); assert.ok(!value.names.includes('edit'))
  h.add(source, ['edit']); h.add(target, ['edit'])
  await h.reader.ready(); assert.deepEqual(h.reader(), ['edit'])
  h.scopes.delete(target); await h.reader.ready(); assert.deepEqual(h.reader(), [])
  h.scopes.delete(source); assert.equal((await h.request({ selected: [] })).status, 200)
})

test('hosts without scoped discovery fail closed, including automatic mode', async t => {
  const h = await host(t, { old: true })
  const { value } = await h.request(); assert.deepEqual(value.names, []); assert.deepEqual(value.recommended, [])
  assert.deepEqual(h.reader(), [])
  assert.equal((await h.request({ selected: ['read'] })).status, 400)
  assert.deepEqual((await h.request({ selected: [] })).value.selected, [])
  assert.equal((await h.request({ selected: null })).value.selected, null)
})

test('pending acquisition never blocks host apply or resurrects the reader after unload', async t => {
  let resume
  const gate = new Promise(resolve => { resume = resolve })
  const h = await host(t, { waitForAcquire: () => gate })
  assert.deepEqual(h.reader(), [])
  const settling = h.reader.ready()
  await h.owner.dispose()
  resume(); await settling
  assert.equal(globalThis[bridge].has(h.root), false)
  assert.deepEqual(h.reader(), [])
  assert.equal(h.closed.length, h.opened.length)
  assert.equal(h.opened.length, 2)
})
