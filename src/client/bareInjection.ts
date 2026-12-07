import { requestHubJson } from './status.ts'

const path = '/api/persona-hub/bare-injection'
export const CONTRIBUTION_LIMIT = 128
export interface BareInjectionSelection {
  persona: boolean
  plugins: string[]
}
export interface BareContribution {
  id: string
  label: string
  supported?: boolean
  reason?: string
}
export interface BareInjectionCatalog extends BareInjectionSelection {
  available: BareContribution[]
}

const hasText = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0

function parseCatalog(data: unknown): BareInjectionCatalog {
  const row = data as Partial<BareInjectionCatalog> | null
  if (!row || typeof row.persona !== 'boolean' || !Array.isArray(row.plugins) || !row.plugins.every(hasText)
      || !Array.isArray(row.available) || !row.available.every(item => item && hasText(item.id) && hasText(item.label)
        && (item.supported === undefined || typeof item.supported === 'boolean')
        && (item.reason === undefined || typeof item.reason === 'string'))) {
    throw new Error('注入配置数据不完整，请检查连接或更新人设控制台。')
  }
  return {
    persona: row.persona,
    // Registered contributions may temporarily disappear. Keep the saved IDs independently of the catalog.
    plugins: [...new Set(row.plugins)],
    available: [...new Map(row.available.map(item => [item.id, item])).values()],
  }
}

export async function loadBareInjection(signal?: AbortSignal): Promise<BareInjectionCatalog> {
  return parseCatalog(await requestHubJson(path, { signal }))
}

export async function saveBareInjection({ persona, plugins }: BareInjectionSelection): Promise<BareInjectionCatalog> {
  if (plugins.length > CONTRIBUTION_LIMIT) throw new Error(`最多可选 ${CONTRIBUTION_LIMIT} 项提示贡献。`)
  const data = await requestHubJson(path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ persona, plugins }),
  })
  // A write acknowledgement need not include the GET representation.
  return data && typeof data === 'object' && ('persona' in data || 'plugins' in data || 'available' in data)
    ? parseCatalog(data) : loadBareInjection()
}

export function sameInjection(a: BareInjectionSelection, b: BareInjectionSelection): boolean {
  const selected = new Set(a.plugins)
  return a.persona === b.persona && a.plugins.length === b.plugins.length && b.plugins.every(id => selected.has(id))
}

export function contributionRows(catalog: BareInjectionCatalog): BareContribution[] {
  const present = new Set(catalog.available.map(item => item.id))
  return [...catalog.available, ...catalog.plugins.filter(id => !present.has(id)).map(id => ({
    id, label: id, supported: false, reason: '主机当前未列出此插件',
  }))]
}

export function toggleContribution(selection: BareInjectionSelection, item: BareContribution): BareInjectionSelection {
  if (selection.plugins.includes(item.id)) {
    return { ...selection, plugins: selection.plugins.filter(id => id !== item.id) }
  }
  return item.supported === false || selection.plugins.length >= CONTRIBUTION_LIMIT
    ? selection : { ...selection, plugins: [...selection.plugins, item.id] }
}
