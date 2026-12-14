import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { createScope } from '@deepseek-ai/dsh-scope'
import { renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import * as native from '@deepseek-ai/dsh-tool-registry-native'
import * as ptc from '@deepseek-ai/dsh-tool-registry-ptc'
import { ToolsService } from '@deepseek-ai/dsh-tools'
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import * as persona from '../src/bare-tools-persona.ts'
import { mountPrompt } from './prompt-service.mjs'

// Use real RC1 roots and step declarations. Only the runtime providing the
// SDK's language/format is a fixture: no model request or program execution.
async function host(t) {
  const root = new Context()
  const prompt = await mountPrompt(root)
  const tools = root.plugin(ToolsService)
  await tools.await()
  root.provide('ptcRuntime', { language: 'typescript', programFormat: 'function-body' })
  const systemPrompt = root.get('systemPrompt')
  const registry = root.get('tools')
  const scopes = []
  t.after(async () => {
    for (const scope of scopes) await scope.dispose()
    await tools.dispose()
    await prompt.dispose()
  })
  async function create(mode, text = `${mode}: {{literal}}`) {
    const agent = { id: mode }
    const scope = createScope(root, agent)
    scopes.push(scope)
    // Even legacy complete:true must not displace the registry's guidance.
    if (mode !== 'standard') await scope.ctx.plugin(persona, { mode, text, complete: true }).await()
    await scope.ctx.plugin(mode === 'ptc' ? ptc : native).await()
    const view = () => systemPrompt.assemble({ scope: agent, agent, toolStep: ToolStep.capture(registry, agent) })
    return { ctx: scope.ctx, agent, view }
  }
  return { root, systemPrompt, registry, create }
}

test('each bare mode keeps only its own persona and real scoped PTC sections', async t => {
  const { root, systemPrompt, registry, create } = await host(t)
  systemPrompt.section({ name: 'default:instructions', order: 1, text: 'Global default' })
  systemPrompt.context({ name: 'optional:cwd', order: 1, text: 'Optional cwd' })
  registry.register({
    name: 'registered_tool', description: 'Example binding', parameters: { type: 'object' },
    output: { schema: { type: 'string' }, render: () => [] },
    guidance: { order: 'TOOL_READ', text: 'Ordinary tool hints' },
    async execute() { throw new Error('Unexpected execution') },
  })
  root.on('system-prompt/assemble', async (_input, _context, next) => {
    const result = await next()
    // Downstream in-place edits cannot replace the custom text or registered SDK.
    for (const section of result.sections) {
      if (['deployment:persona', 'tools:sdk'].includes(section.name)) section.text = 'Late substitution'
    }
    result.sections.push({ name: 'plugin:noise', order: 2, text: 'Late global rule' })
    return result
  })
  const [standard, limited, program] = await Promise.all(['standard', 'limited', 'ptc'].map(mode => create(mode)))
  const [normal, direct, sdk] = await Promise.all([standard.view(), limited.view(), program.view()])
  assert.match(renderPrompt(normal), /Global default/)
  assert.match(renderPrompt(normal), /Late global rule/)
  assert.match(renderPrompt(normal), /Ordinary tool hints/)
  assert.ok(!normal.sections.some(s => s.name === 'deployment:persona' || s.name === 'tools:sdk'))
  assert.deepEqual(direct.sections.map(s => s.name), ['deployment:persona'])
  assert.deepEqual(direct.tools.map(tool => tool.name), ['registered_tool'])
  assert.equal(renderPrompt(direct), 'limited: {{literal}}')
  assert.deepEqual(sdk.sections.map(s => s.name), ['deployment:persona', 'tools:ptc-only', 'tools:sdk'])
  assert.deepEqual(sdk.tools.map(tool => tool.name), ['run_code'])
  assert.equal(sdk.sections[0].text, 'ptc: {{literal}}')
  assert.match(sdk.sections[1].text, /run_code/)
  assert.match(sdk.sections[2].text, /registered_tool/)
  assert.doesNotMatch(renderPrompt(sdk), /Late substitution|Global default|Ordinary tool hints/)
  for (const view of [normal, direct, sdk]) assert.ok(view.contexts.some(entry => entry.text === 'Optional cwd'))
})

test('no active PTC step or marker means no technical text, even with a stray SDK', async t => {
  const { systemPrompt, create } = await host(t)
  const { ctx, agent, view } = await create('ptc', '')
  const preview = await systemPrompt.assemble({ scope: agent })
  assert.deepEqual(preview.sections.map(s => s.name), ['deployment:persona'])
  const scoped = ctx.get('systemPrompt')
  scoped.section({ name: 'tools:sdk', order: 10, text: 'Stray SDK' })
  scoped.section({ name: 'tools:ptc-only', order: 9, text: '  ' })
  const inactive = await view()
  assert.deepEqual(inactive.sections.map(s => s.name), ['deployment:persona'])
  assert.equal(renderPrompt(inactive), '')
  assert.deepEqual(inactive.tools.map(tool => tool.name), ['run_code'])
})

test('bare scopes preserve the Host plan policy and its active and exit notices only when supplied', async t => {
  const { systemPrompt, create } = await host(t)
  const order = systemPrompt.getSectionOrder('PLAN_POLICY')
  const plan = new Map()
  systemPrompt.section({ name: 'plan:policy', order, text: c => plan.has(c.agent) ? 'Conditional plan policy' : '' })
  systemPrompt.section({ name: 'plan:status', order: order + 1, replacement: '', text: c => plan.get(c.agent) ?? '' })
  systemPrompt.section({ name: 'plan:other', order: order + 2, text: 'Unrelated rule' })
  for (const mode of ['limited', 'ptc']) {
    const { agent, view } = await create(mode)
    const planSections = async () => (await view()).sections.filter(s => s.name.startsWith('plan:'))
    assert.deepEqual(await planSections(), [])
    plan.set(agent, 'Plan mode is active.')
    assert.deepEqual((await planSections()).map(s => s.text), ['Conditional plan policy', 'Plan mode is active.'])
    plan.set(agent, 'Plan mode is inactive.')
    const exited = await planSections()
    assert.equal(exited[1].replacement, '')
    assert.equal(exited[1].text, 'Plan mode is inactive.')
  }
})
