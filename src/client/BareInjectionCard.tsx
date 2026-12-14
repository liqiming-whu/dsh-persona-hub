import React, { useEffect, useState } from 'react'
import type { DSH_TOKENS } from './theme.ts'
import {
  CONTRIBUTION_LIMIT, contributionRows, loadBareInjection, sameInjection, saveBareInjection, toggleContribution,
  type BareInjectionCatalog, type BareInjectionSelection,
} from './bareInjection.ts'

export function BareInjectionCard({ theme }: { theme: typeof DSH_TOKENS }) {
  const [catalog, setCatalog] = useState<BareInjectionCatalog | null>(null)
  const [draft, setDraft] = useState<BareInjectionSelection | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    loadBareInjection(controller.signal).then(data => {
      if (!controller.signal.aborted) setCatalog(data)
    }).catch(err => {
      if (!controller.signal.aborted) setError('无法读取注入配置；如使用旧版插件，请先更新。' + (err instanceof Error ? err.message : '请检查连接。'))
    })
    return () => controller.abort()
  }, [reloadKey])

  const selection = draft ?? catalog
  const dirty = !!catalog && !!draft && !sameInjection(catalog, draft)
  const edit = (next: BareInjectionSelection) => {
    setNotice('')
    setDraft(next)
  }
  const reload = () => {
    setError('')
    setNotice('')
    setDraft(null)
    setCatalog(null)
    setReloadKey(key => key + 1)
  }
  const save = async () => {
    if (!draft || !dirty || saving) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      setCatalog(await saveBareInjection(draft))
      setDraft(null)
      setNotice('已保存，工具模式和 PTC 模式共用此选择。')
    } catch (err) {
      setError('无法确认保存结果，已保留草稿。' + (err instanceof Error ? err.message : '请检查连接后重试。'))
    } finally {
      setSaving(false)
    }
  }

  const row: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }
  const button: React.CSSProperties = {
    background: theme.bgSurface, border: `1px solid ${theme.borderStrong}`, borderRadius: 7,
    color: theme.textPrimary, font: 'inherit', padding: '5px 10px',
  }
  return (
    <section aria-label="裸模提示词注入" data-dsh-part="bare-injection" style={{
      background: theme.bgCard, border: `1px solid ${theme.borderStrong}`, borderRadius: 14,
      padding: 14, display: 'grid', gap: 8, minWidth: 0, color: theme.textPrimary, fontSize: 12,
    }}>
      <strong>裸模提示词注入 · 两种预设共用</strong>
      <div style={{ color: theme.textSecondary }}>
        工具模式和 PTC 模式都沿用宿主的工作区指令、运行环境和时间上下文。下方只选择额外的人设和插件提示，默认都不选，也不改变工具权限。
      </div>
      {!catalog && !error && <div role="status">正在读取注入配置…</div>}
      {catalog && selection && <>
        <label style={row}>
          <input type="checkbox" checked={selection.persona} disabled={saving}
            onChange={e => edit({ ...selection, persona: e.currentTarget.checked })} />
          注入当前会话人设
        </label>
        <div style={{ color: theme.textSecondary }}>
          优先使用会话绑定的人设；未绑定时跟随默认。没有可用人设或会话选择「不用人设」时不注入，无需把人设复制到提示框。
        </div>
        <div><strong>插件提示贡献</strong></div>
        <div style={{ color: theme.textSecondary }}>
          下方是主机报告的插件。只有已适配命名提示段的插件可选；勾选后，只有会话提供了对应提示段，才会注入。这里不会安装插件或启用工具。
        </div>
        <div role="group" aria-label="插件提示贡献" style={{ display: 'grid', gap: 4, maxHeight: 200, overflowY: 'auto' }}>
          {!catalog.available.length && <span style={{ color: theme.textSecondary }}>主机当前没有报告插件，仍可单独设置人设注入。</span>}
          {contributionRows(catalog).map(item => {
            const checked = selection.plugins.includes(item.id)
            return <label key={item.id} style={{ ...row, overflowWrap: 'anywhere' }}>
              <input type="checkbox" checked={checked}
                disabled={saving || (!checked && (item.supported === false || selection.plugins.length >= CONTRIBUTION_LIMIT))}
                onChange={() => edit(toggleContribution(selection, item))} />
              {item.label}{item.label !== item.id && <small style={{ color: theme.textSecondary }}>{item.id}</small>}
              {item.supported === false && <small>{item.reason || '此贡献不支持裸模注入'}{checked && '；可取消原选择'}</small>}
            </label>
          })}
        </div>
        {selection.plugins.length >= CONTRIBUTION_LIMIT && <div role="status">
          最多可选 {CONTRIBUTION_LIMIT} 项提示贡献；如需新增，请先取消一项。
        </div>}
        <div style={row}>
          <button type="button" style={{ ...button, background: theme.brandSoft }} disabled={!dirty || saving}
            onClick={() => void save()}>{saving ? '保存中…' : '保存注入选择'}</button>
          {!error && <button type="button" style={button} disabled={dirty || saving} onClick={reload}>刷新贡献列表</button>}
          {dirty && <button type="button" style={button} disabled={saving} onClick={() => setDraft(null)}>撤销未保存更改</button>}
        </div>
      </>}
      {error && <div role="alert" style={{ ...row, overflowWrap: 'anywhere' }}>
        {error}<button type="button" style={button} disabled={saving} onClick={reload}>
          {dirty ? '放弃草稿并重新读取' : '重新读取'}
        </button>
      </div>}
      {notice && <div role="status">{notice}</div>}
    </section>
  )
}
