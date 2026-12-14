import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { parseEntryYaml } from '@deepseek-ai/cordis-plugin-include'
import type { PresetDefinition } from '@deepseek-ai/dsh-agent-preset-registry'
import type { AssembleContext } from '@deepseek-ai/dsh-system-prompt'
import type { BareToolsPromptReader } from './bare-tools-persona.ts'
import { createTurnTextCache } from './turn-text.ts'

const BARE_TOOLS_PROMPT_READERS_SYMBOL = Symbol.for('dsh-persona-hub.bareToolsPromptReaders')

export const BARE_TOOLS_PRESET_ID = 'bare-tools'
export type BareMode = 'limited' | 'ptc'
const variants = {
  limited: { id: BARE_TOOLS_PRESET_ID, name: '裸模 · 工具模式', description: '从创造模式中勾选直接提供给模型的工具，最多 128 个。', order: 7 },
  ptc: { id: 'bare-ptc', name: '裸模 · PTC 模式', description: '只提供 run_code，通过 DSH 官方工具 SDK 调用。', order: 8 },
} as const

export type BareToolsPresetDefinition = Required<PresetDefinition>
type Row = PresetDefinition['plugins'][number]

function getReaderRegistry(): WeakMap<object, BareToolsPromptReader> {
  const g = globalThis as Record<PropertyKey, unknown>
  let map = g[BARE_TOOLS_PROMPT_READERS_SYMBOL] as WeakMap<object, BareToolsPromptReader> | undefined
  if (!map) {
    map = new WeakMap()
    g[BARE_TOOLS_PROMPT_READERS_SYMBOL] = map
  }
  return map
}

export function resolveBareToolsPersonaUrl(): string {
  return new URL('./bare-tools-persona.js', import.meta.url).href
}

/** Read a fresh copy of the Web bundle's public patch, not a user's editable
 * profile. Preserve Loader expressions as data; only the Loader evaluates them. */
function officialRows(id: 'cordis' | 'ptc', baseUrl?: string): Row[] {
  const install = process.env.DSH_INSTALL_DIR
  const request = `@deepseek-ai/dsh-web-app/presets/${id}.patch.yml`
  let file: string | undefined
  for (const anchor of [install && join(install, 'package.json'), baseUrl, import.meta.url]) {
    if (!anchor) continue
    try { file = createRequire(anchor).resolve(request); break } catch { /* try the next Host resolution base */ }
  }
  if (!file) throw new Error(`未找到 DSH 内置预设 ${id}，请检查 Web 宿主版本。`)
  const patch = parseEntryYaml(readFileSync(file, 'utf8')) as { insert?: { name: string; config?: PresetDefinition }[] }[]
  const matches = patch.flatMap(p => p.insert ?? []).filter(row => row.name === '@deepseek-ai/dsh-agent-preset' && row.config?.id === id)
  const rows = matches[0]?.config?.plugins
  if (matches.length !== 1 || !Array.isArray(rows) || rows.filter(row => row.name === '@deepseek-ai/dsh-persona').length !== 1 ||
      rows.filter(row => row.name === '@deepseek-ai/dsh-tool-registry-ptc').length !== (id === 'ptc' ? 1 : 0)) {
    throw new Error(`无法识别 DSH 内置预设 ${id} 的人设或工具配置。`)
  }
  return rows
}

/** Keep the official groups, conditions, skills and transport intact. The
 * native picker needs its own scoped root; PTC already has one. */
export function buildBareToolsPresetDefinition(
  platform: NodeJS.Platform = process.platform,
  mode: BareMode = 'limited',
  baseUrl?: string,
): BareToolsPresetDefinition {
  if (mode !== 'limited' && mode !== 'ptc') throw new Error(`Unknown bare mode: ${mode}`)
  const plugins = officialRows(mode === 'limited' ? 'cordis' : 'ptc', baseUrl).map(row => {
    if (row.name === '@deepseek-ai/dsh-persona') {
      return { id: 'persona', name: resolveBareToolsPersonaUrl(), config: { mode, complete: false } }
    }
    // Preserve the public builder's explicit cross-platform preview argument.
    if (row.id === 'tool-bash') return { ...row, disabled: platform === 'win32' }
    if (row.id === 'tool-pwsh') return { ...row, disabled: platform !== 'win32' }
    return row
  })
  if (mode === 'limited') plugins.push({ id: 'tool-registry-limited', name: new URL('./bare-limited.js', import.meta.url).href })
  return { ...variants[mode], plugins }
}

export interface RegisterBareToolsPresetOptions {
  resolvePrompt(assembly: AssembleContext): string
}

export interface BareToolsPresetHandle {
  isRegistered(id?: string): boolean
}

export function registerBareToolsPreset(
  ctx: Context,
  options: RegisterBareToolsPresetOptions,
): BareToolsPresetHandle {
  const registered = new Set<string>()
  const turnText = createTurnTextCache()
  const reader: BareToolsPromptReader = (assembly: AssembleContext) => {
    const prompt = options.resolvePrompt(assembly)
    return turnText(assembly, JSON.stringify([prompt]), () => prompt)
  }

  ctx.effect(() => {
    const registry = getReaderRegistry()
    const root = ctx[Context.root]
    registry.set(root, reader)
    return () => {
      if (registry.get(root) === reader) registry.delete(root)
    }
  }, 'bare-tools-preset.reader()')

  // RC1's diagnostic may wait for Loader settlement. Never await it inside
  // apply, and retire registrations even when activation finishes after unload.
  ctx.inject(['agentPresets'], presetCtx => {
    const presets = presetCtx.agentPresets
    if (typeof presets.register !== 'function') return
    let alive = true
    const leases = new Map<string, () => Promise<void>>()
    const warn = (error: unknown) => presetCtx.logger?.warn(`persona-hub: ${String(error)}`)
    const mount = async (mode: BareMode) => {
      const def = buildBareToolsPresetDefinition(process.platform, mode, presetCtx.baseUrl)
      const undo = await presets.register(def)
      if (!alive) return undo()
      leases.set(def.id, undo)
      try {
        const outcome = await presets.resolve?.(def.id)
        if (!alive) return
        if (outcome?.broken) throw new Error(`${def.id}: ${outcome.broken}`)
        registered.add(def.id)
      } catch (error) {
        if (leases.delete(def.id)) await undo()
        throw error
      }
    }
    presetCtx.effect(() => {
      void mount('limited').catch(warn)
      void mount('ptc').catch(warn)
      return () => {
        alive = false
        for (const [id, undo] of leases) {
          registered.delete(id)
          void undo().catch(warn)
        }
        leases.clear()
      }
    }, 'bare-tools-preset.register()')
  })

  return { isRegistered: (id = BARE_TOOLS_PRESET_ID) => registered.has(id) }
}
