import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { projectToolUpdates, createDeveloperMessage } from '@deepseek-ai/dsh-llm'
import { createScope, scopeOf, scopeTarget } from '@deepseek-ai/dsh-scope'
import { SessionStore } from '@deepseek-ai/dsh-session-store'
import * as native from '@deepseek-ai/dsh-tool-registry-native'
import * as ptc from '@deepseek-ai/dsh-tool-registry-ptc'
import { ToolsService } from '@deepseek-ai/dsh-tools'
import { AgentToolRegistry, ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import * as limited from '../lib/bare-limited.js'
import { memorySession, mountPrompt } from './prompt-service.mjs'

// Resolve the exact same scope registry as the local RC1 test SDK. Acceptance
// against a packaged Desktop host is separate (scripts/verify-bare-runtime.cjs).
delete process.env.DSH_INSTALL_DIR

async function host(t) {
  const ctx = new Context()
  const live = new Map()
  const llm = {} // Used solely as Cordis's waterfall receiver: no adapter or stream is created.
  ctx.provide('llm', llm)
  ctx.provide('agents', { get: id => live.get(id) })
  ctx.provide('ptcRuntime', { language: 'typescript', programFormat: 'function-body' })
  const prompt = await mountPrompt(ctx)
  await ctx.plugin(SessionStore).await()
  const tools = ctx.plugin(ToolsService)
  await tools.await()
  await ctx.plugin(native).await()
  const preset = createScope(ctx, {})
  const plugin = preset.ctx.plugin(limited)
  await plugin.await()
  const scopes = []
  let history = { tools: [], updates: [] }
  async function agent(id, parent) {
    const a = { id, session: { id, toolHistory: () => history } }
    const scope = createScope(ctx, a, parent && { parent })
    scopes.push(scope)
    await scope.ctx.plugin({ inject: ['tools', 'systemPrompt', 'ptcRuntime'], apply(owner) { a.ctx = owner } }).await()
    live.set(id, a)
    return a
  }
  const bare = await agent('bare', scopeOf(preset.ctx))
  const other = await agent('standard')
  const sdk = await agent('sdk')
  await sdk.ctx.plugin(ptc).await()
  const signal = new AbortController().signal
  const called = []
  const dynamic = new AgentToolRegistry()
  ctx.tools.include(dynamic)
  function register(name, owner = ctx.tools) {
    return owner.register({ name, description: `Use ${name}`, parameters: { type: 'object', properties: {} },
      execute: async () => { called.push(name); return name },
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    })
  }
  const bridge = globalThis[limited.LIMITED_TOOL_SELECTION] ??= new WeakMap()
  function reader(fn) { bridge.set(ctx, fn) }
  async function step(a = bare) {
    const toolStep = ToolStep.capture(ctx.tools, a)
    const assembly = await ctx.systemPrompt.assemble({ scope: a, agent: a, toolStep })
    return { toolStep, assembly, names: assembly.tools.map(x => x.name) }
  }
  function verify(request, id = 'bare') {
    // Exercise the same Cordis event dispatch as LlmRuntime, stopping at a local sentinel.
    return ctx.waterfall(llm, 'llm/stream', Object.freeze({ ...request, sessionId: id }), () => 'ok')
  }
  async function call(a, name, toolStep) {
    const { results } = await ctx.tools.execute({ agent: a, toolStep, signal, calls: [
      { type: 'tool-call', id: `call-${name}`, name, arguments: '{}' },
    ] })
    return results[0].result
  }
  t.after(async () => {
    bridge.delete(ctx)
    for (const scope of scopes) await scope.dispose()
    await preset.dispose(); await tools.dispose(); await prompt.dispose()
  })
  return { ctx, bare, other, sdk, dynamic, signal, register, step, call, called, reader, verify,
    preStep: async previous => {
      history = previous
      return ctx.waterfall(scopeTarget(bare, bare), 'agent/pre-step', { agent: bare }, async () => ({ kind: 'enter', messages: [] }))
    },
  }
}

test('missing bridge, explicit empty and reader failure expose and execute nothing', async t => {
  const h = await host(t)
  h.register('one')
  for (const read of [undefined, () => [], () => { throw Error('cold catalog') }]) {
    if (read) h.reader(read)
    const step = await h.step()
    assert.deepEqual(step.names, [])
    assert.equal((await h.call(h.bare, 'one', step.toolStep)).isError, true)
    assert.equal(h.verify({ tools: [] }), 'ok')
  }
  assert.deepEqual(h.called, [])
})

test('128 unique native schemas by preference, not registry order; the 129th cannot run', async t => {
  const h = await host(t)
  const names = Array.from({ length: 129 }, (_, i) => `t${i}`)
  for (const name of names) h.register(name)
  const preference = [...names].reverse()
  h.reader(() => ['missing', 'run_code', preference[0], ...preference])
  const s = await h.step()
  assert.equal(s.names.length, 128)
  assert.deepEqual(new Set(s.names), new Set(preference.slice(0, 128)))
  assert.equal(h.verify({ tools: s.assembly.tools }), 'ok')
  assert.equal((await h.call(h.bare, 't128', s.toolStep)).value, 't128')
  assert.equal((await h.call(h.bare, 't0', s.toolStep)).isError, true)
  assert.equal((await h.call(h.other, 't0', (await h.step(h.other)).toolStep)).value, 't0')
  h.reader(() => names.slice(0, 128))
  assert.equal((await h.step()).names.length, 128)
})

test('admission, dynamic registration, revocation and dispatch stay scoped to the step', async t => {
  const h = await host(t)
  const removeOld = h.register('old')
  h.register('disabled', h.dynamic)
  h.register('agent_local', h.bare.ctx.tools)
  h.register('denied_by_host')
  h.bare.ctx.tools.guard(({ name }) => name === 'denied_by_host' ? 'Host denied' : undefined)
  let selected = ['old', 'disabled', 'new', 'denied_by_host']
  h.reader(() => selected)
  const before = await h.step()
  assert.deepEqual(new Set(before.names), new Set(['old', 'denied_by_host']))
  h.register('new')
  assert.equal((await h.call(h.bare, 'new', before.toolStep)).isError, true)
  assert.equal((await h.call(h.bare, 'disabled', before.toolStep)).isError, true)
  assert.equal((await h.call(h.bare, 'denied_by_host', before.toolStep)).isError, true)
  selected = ['old', 'agent_local', 'new']
  assert.equal((await h.call(h.bare, 'agent_local', before.toolStep)).isError, true)
  await removeOld()
  h.register('old') // Same name, new registration: cannot inherit old step admission.
  assert.equal((await h.call(h.bare, 'old', before.toolStep)).isError, true)
  const after = await h.step()
  assert.deepEqual(new Set(after.names), new Set(['agent_local', 'new', 'old']))
  assert.equal((await h.call(h.bare, 'agent_local', after.toolStep)).value, 'agent_local')
  selected = []
  assert.throws(() => h.verify({ tools: after.assembly.tools }), /请求发送前/)
  assert.equal((await h.call(h.bare, 'new', after.toolStep)).isError, true)
  assert.deepEqual(h.called, ['agent_local'])
})

test('only a host-disclosed plan exit gets a reserved slot, never a 129th tool', async t => {
  const h = await host(t)
  const names = Array.from({ length: 128 }, (_, i) => `tool_${i}`)
  for (const name of names) h.register(name)
  h.reader(() => names)
  h.register('exit_plan_mode', h.dynamic)
  assert.equal((await h.step()).names.includes('exit_plan_mode'), false)
  h.dynamic.set(h.bare, ['exit_plan_mode'])
  const s = await h.step()
  assert.equal(s.names.length, 128)
  assert.ok(s.names.includes('exit_plan_mode') && !s.names.includes(names.at(-1)))
  assert.equal((await h.call(h.bare, names.at(-1), s.toolStep)).isError, true)
  assert.ok(!(await h.step(h.other)).names.includes('exit_plan_mode'))
})

test('final request guard catches independent provider schemas, duplicates and retained historical names', async t => {
  const h = await host(t)
  h.register('one'); h.reader(() => ['one'])
  const before = await h.step()
  assert.deepEqual(await h.preStep({ tools: [], updates: [] }), { kind: 'enter', messages: [] })
  const historical = { tools: [], updates: [{ additions: [{ name: 'stale' }] }] }
  const change = await h.preStep(historical)
  assert.equal(change.startsRequestSeries, true)
  assert.deepEqual(change.messages, [])
  assert.throws(() => h.verify({ tools: before.assembly.tools, toolHistory: historical }), /请求发送前/)
  assert.throws(() => h.verify({ tools: [...before.assembly.tools, ...before.assembly.tools] }), /请求发送前/)
  h.ctx.systemPrompt.tools(() => ({ schemas: [{ name: 'extra', description: 'out of band', parameters: {} }] }))
  const dirty = await h.step()
  assert.ok(dirty.names.includes('extra'), 'the independent provider is not controlled by ToolsService')
  assert.throws(() => h.verify({ tools: dirty.assembly.tools }), /请求发送前/)
  assert.equal(h.verify({ tools: dirty.assembly.tools }, 'standard'), 'ok')
})

test('128→128 rotation: official session folding + route projection would send 129 unless the new series is started', async t => {
  const h = await host(t)
  const names = Array.from({ length: 129 }, (_, i) => `rotation_${i}`)
  for (const name of names) h.register(name)
  h.reader(() => names.slice(0, 128))
  const old = (await h.step()).assembly.tools
  h.reader(() => names.slice(1))
  const current = (await h.step()).assembly.tools
  const decision = await h.preStep({ tools: old, updates: [] })
  assert.equal(decision.startsRequestSeries, true)
  const header = tools => ({ config: { provider: 'offline', model: 'offline' }, tools })
  const project = startsSeries => {
    const session = memorySession(h.ctx, `offline-rotation-${startsSeries}`)
    session.append('request/header', { reason: 'initial', header: header(old) })
    const { seq } = session.append('request/header', { reason: 'change', header: header(current), ...(startsSeries && { startsSeries }) })
    const message = createDeveloperMessage({ source: { kind: 'tool-registry' }, content: [
      { type: 'tool-addition', toolName: names.at(-1) }, { type: 'tool-removal', toolName: names[0] },
    ] })
    session.append('developer/message', { turn: 1, step: 2, headerSeq: seq, message }, { surfaceOp: 'append' })
    return projectToolUpdates([message], current, 'in-history', session.toolHistory()).tools
  }
  assert.equal(project(false).length, 129, 'verify this route actually exhibits the historical union')
  const sent = project(decision.startsRequestSeries)
  assert.deepEqual(new Set(sent.map(s => s.name)), new Set(names.slice(1)))
  assert.equal(sent.length, 128)
  assert.equal(h.verify({ tools: sent }), 'ok')
})

test('a sibling PTC scope still gets only run_code plus its complete real TypeScript SDK', async t => {
  const h = await host(t)
  h.register('sdk_only'); h.register('common'); h.reader(() => ['common'])
  const native = await h.step()
  const sdk = await h.step(h.sdk)
  assert.deepEqual(native.names, ['common'])
  assert.deepEqual(sdk.names, ['run_code'])
  assert.match(sdk.assembly.sections.find(s => s.name === 'tools:sdk').text, /sdk_only/)
  assert.ok(!native.assembly.sections.some(s => s.text.includes('sdk_only')))
  assert.equal((await h.call(h.sdk, 'sdk_only', sdk.toolStep)).isError, true, 'PTC requires nested calls')
  assert.equal((await h.call(h.bare, 'run_code', native.toolStep)).isError, true)
  assert.equal(h.verify({ tools: sdk.assembly.tools }, 'sdk'), 'ok')
})
