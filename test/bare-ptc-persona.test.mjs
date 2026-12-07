import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { SystemPrompt, renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import * as persona from '../src/bare-tools-persona.ts'

const require = createRequire(import.meta.url)
const fromPrompt = createRequire(require.resolve('@deepseek-ai/dsh-system-prompt'))
const { createScope } = await import(pathToFileURL(fromPrompt.resolve('@deepseek-ai/dsh-scope')).href)
const guide = 'dsh-ops:repository-tooling:mode-ptc'
const wire = { name: 'run_code', description: 'Test transport', parameters: { type: 'object' } }

// Exercises the real scoped prompt registry and waterfall; tool declarations are
// fixtures, not a model request or a claim that a worker executed a program.
test('each bare mode keeps only its own persona and real scoped PTC sections', async t => {
  const root = new Context()
  const prompt = root.plugin(SystemPrompt)
  await prompt.await()
  t.after(() => prompt.dispose())
  root.systemPrompt.section({ name: 'default:instructions', order: 1, text: 'Global default' })
  root.systemPrompt.context({ name: 'optional:cwd', order: 1, text: 'Optional cwd' })
  root.on('system-prompt/assemble', async (_input, _context, next) => {
    const result = await next()
    return { ...result, sections: [...result.sections, { name: 'plugin:noise', text: 'Late global rule' }] }
  })

  const agents = {}
  for (const mode of ['standard', 'limited', 'ptc', 'ops-ptc']) {
    const key = { mode }
    const scope = createScope(root, key)
    t.after(() => scope.dispose())
    agents[mode] = key
    if (mode === 'standard') continue
    const ptc = mode !== 'limited'
    const rows = ptc ? [
      ['tools:ptc-only', 'Use only run_code'], ['tools:sdk', `SDK for ${mode}`],
      [guide, 'OPS directory'], [`${guide}:2`, 'Additional OPS binding'],
      [`${guide}:arbitrary`, 'Not an OPS binding'], ['tools:other', 'Unrelated tool protocol'],
    ] : []
    for (const [index, [name, text]] of rows.entries()) scope.ctx.get('systemPrompt').section({ name, order: 10 + index, text })
    scope.ctx.get('systemPrompt').tools(() => ({ schemas: ptc ? [wire] : [] }))
    // Simulate a legacy caller still passing complete:true. It must not
    // overwrite the PTC-only marker *after* the Host has run the waterfall.
    const fiber = scope.ctx.plugin(persona, { ...(mode === 'limited' ? {} : { mode }), text: `${mode}: {{literal}}`, complete: true })
    await fiber.await()
  }

  for (const mode of Object.keys(agents)) {
    const view = await root.systemPrompt.assemble({ scope: agents[mode] })
    const names = view.sections.map(section => section.name)
    const text = renderPrompt(view)
    if (mode === 'standard') {
      assert.ok(names.includes('default:instructions') && names.includes('plugin:noise'))
      assert.ok(!names.includes('deployment:persona') && !names.includes('tools:sdk'))
      assert.ok(view.contexts.some(entry => entry.text === 'Optional cwd'))
      continue
    }
    assert.ok(text.includes(`${mode}: {{literal}}`), 'user text must not be interpolated')
    assert.ok(view.contexts.some(entry => entry.text === 'Optional cwd'), `${mode} inherits optional runtime context`)
    assert.deepEqual(names, [
      'deployment:persona', ...(mode === 'limited' ? [] : ['tools:ptc-only', 'tools:sdk']),
      ...(mode === 'ops-ptc' ? [guide, `${guide}:2`] : []),
    ])
    if (mode !== 'limited') {
      assert.equal(view.sections.find(s => s.name === 'tools:sdk')?.text, `SDK for ${mode}`)
      assert.deepEqual(view.tools.map(tool => tool.name), ['run_code'])
    }
  }
})

test('a missing PTC marker is not fabricated and a stray SDK is not presented as active', async t => {
  const root = new Context()
  const prompt = root.plugin(SystemPrompt)
  await prompt.await()
  const key = {}
  const scope = createScope(root, key)
  t.after(async () => { await scope.dispose(); await prompt.dispose() })
  scope.ctx.get('systemPrompt').section({ name: 'tools:sdk', order: 10, text: 'Stray SDK' })
  scope.ctx.get('systemPrompt').section({ name: 'tools:ptc-only', order: 9, text: '  ' })
  scope.ctx.get('systemPrompt').section({ name: guide, order: 11, text: 'Inactive OPS' })
  await scope.ctx.plugin(persona, { mode: 'ops-ptc', text: '' }).await()
  const view = await root.systemPrompt.assemble({ scope: key })
  assert.deepEqual(view.sections.map(s => s.name), ['deployment:persona'])
  assert.equal(renderPrompt(view), '')
  assert.deepEqual(view.tools, [])
})
