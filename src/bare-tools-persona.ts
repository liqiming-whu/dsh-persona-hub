import { Context } from '@deepseek-ai/cordis'
import type { AssembleContext, AssembledSection } from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-tools'
import { barePluginSectionNames, selectedBareSectionNames } from './bare-plugin-sections.ts'

export const name = 'bare-tools-persona'
export const inject = ['systemPrompt']

export type BareToolsPromptReader = (assembly: AssembleContext) => string

export const BARE_TOOLS_PROMPT_READERS_SYMBOL = Symbol.for('dsh-persona-hub.bareToolsPromptReaders')

function getReaderRegistry(): WeakMap<object, BareToolsPromptReader> {
  const g = globalThis as Record<PropertyKey, unknown>
  let map = g[BARE_TOOLS_PROMPT_READERS_SYMBOL] as WeakMap<object, BareToolsPromptReader> | undefined
  if (!map) {
    map = new WeakMap()
    g[BARE_TOOLS_PROMPT_READERS_SYMBOL] = map
  }
  return map
}

export interface BareToolsPersonaConfig {
  mode?: 'limited' | 'ptc'
  text?: string
  /** @deprecated Ignored. A complete section would displace the PTC protocol. */
  complete?: boolean
}

const PERSONA_SECTION = 'deployment:persona'
const PLAN_SECTIONS = new Set(['plan:policy', 'plan:status'])
const PTC_ONLY = 'tools:ptc-only'
const PTC_SDK = 'tools:sdk'

/** Scoped projection only; tool declarations and runtime contexts stay Host-owned. */
export function apply(ctx: Context, config: BareToolsPersonaConfig = {}): void {
  const root = ctx[Context.root]
  const fallbackText = String(config.text ?? '')
  const ptc = config.mode === 'ptc'
  const managed = new Set([PERSONA_SECTION, ...PLAN_SECTIONS, ...barePluginSectionNames])
  if (ptc) { managed.add(PTC_ONLY); managed.add(PTC_SDK) }

  ctx.systemPrompt.section({
    name: PERSONA_SECTION,
    order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'),
    interpolate: false,
    text: (assembly: AssembleContext) => {
      const reader = getReaderRegistry().get(root)
      return reader ? reader(assembly) : fallbackText
    },
  })

  ctx.on('system-prompt/assemble', async (initial, context, next) => {
    // RC1 exposes this flag, then restores the complete section *after* the
    // waterfall. Dropping it from the returned array would not stop an override.
    const complete = initial.sections.find(s => s.complete)
    if (complete) throw new Error('bare-tools-persona: conflicting complete prompt section ' + JSON.stringify(complete.name))

    // Save the registered sources before another listener can mutate the input.
    const sources = initial.sections.filter(s => managed.has(s.name)).map(s => ({ ...s }))
    const selected = selectedBareSectionNames(ctx, context, sources.map(s => s.name))
    const step = context.toolStep
    const hasTransport = ptc && step !== undefined && step.agent === context.scope
      && step.declarations.some(tool => tool.name === 'run_code')
      && sources.some(s => s.name === PTC_ONLY && !s.retire && s.text.trim())
    const result = await next()
    const sections: AssembledSection[] = []
    for (const source of sources) {
      const { name, order } = source
      // The Host emits both plan sections on entry and changes the status on
      // exit. Preserve its inactive notice too, or a Session can stay in plan mode.
      const technical = PLAN_SECTIONS.has(name) || (hasTransport && (name === PTC_ONLY || name === PTC_SDK))
      if (name === PERSONA_SECTION || source.retire || (technical && source.text.trim())) {
        sections.push(source)
        continue
      }
      // Only selected plugins may post-process their registered text (e.g. GenUI).
      const output = selected.has(name) ? result.sections.find(s => s.name === name) : undefined
      if (output?.text.trim() && !(name === 'genui:reference' && output.text === 'dsh-genui:component-reference')) {
        sections.push({ ...source, text: output.text, interpolate: output.interpolate })
      } else if (context.session) {
        // Omission leaves committed text in effect on RC1. Empty text withdraws
        // it once and produces no update for a never-admitted section.
        sections.push({ name, order, text: '' })
      }
    }
    return { ...result, sections }
  }, { prepend: true })
}
