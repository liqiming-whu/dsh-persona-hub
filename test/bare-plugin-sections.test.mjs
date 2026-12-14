import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { createScope } from '@deepseek-ai/dsh-scope'
import { checkSessionLog, snapshotSessionEvent } from '@deepseek-ai/dsh-session'
import { ArraySessionData } from '@deepseek-ai/dsh-session-data'
import { renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import { listBarePluginContributions, registerBarePluginSections } from '../src/bare-plugin-sections.ts'
import * as bare from '../src/bare-tools-persona.ts'
import { mountPrompt } from './prompt-service.mjs'

const card = 'dsh-status-card', ui = '@changfenhuang/dsh-genui'
const row = (moduleName, enabled = true, fiberPhase = 'active') => ({ moduleName, enabled, fiberPhase })
async function host(t) {
  const ctx = new Context()
  const prompt = await mountPrompt(ctx)
  t.after(() => prompt.dispose())
  const systemPrompt = ctx.get('systemPrompt')
  const select = new Map()
  let rows = [row(card), row(ui), row(card, false), row('other'), row('dsh-environment-context'), row('file:///outside')]
  ctx.provide('pluginManager', { listPlugins: async () => rows })
  const bridge = ctx.plugin(child => registerBarePluginSections(child, c => select.get(c.scope) ?? []))
  await bridge.await()
  await listBarePluginContributions(ctx)
  t.after(() => bridge.dispose())
  async function scope(mode) {
    const key = { mode }
    const scope = createScope(ctx, key)
    if (mode !== 'standard') await scope.ctx.plugin(bare, { mode, complete: true, text: 'custom {{literal}}' }).await()
    t.after(() => scope.dispose())
    return { key, scope: scope.ctx, view: session => systemPrompt.assemble({ scope: key, session }) }
  }
  return { ctx, systemPrompt, select, scope, setRows: value => { rows = value }, bridge }
}

test('catalog is live metadata; unsupported registrations and paths never authorize a section', async t => {
  const h = await host(t)
  let calls = 0
  h.systemPrompt.section({ name: 'status-card', order: 2, text: () => { calls++; return 'Card' } })
  const missing = await listBarePluginContributions(h.ctx)
  assert.equal(missing.find(p => p.id === ui).supported, false, 'an active package alone is not a registered contribution')
  h.systemPrompt.section({ name: 'genui:fence', order: 3, text: 'Fences' })
  const list = await listBarePluginContributions(h.ctx)
  assert.deepEqual(list.filter(p => p.supported).map(p => p.id).sort(), [ui, card])
  assert.ok(list.filter(p => !p.supported).every(p => p.reason))
  assert.ok(!list.some(p => p.id.startsWith('file:')))
  assert.equal(calls, 0, 'catalog does not evaluate any prompt provider')
  const a = await h.scope('ptc')
  h.select.set(a.key, [card]); assert.match(renderPrompt(await a.view()), /Card/)
  const removeOtherOwner = h.systemPrompt.section({ name: 'status-card', order: 2, text: 'Ambiguous owner' })
  assert.equal((await listBarePluginContributions(h.ctx)).find(p => p.id === card).supported, false)
  assert.doesNotMatch(renderPrompt(await a.view()), /Ambiguous owner/)
  removeOtherOwner()
  assert.match(renderPrompt(await a.view()), /Card/)
  h.setRows([row(card, true, 'failed')]); await listBarePluginContributions(h.ctx)
  assert.doesNotMatch(renderPrompt(await a.view()), /Card/)
  h.setRows([row(card)]); await listBarePluginContributions(h.ctx)
  assert.match(renderPrompt(await a.view()), /Card/)
  await h.bridge.dispose()
  assert.doesNotMatch(renderPrompt(await a.view()), /Card/)
})

test('each scope sees only its selected registered output once, including GenUI post-processing', async t => {
  const h = await host(t)
  const called = new Map()
  h.systemPrompt.section({ name: 'status-card', order: 2, interpolate: false, text(c) {
    called.set(c.scope, (called.get(c.scope) ?? 0) + 1)
    return c.scope.mode + ' card {{literal}}'
  } })
  h.systemPrompt.section({ name: 'genui:reference', order: 3, text: 'dsh-genui:component-reference' })
  h.systemPrompt.section({ name: 'other', order: 4, text: 'untargeted text' })
  h.systemPrompt.section({ name: 'genui:unknown', order: 5, text: 'namespace lookalike' })
  h.ctx.on('system-prompt/assemble', async (_initial, c, next) => {
    const r = await next()
    const sections = r.sections.map(s => s.name === 'genui:reference' ? { ...s, text: c.scope.mode + ' reference' } : s)
    // No registered native provider. A name appearing only after next is not a contribution.
    sections.push({ name: 'genui:native', order: 6, text: 'unregistered text' }, { name: 'status-card', order: 7, text: 'late duplicate' })
    return { ...r, sections }
  })
  const [a, b, d, standard] = await Promise.all(['ptc', 'limited', 'limited', 'standard'].map(mode => h.scope(mode)))
  b.scope.get('systemPrompt').section({ name: 'status-card', order: 0, text: 'do not attribute scoped shadow to global plugin' })
  for (const bareScope of [a, b, d]) assert.equal(renderPrompt(await bareScope.view()), 'custom {{literal}}')
  h.select.set(a.key, [card, card, 'other', 'genui:unknown', 'file:///outside', 'harness:identity'])
  h.select.set(b.key, [card, ui]); h.select.set(d.key, [card, ui])
  const av = await a.view(), bv = await b.view(), dv = await d.view()
  assert.deepEqual(av.sections.map(s => s.name), ['deployment:persona', 'status-card'])
  assert.match(renderPrompt(av), /ptc card {{literal}}/)
  assert.deepEqual(bv.sections.map(s => s.name), ['deployment:persona', 'genui:reference'])
  assert.match(renderPrompt(bv), /limited reference/)
  assert.deepEqual(dv.sections.map(s => s.name), ['deployment:persona', 'status-card', 'genui:reference'])
  assert.match(renderPrompt(dv), /limited reference/)
  assert.equal(called.get(a.key), 2); assert.equal(called.get(d.key), 2)
  assert.doesNotMatch(renderPrompt(dv), /unregistered text|late duplicate|namespace lookalike|untargeted text|harness:identity/)
  assert.match(renderPrompt(await standard.view()), /untargeted text/)
})

test('deselecting an admitted plugin withdraws its instructions once and allows re-selection', async t => {
  const h = await host(t)
  const a = await h.scope('limited')
  h.systemPrompt.section({ name: 'status-card', order: 2, text: 'Optional card instructions' })
  // Commit RC1 system writes to an in-memory log so the next assembly reads
  // real projection state, not a mocked list of previously selected names.
  const log = checkSessionLog('bare-card', undefined, undefined, undefined, 'snapshot')
  const data = new ArraySessionData(log, h.ctx.get('sessionData'))
  const session = { readonlyView: () => data.readonlyView(), surface: { nodes: [] } }
  async function commit() {
    const updates = (await a.view(session)).systemUpdates(false)
    for (const { message, intent } of updates) {
      assert.equal(intent.surfaceOp, 'append')
      const event = snapshotSessionEvent({ type: 'system/message', seq: data.seq, time: Date.now(), ...intent,
        data: { turn: 1, step: data.seq + 1, message } })
      data.append([event])
      session.surface.nodes.push(event)
    }
    return updates.flatMap(({ message }) => message.content.map(block => block.text))
  }
  assert.deepEqual(await commit(), ['custom {{literal}}'])
  h.select.set(a.key, [card])
  assert.deepEqual(await commit(), ['Optional card instructions'])
  h.select.set(a.key, [])
  assert.match((await commit()).join(''), /status-card no longer apply/)
  assert.deepEqual(await commit(), [])
  h.select.set(a.key, [card])
  assert.ok((await commit()).includes('Optional card instructions'))
})

test('Host complete override is refused only in the conflicting bare scope', async t => {
  const h = await host(t)
  const bad = await h.scope('limited'), good = await h.scope('limited'), plain = await h.scope('standard')
  bad.scope.get('systemPrompt').section({ name: 'foreign:complete', order: 8, complete: true, text: 'should never replace bare prompt' })
  plain.scope.get('systemPrompt').section({ name: 'foreign:complete', order: 8, complete: true, text: 'normal scope works' })
  await assert.rejects(bad.view(), /conflicting complete prompt section.*foreign:complete/)
  assert.equal(renderPrompt(await good.view()), 'custom {{literal}}')
  assert.equal(renderPrompt(await plain.view()), 'normal scope works')
})
