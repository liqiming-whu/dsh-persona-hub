import { requestHubJson } from './status.ts'

export const TOOL_LIMIT = 128
const path = '/api/persona-hub/tool-list'
export type Selection = string[] | null
export interface ToolList {
  names: string[]
  selected: Selection
  recommended: string[]
  sourceLabel: string
}

function isNames(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(name => typeof name === 'string' && name.trim().length > 0)
}

function parseToolList(data: unknown): ToolList {
  const row = data as Partial<ToolList> | null
  if (!row || !isNames(row.names) || !isNames(row.recommended) || (row.selected !== null && !isNames(row.selected)) || typeof row.sourceLabel !== 'string' || !row.sourceLabel.trim()) {
    throw new Error('工具清单数据不完整，请检查来源模式并重试。')
  }
  const available = new Set(row.names)
  const recommended = [...new Set(row.recommended)]
  if (recommended.length > TOOL_LIMIT || recommended.some(name => !available.has(name))) {
    throw new Error('推荐清单与当前来源不一致，请刷新重试。')
  }
  return { names: [...available], recommended, selected: row.selected === null ? null : [...new Set(row.selected)], sourceLabel: row.sourceLabel }
}

export async function loadToolList(signal: AbortSignal): Promise<ToolList> {
  return parseToolList(await requestHubJson(path, { signal }))
}

export async function saveToolList(selected: Selection): Promise<ToolList> {
  if (selected && selected.length > TOOL_LIMIT) throw new Error(`最多可选 ${TOOL_LIMIT} 项工具。`)
  return parseToolList(await requestHubJson(path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ selected }),
  }))
}

export function filterToolNames(names: string[], query: string): string[] {
  const needle = query.trim().toLowerCase()
  return needle ? names.filter(name => name.toLowerCase().includes(needle)) : names
}

export function toggleTool(catalog: ToolList, draft: Selection, name: string): Selection {
  const selected = draft ?? catalog.recommended
  if (selected.includes(name)) return selected.filter(item => item !== name)
  if (!catalog.names.includes(name) || selected.length >= TOOL_LIMIT) return draft
  return [...selected, name]
}

export function sameSelection(left: Selection, right: Selection): boolean {
  if (left === null || right === null) return left === right
  const rightNames = new Set(right)
  return left.length === right.length && left.every(name => rightNames.has(name))
}
