import test from 'node:test'
import assert from 'node:assert/strict'
import { barePresetLabel } from '../src/client/barePresets.ts'
import { filterToolNames, loadToolList, saveToolList, sameSelection, toggleTool, TOOL_LIMIT } from '../src/client/toolList.ts'

const signal = new AbortController().signal
const payload = { ok: true, names: ['b', 'a', 'c'], selected: null, recommended: ['a'], sourceLabel: '创造模式（cordis）' }

test('only the two exact bare preset IDs activate the shared prompt controls', () => {
  assert.equal(barePresetLabel('bare-tools'), '裸模 · 工具模式')
  assert.equal(barePresetLabel('bare-ptc'), '裸模 · PTC 模式')
  for (const id of [undefined, null, '', 'standard', 'bare-tools-clone', 'bare-other-ptc', 'toString']) {
    assert.equal(barePresetLabel(id), null)
  }
})

test('draft starts from server recommendations; explicit empty and follow-recommended differ', () => {
  assert.deepEqual(toggleTool(payload, null, 'a'), [])
  assert.deepEqual(toggleTool(payload, null, 'b'), ['a', 'b'])
  assert.deepEqual(toggleTool(payload, [], 'a'), ['a'])
  assert.equal(toggleTool(payload, null, 'unavailable'), null)
  assert.ok(!sameSelection(null, []))
  assert.ok(!sameSelection(null, payload.recommended))
  assert.ok(sameSelection(['a', 'b'], ['b', 'a']))
  assert.deepEqual(payload.recommended, ['a'])
})

test('all candidates remain available for search while selection is capped at 128', () => {
  const names = Array.from({ length: 140 }, (_, i) => `tool-${i}`)
  const catalog = { ...payload, names, recommended: names.slice(0, 128) }
  assert.equal(TOOL_LIMIT, 128)
  assert.deepEqual(filterToolNames(names, ' TOOL-139 '), [names[139]])
  assert.deepEqual(filterToolNames(names, 'no-match'), [])
  assert.equal(filterToolNames(names, ' ').length, 140)
  assert.equal(toggleTool(catalog, null, names[139]), null)
  const freed = toggleTool(catalog, null, names[127])
  const full = toggleTool(catalog, freed, names[139])
  assert.equal(full.length, 128)
  assert.ok(full.includes(names[139]))
  assert.equal(toggleTool(catalog, full, names[128]), full)
})

test('same-origin GET loads source candidates and only the selection is ever POSTed', async t => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, '/api/persona-hub/tool-list')
    assert.equal(init.credentials, 'same-origin')
    assert.equal(init.cache, 'no-store')
    if (!init.method) assert.equal(init.signal, signal)
    if (init.method === 'POST') assert.equal(init.headers['content-type'], 'application/json')
    const body = init.body && JSON.parse(init.body)
    calls.push([init.method ?? 'GET', body])
    return Response.json({ ...payload, ...(body ?? {}) })
  })
  const result = await loadToolList(signal)
  assert.deepEqual(result.names, payload.names)
  assert.equal(result.sourceLabel, payload.sourceLabel)
  for (const selected of [[], ['b'], null]) assert.deepEqual((await saveToolList(selected)).selected, selected)
  await assert.rejects(saveToolList(Array.from({ length: 129 }, (_, i) => String(i))), /最多可选 128/)
  assert.deepEqual(calls, [['GET', undefined], ['POST', { selected: [] }], ['POST', { selected: ['b'] }], ['POST', { selected: null }]])
})

test('an offline source may return no candidates without losing clear/reset semantics', async t => {
  let selected = ['offline-tool']
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    if (init.method === 'POST') selected = JSON.parse(init.body).selected
    return Response.json({ ok: true, names: [], recommended: [], selected, sourceLabel: '创造模式（cordis，目录暂不可用）' })
  })
  const catalog = await loadToolList(signal)
  assert.deepEqual(catalog.names, [])
  assert.deepEqual(catalog.selected, ['offline-tool'])
  assert.deepEqual(toggleTool(catalog, catalog.selected, 'offline-tool'), [])
  assert.deepEqual((await saveToolList([])).selected, [])
  assert.equal((await saveToolList(null)).selected, null)
})

test('source failure, missing endpoint, invalid data and rejected saves never become empty defaults', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: false, error: '来源模式不可用' }, { status: 503 }))
  await assert.rejects(loadToolList(signal), /来源模式不可用/)
  fetch.mock.mockImplementation(async () => new Response('<html>old host</html>'))
  await assert.rejects(loadToolList(signal), /有效的控制台数据/)
  fetch.mock.mockImplementation(async () => Response.json({ ...payload, selected: 'oops' }))
  await assert.rejects(loadToolList(signal), /数据不完整/)
  fetch.mock.mockImplementation(async () => Response.json({ ...payload, recommended: ['not-in-source'] }))
  await assert.rejects(loadToolList(signal), /推荐清单与当前来源不一致/)
  fetch.mock.mockImplementation(async () => Response.json({ ok: false, error: '工具已不可用' }))
  await assert.rejects(saveToolList(['a']), /工具已不可用/)
})
