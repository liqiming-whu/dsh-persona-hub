import test from 'node:test'
import assert from 'node:assert/strict'
import { CONTRIBUTION_LIMIT, contributionRows, loadBareInjection, sameInjection, saveBareInjection, toggleContribution } from '../src/client/bareInjection.ts'

const path = '/api/persona-hub/bare-injection'
const defaults = { persona: false, plugins: [], available: [{ id: 'rules', label: '写作规则' }] }
const reply = data => Response.json({ ok: true, ...data })

test('the three modes share one same-origin endpoint; POST carries only explicit injection choices', async t => {
  const calls = []
  const signal = new AbortController().signal
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, path)
    assert.equal(init.credentials, 'same-origin')
    assert.equal(init.cache, 'no-store')
    if (init.method === 'POST') assert.equal(init.headers['content-type'], 'application/json')
    else assert.equal(init.signal, signal)
    const body = init.body && JSON.parse(init.body)
    calls.push([init.method ?? 'GET', body])
    return reply({ ...defaults, ...body })
  })
  const saved = await loadBareInjection(signal)
  assert.deepEqual(saved, defaults) // A catalog entry is not an opt-in.
  const draft = toggleContribution({ ...saved, persona: true }, saved.available[0])
  assert.ok(!sameInjection(draft, saved))
  assert.deepEqual(await saveBareInjection({ ...draft, bareToolsPrompt: 'leave this alone' }), {
    ...defaults, persona: true, plugins: ['rules'],
  })
  await saveBareInjection({ persona: false, plugins: [] })
  assert.deepEqual(calls, [['GET', undefined], ['POST', { persona: true, plugins: ['rules'] }],
    ['POST', { persona: false, plugins: [] }]])
  assert.deepEqual(saved, defaults)
})

test('POST acknowledgement without a catalog is followed by GET to read persisted settings', async t => {
  const methods = []
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    methods.push(init.method ?? 'GET')
    return init.method === 'POST' ? reply({}) : reply({ ...defaults, persona: true })
  })
  assert.deepEqual(await saveBareInjection({ persona: true, plugins: [] }), { ...defaults, persona: true })
  assert.deepEqual(methods, ['POST', 'GET'])
})

test('empty catalog leaves persona editable and preserves unavailable IDs until explicit removal', async t => {
  const stored = { persona: false, plugins: ['offline'], available: [] }
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    if (init.method !== 'POST') return reply(stored)
    assert.deepEqual(JSON.parse(init.body), { persona: true, plugins: ['offline'] })
    return reply({ ...stored, persona: true })
  })
  const catalog = await loadBareInjection()
  const updated = await saveBareInjection({ ...catalog, persona: true })
  const [missing] = contributionRows(updated)
  assert.equal(missing.id, 'offline')
  assert.equal(missing.supported, false)
  const removed = toggleContribution(updated, missing)
  assert.deepEqual(removed.plugins, [])
  assert.equal(toggleContribution(removed, missing), removed)
  assert.deepEqual(updated.plugins, ['offline'])
})

test('unsupported registered contributions show the reason and cannot be newly selected', async t => {
  const unsupported = { id: 'unavailable', label: '动态提示', supported: false, reason: '只支持普通预设' }
  t.mock.method(globalThis, 'fetch', () => reply({ ...defaults, available: [...defaults.available, unsupported] }))
  const catalog = await loadBareInjection()
  const [older, blocked] = contributionRows(catalog)
  assert.deepEqual(blocked, unsupported)
  assert.equal(toggleContribution(catalog, blocked), catalog)
  assert.deepEqual(toggleContribution({ ...catalog, plugins: [blocked.id] }, blocked).plugins, [])
  assert.deepEqual(toggleContribution(catalog, older).plugins, [older.id]) // No support flag in older responses.
  assert.ok(sameInjection({ persona: false, plugins: ['b', 'a'] }, { persona: false, plugins: ['a', 'b'] }))
  assert.ok(!sameInjection({ persona: false, plugins: [] }, { persona: true, plugins: [] }))
})

test('at the 128-contribution limit removal is still possible, and oversized selections are not posted', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected request') })
  assert.equal(CONTRIBUTION_LIMIT, 128)
  const full = { persona: true, plugins: Array.from({ length: 128 }, (_, i) => String(i)) }
  const extra = { id: 'next', label: 'Next' }
  assert.equal(toggleContribution(full, extra), full)
  const freed = toggleContribution(full, { id: '0', label: 'First' })
  assert.ok(toggleContribution(freed, extra).plugins.includes('next'))
  await assert.rejects(saveBareInjection({ ...full, plugins: [...full.plugins, 'next'] }), /最多可选 128/)
  assert.equal(fetch.mock.callCount(), 0)
})

test('missing endpoint, invalid catalog and failed writes never turn into successful empty defaults', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => new Response('missing endpoint', { status: 404 }))
  await assert.rejects(loadBareInjection(), /HTTP 404/)
  fetch.mock.mockImplementation(() => new Response('<html>old host</html>'))
  await assert.rejects(loadBareInjection(), /有效的控制台数据/)
  for (const invalid of [{}, { ...defaults, persona: 'false' }, { ...defaults, plugins: [null] },
    { ...defaults, available: [null] }, { ...defaults, available: [{ id: 'a', label: 'A', supported: 'no' }] }]) {
    fetch.mock.mockImplementation(() => reply(invalid))
    await assert.rejects(loadBareInjection(), /配置数据不完整/)
  }
  fetch.mock.mockImplementation(() => Response.json({ ok: false, error: '无法保存设置' }, { status: 503 }))
  await assert.rejects(saveBareInjection(defaults), /无法保存设置/)
})
