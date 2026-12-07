import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'

// No profile, model adapter, network, npm install, build, or generated files. In Desktop,
// ordinary Node cannot import installed packages inside app.asar. Use its own Node host.
if (/\.asar[/\\]/i.test(process.env.DSH_INSTALL_DIR ?? '') && !process.versions.electron) {
  test('installed DSH SDK integration (offline)', () => {
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
    delete env.NODE_TEST_CONTEXT // a nested runner must not emit IPC records onto this runner's stdout
    const child = spawnSync(process.env.DSH_NODE_EXECUTABLE, [fileURLToPath(import.meta.url)], {
      env, encoding: 'utf8', timeout: 30_000,
    })
    if (child.error) throw child.error
    assert.equal(child.status, 0, `${child.stdout}\n${child.stderr}`)
  })
} else {
  const require = createRequire(process.env.DSH_INSTALL_DIR ? join(process.env.DSH_INSTALL_DIR, 'package.json') : import.meta.url)
  const load = name => import(pathToFileURL(require.resolve(`@deepseek-ai/${name}`)).href)
  const [{ Context }, { createScope, scopeTarget }, { SystemPrompt }, { ToolsService },
    { NativeToolExecutor }, { PtcExecutor }, limited] = await Promise.all([
    load('cordis'), load('dsh-scope'), load('dsh-system-prompt'), load('dsh-tools'),
    load('dsh-tool-executor-native'), load('dsh-tool-executor-ptc'), import('../src/bare-limited.ts'),
  ])

  async function host(t) {
    const ctx = new Context()
    const live = new Map()
    const llm = {} // Used solely as Cordis's waterfall receiver: no adapter or stream is created.
    ctx.provide('llm', llm)
    ctx.provide('agents', { get: id => live.get(id) })
    ctx.provide('ptcRuntime', { language: 'typescript', programFormat: 'function-body' })
    const prompt = ctx.plugin(SystemPrompt, {})
    await prompt.await()
    const tools = ctx.plugin(ToolsService)
    await tools.await()
    ctx.tools.setExecutor(new NativeToolExecutor(ctx))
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
    const { scopeOf } = await load('dsh-scope')
    const bare = await agent('bare', scopeOf(preset.ctx))
    const other = await agent('standard')
    const sdk = await agent('sdk')
    sdk.ctx.tools.setExecutor(new PtcExecutor(sdk.ctx))
    const signal = new AbortController().signal
    const called = []
    function register(name, owner = ctx, options) {
      return owner.tools.register({ name, description: `Use ${name}`, parameters: { type: 'object', properties: {} },
        execute: async () => { called.push(name); return name },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      }, options)
    }
    const bridge = globalThis[limited.LIMITED_TOOL_SELECTION] ??= new WeakMap()
    function reader(fn) { bridge.set(ctx.root, fn) }
    const sets = []
    async function step(a = bare) {
      const toolSet = await ctx.tools.resolve({ agent: a, signal, modelSelection: { model: 'offline', provider: 'none' } })
      sets.push(toolSet)
      const assembly = await ctx.systemPrompt.assemble({ scope: a, agent: a, toolSet })
      return { toolSet, assembly, names: assembly.tools.map(x => x.name) }
    }
    function verify(request, id = 'bare') {
      // Exercise the same Cordis event dispatch as LlmRuntime, stopping at a local sentinel.
      return ctx.waterfall(llm, 'llm/stream', Object.freeze({ ...request, sessionId: id }), () => 'ok')
    }
    async function call(a, name, toolSet) {
      const { results } = await ctx.tools.execute({ agent: a, toolSet, signal, calls: [
        { type: 'tool-call', id: `call-${name}`, name, arguments: '{}' },
      ] })
      return results[0].result
    }
    t.after(async () => {
      bridge.delete(ctx.root)
      for (const set of sets) set.dispose()
      for (const scope of scopes) await scope.dispose()
      await preset.dispose(); await tools.dispose(); await prompt.dispose()
    })
    return { ctx, bare, other, sdk, signal, register, step, call, called, reader, verify,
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
      assert.equal((await h.call(h.bare, 'one', step.toolSet)).isError, true)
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
    assert.equal((await h.call(h.bare, 't128', s.toolSet)).value, 't128')
    assert.equal((await h.call(h.bare, 't0', s.toolSet)).isError, true)
    assert.equal((await h.call(h.other, 't0', (await h.step(h.other)).toolSet)).value, 't0')
    h.reader(() => names.slice(0, 128))
    assert.equal((await h.step()).names.length, 128)
  })

  test('admission, dynamic registration, revocation and dispatch stay scoped to the step', async t => {
    const h = await host(t)
    const removeOld = h.register('old')
    h.register('disabled', h.ctx, { when: () => false })
    h.register('agent_local', h.bare.ctx)
    h.register('denied_by_host')
    h.bare.ctx.tools.guard(({ name }) => name === 'denied_by_host' ? 'Host denied' : undefined)
    let selected = ['old', 'disabled', 'new', 'denied_by_host']
    h.reader(() => selected)
    const before = await h.step()
    assert.deepEqual(new Set(before.names), new Set(['old', 'denied_by_host']))
    h.register('new')
    assert.equal((await h.call(h.bare, 'new', before.toolSet)).isError, true)
    assert.equal((await h.call(h.bare, 'disabled', before.toolSet)).isError, true)
    assert.equal((await h.call(h.bare, 'denied_by_host', before.toolSet)).isError, true)
    selected = ['old', 'agent_local', 'new']
    assert.equal((await h.call(h.bare, 'agent_local', before.toolSet)).isError, true)
    await removeOld()
    h.register('old') // Same name, new registration: cannot inherit old step admission.
    assert.equal((await h.call(h.bare, 'old', before.toolSet)).isError, true)
    const after = await h.step()
    assert.deepEqual(new Set(after.names), new Set(['agent_local', 'new', 'old']))
    assert.equal((await h.call(h.bare, 'agent_local', after.toolSet)).value, 'agent_local')
    selected = []
    assert.throws(() => h.verify({ tools: after.assembly.tools }), /请求发送前/)
    assert.equal((await h.call(h.bare, 'new', after.toolSet)).isError, true)
    assert.deepEqual(h.called, ['agent_local'])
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
    const [{ Session }, { projectToolUpdates, createDeveloperMessage }] = await Promise.all([load('dsh-session'), load('dsh-llm')])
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
      const session = Session.create('offline-rotation')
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
    assert.equal((await h.call(h.sdk, 'sdk_only', sdk.toolSet)).isError, true, 'PTC requires nested calls')
    assert.equal((await h.call(h.bare, 'run_code', native.toolSet)).isError, true)
    assert.equal(h.verify({ tools: sdk.assembly.tools }, 'sdk'), 'ok')
  })
}
