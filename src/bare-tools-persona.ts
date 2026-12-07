import type { Context } from '@deepseek-ai/cordis'
import type { AssembleContext } from '@deepseek-ai/dsh-system-prompt'
import { selectedBareSectionNames } from './bare-plugin-sections.ts'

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
  mode?: 'limited' | 'ptc' | 'ops-ptc'
  text?: string
  complete?: boolean
}

const PERSONA_SECTION = 'deployment:persona'
// OPS 0.5.7 appends an ordinal when multiple publishers own distinct scopes.
const OPS_PTC_GUIDANCE = /^dsh-ops:repository-tooling:mode-ptc(?::[1-9]\d*)?$/u

// rc.5 strips 'complete' from the public waterfall input, then restores that
// section *after* our filter. Inspect only current-chain flags, never re-run a
// provider, and fail closed for this bare scope if the guard is unavailable.
type SectionFlag = { name: string; complete?: boolean }
type Layer = { sections: { get(name: string): SectionFlag | undefined } }
function checkComplete(ctx: Context, context: AssembleContext) {
  const { layers } = ctx.systemPrompt as unknown as { layers?: {
    global: Layer
    merge(scope: AssembleContext['scope'], get: (layer: Layer) => Layer['sections']): Map<string, SectionFlag>
  } }
  const unsupported = 'bare-tools-persona: cannot verify complete-section isolation on this Host'
  let defs: Map<string, SectionFlag> | undefined
  try { defs = layers?.merge?.(context.scope, layer => layer.sections) } catch { throw new Error(unsupported) }
  if (!(defs instanceof Map) || typeof layers?.global?.sections?.get !== 'function') throw new Error(unsupported)
  for (const section of defs.values()) {
    if (section.complete === true) throw new Error('bare-tools-persona: conflicting complete prompt section ' + JSON.stringify(section.name))
  }
  // Both supported packages publish global sections. A scoped shadow is a
  // different provider; do not attribute it to the active global package.
  return (name: string) => defs.has(name) && defs.get(name) === layers.global.sections.get(name)
}

/** Scoped projection for all modes; complete:true is ignored even for legacy callers. */
export function apply(ctx: Context, config: BareToolsPersonaConfig = {}): void {
  const fallbackText = String(config.text ?? '')
  const ptc = config.mode === 'ptc' || config.mode === 'ops-ptc'

  ctx.effect(() => ctx.systemPrompt.section({
    name: PERSONA_SECTION,
    order: 0,
    interpolate: false,
    text: (assembly: AssembleContext) => {
      const reader = getReaderRegistry().get(ctx.root)
      return reader ? reader(assembly) : fallbackText
    },
  }), 'bare-tools-persona.section()')

  ctx.on('system-prompt/assemble', async (initial, context, next) => {
    const globallyRegistered = checkComplete(ctx, context)
    const own = initial.sections.find(section => section.name === PERSONA_SECTION)
    const persona = own ? { ...own } : undefined
    const selected = selectedBareSectionNames(ctx.root, context, initial.sections.map(s => s.name).filter(globallyRegistered))
    const result = await next()
    const hasTransport = ptc && result.sections.some(s => s.name === 'tools:ptc-only' && s.text.trim())
    const seen = new Set<string>()
    const extras = result.sections.filter(s => {
      if (seen.has(s.name)) return false
      const optional = selected.has(s.name) && Boolean(s.text.trim())
        && !(s.name === 'genui:reference' && s.text === 'dsh-genui:component-reference')
      const technical = hasTransport && (s.name === 'tools:ptc-only' || s.name === 'tools:sdk'
        || (config.mode === 'ops-ptc' && OPS_PTC_GUIDANCE.test(s.name)))
      if (!optional && !technical) return false
      seen.add(s.name)
      return true
    })
    return { ...result, sections: persona ? [persona, ...extras] : extras }
  }, { prepend: true })
}
