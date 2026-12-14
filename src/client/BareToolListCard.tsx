import React, { useEffect, useState } from 'react'
import { barePresetLabel } from './barePresets.ts'
import type { DSH_TOKENS } from './theme.ts'
import { filterToolNames, loadToolList, saveToolList, sameSelection, toggleTool, TOOL_LIMIT, type Selection, type ToolList } from './toolList.ts'

export function BareToolListCard({ theme }: { theme: typeof DSH_TOKENS }) {
  const [catalog, setCatalog] = useState<ToolList | null>(null)
  const [draft, setDraft] = useState<Selection>(null)
  const [query, setQuery] = useState('')
  const [revision, setRevision] = useState(0)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    const request = new AbortController()
    loadToolList(request.signal).then(data => {
      if (request.signal.aborted) return
      setCatalog(data)
      setDraft(data.selected)
    }).catch(err => {
      if (!request.signal.aborted) setError(`无法读取工具清单：${err instanceof Error ? err.message : '请检查连接后重试。'}`)
    })
    return () => request.abort()
  }, [revision])

  const reload = () => {
    setCatalog(null)
    setError('')
    setNotice('')
    setRevision(n => n + 1)
  }
  const edit = (next: Selection) => {
    setError('')
    setNotice('')
    setDraft(next)
  }
  const selected = new Set(draft ?? catalog?.recommended ?? [])
  const names = catalog?.names ?? []
  const available = new Set(names)
  // A source plugin may have disappeared after the last save. Never silently drop its tools.
  const missing = [...selected].filter(name => !available.has(name))
  const matches = filterToolNames(names, query)
  const dirty = catalog !== null && !sameSelection(draft, catalog.selected)
  const canSave = dirty && !saving && missing.length === 0 && selected.size <= TOOL_LIMIT
  const save = async () => {
    if (!canSave) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const data = await saveToolList(draft)
      setCatalog(data)
      setDraft(data.selected)
      setNotice('工具清单已保存。')
    } catch (err) {
      setError(`无法确认保存结果：${err instanceof Error ? err.message : '请检查连接。'} 草稿已保留，可重试或重新读取。`)
    } finally {
      setSaving(false)
    }
  }

  const button: React.CSSProperties = {
    padding: '5px 10px', borderRadius: 7, border: `1px solid ${theme.borderStrong}`,
    background: theme.bgSurface, color: theme.textPrimary, font: 'inherit',
  }
  const row: React.CSSProperties = { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }
  return (
    <section aria-label="裸模工具清单设置" data-dsh-part="bare-tool-list" style={{
      background: theme.bgCard, border: `1px solid ${theme.borderStrong}`, borderRadius: 14,
      padding: 14, display: 'grid', gap: 8, fontSize: 12, minWidth: 0, color: theme.textPrimary,
    }}>
      <strong>{barePresetLabel('bare-tools')}</strong>
      <div style={{ color: theme.textSecondary }}>工具清单最多可选 {TOOL_LIMIT} 项，默认跟随推荐。清空并保存后不提供常规工具。联网等工具还需宿主在当前会话中开放，计划模式的退出操作由宿主提供。此清单不影响 PTC 模式或其他预设。</div>
      {!catalog && !error && <div role="status">正在读取来源模式的工具…</div>}
      {catalog && <>
        <div style={row}>
          <span>来源：{catalog.sourceLabel}（{names.length} 项候选）</span>
          {!dirty && !error && <button type="button" style={button} disabled={saving} onClick={reload}>刷新候选</button>}
          <strong role="status">已选 {selected.size} / {TOOL_LIMIT}</strong>
          <span>{draft === null ? '跟随推荐' : '自定义清单'}{dirty && ' · 未保存'}</span>
        </div>
        <input type="search" aria-label="搜索候选工具" placeholder="按工具名称搜索" value={query}
          onChange={event => setQuery(event.currentTarget.value)} style={{ ...button, width: '100%', boxSizing: 'border-box' }} />
        <div role="group" aria-label="候选工具" style={{
          display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 200px), 1fr))',
          gap: 4, maxHeight: 225, overflowY: 'auto', overscrollBehavior: 'contain', padding: 6,
          border: `1px solid ${theme.borderSubtle}`, borderRadius: 8,
        }}>
          {matches.map(name => {
            const checked = selected.has(name)
            return <label key={name} style={{ display: 'flex', alignItems: 'center', gap: 6, minHeight: 26, overflowWrap: 'anywhere' }}>
              <input type="checkbox" checked={checked} disabled={saving || (!checked && selected.size >= TOOL_LIMIT)}
                onChange={() => edit(toggleTool(catalog, draft, name))} />{name}
            </label>
          })}
          {!matches.length && <span role="status">{names.length ? '没有匹配的工具，可更换关键词。' : '来源模式当前没有可用工具。'}</span>}
        </div>
        {selected.size >= TOOL_LIMIT && <div>最多可选 {TOOL_LIMIT} 项，请先取消勾选再添加。</div>}
        {missing.length > 0 && <div role="alert" style={{ overflowWrap: 'anywhere' }}>
          来源中已不可用：{missing.join('、')}。保存前请移除这些项，或恢复推荐。
          <button type="button" style={button} disabled={saving} onClick={() => edit([...selected].filter(name => available.has(name)))}>移除不可用项</button>
        </div>}
        <div style={row}>
          <button type="button" style={button} disabled={saving || draft?.length === 0} onClick={() => edit([])}>清空</button>
          <button type="button" style={button} disabled={saving || draft === null} onClick={() => edit(null)}>恢复推荐</button>
          <button type="button" style={{ ...button, background: theme.brandSoft, fontWeight: 650, opacity: canSave ? 1 : 0.55 }}
            disabled={!canSave} onClick={() => void save()}>{saving ? '保存中…' : '保存工具清单'}</button>
        </div>
      </>}
      {error && <div role="alert" style={{ ...row, overflowWrap: 'anywhere' }}>
        {error}<button type="button" style={button} disabled={saving} onClick={reload}>{dirty ? '放弃草稿并重新读取' : '重新读取'}</button>
      </div>}
      {notice && <div role="status">{notice}</div>}
    </section>
  )
}
