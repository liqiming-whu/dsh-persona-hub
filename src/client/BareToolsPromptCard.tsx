import React, { useEffect, useState } from 'react'
import { DSH_TOKENS } from './HubPanel.tsx'
import { barePresetLabel } from './barePresets.ts'
import {
  postHubSwitch,
  postSessionBareToolsPrompt,
  type HubStatusPayload,
} from './status.ts'

const BADGE_STYLES = {
  emerald: {
    bg: 'color-mix(in srgb, #10b981 18%, transparent)',
    color: 'color-mix(in srgb, #10b981 65%, var(--dsw-alias-label-primary, #d1fae5))',
    border: 'color-mix(in srgb, #10b981 42%, transparent)',
  },
  indigo: {
    bg: 'color-mix(in srgb, #6366f1 18%, transparent)',
    color: 'color-mix(in srgb, #6366f1 55%, var(--dsw-alias-label-primary, #e0e7ff))',
    border: 'color-mix(in srgb, #6366f1 42%, transparent)',
  },
  amber: {
    bg: 'color-mix(in srgb, #f59e0b 18%, transparent)',
    color: 'color-mix(in srgb, #f59e0b 65%, var(--dsw-alias-label-primary, #fef3c7))',
    border: 'color-mix(in srgb, #f59e0b 42%, transparent)',
  },
}

export interface BareToolsPromptCardProps {
  sessionId?: string
  statusData: HubStatusPayload | null
  collapsible?: boolean
  defaultOpen?: boolean
  onToast?: (msg: string) => void
}

export function BareToolsPromptCard({
  sessionId,
  statusData,
  collapsible = false,
  defaultOpen = true,
  onToast,
}: BareToolsPromptCardProps) {
  const isSession = Boolean(sessionId)
  const presetLabel = barePresetLabel(statusData?.sessionPreset)
  const isBareToolsSession = isSession && presetLabel !== null
  const globalPrompt = statusData?.settings.bareToolsPrompt ?? ''
  const sessionOverride = statusData?.sessionBareToolsPrompt ?? null
  const effectivePrompt = isSession
    ? (statusData?.effectiveBareToolsPrompt ?? globalPrompt)
    : globalPrompt
  const canEditSession = !!statusData && (!isSession || statusData.sessionAvailable)

  const [open, setOpen] = useState(defaultOpen)
  const [draft, setDraft] = useState(effectivePrompt)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    setDraft(effectivePrompt)
  }, [effectivePrompt, sessionId])

  useEffect(() => {
    if (isBareToolsSession) setOpen(true)
  }, [isBareToolsSession])

  const dirty = draft !== effectivePrompt
  const trimmedLen = draft.trim().length
  const activeBadge = effectivePrompt.trim().length > 0
    ? { label: `已自定义（${effectivePrompt.trim().length} 字）`, ...BADGE_STYLES.emerald }
    : { label: '无额外要求', ...BADGE_STYLES.indigo }

  const handleSaveSession = async (nextPrompt: string | null) => {
    if (!sessionId || !canEditSession || saving) return
    setSaving(true)
    try {
      const result = await postSessionBareToolsPrompt(sessionId, nextPrompt)
      setDraft(result.effectiveBareToolsPrompt ?? result.settings.bareToolsPrompt ?? '')
      if (nextPrompt === null) onToast?.('已恢复跟随裸模默认额外要求')
      else if (nextPrompt.trim() === '') onToast?.('已清空当前会话的额外要求')
      else onToast?.('已保存当前会话的额外要求')
    } catch {
      onToast?.('保存失败，请重试')
    } finally {
      setSaving(false)
    }
  }

  const handleSaveGlobal = async (nextPrompt: string) => {
    if (!statusData || saving) return
    setSaving(true)
    try {
      const result = await postHubSwitch({ bareToolsPrompt: nextPrompt })
      if (!isSession) setDraft(result.settings.bareToolsPrompt ?? '')
      if (nextPrompt.trim() === '') onToast?.('已清空裸模预设的默认额外要求')
      else onToast?.('已保存裸模预设的默认额外要求')
    } catch {
      onToast?.('保存失败，请重试')
    } finally {
      setSaving(false)
    }
  }

  const btnStyle: React.CSSProperties = {
    fontSize: 11.5,
    fontWeight: 600,
    padding: '5px 10px',
    borderRadius: 7,
    border: `1px solid ${DSH_TOKENS.borderStrong}`,
    background: DSH_TOKENS.bgSurface,
    color: DSH_TOKENS.textPrimary,
    cursor: saving ? 'default' : 'pointer',
  }

  const primaryBtnStyle: React.CSSProperties = {
    ...btnStyle,
    border: `1px solid ${DSH_TOKENS.brand}`,
    background: DSH_TOKENS.brandSoft,
  }

  return (
    <div
      data-dsh-part="bare-tools-prompt-card"
      style={{
        background: DSH_TOKENS.bgCard,
        border: isBareToolsSession
          ? `1.5px solid ${DSH_TOKENS.brand}`
          : `1px solid ${DSH_TOKENS.borderStrong}`,
        borderRadius: 14,
        padding: 14,
        color: DSH_TOKENS.textPrimary,
        boxShadow: '0 2px 12px rgba(0, 0, 0, 0.08)',
        display: 'flex',
        flexDirection: 'column',
        gap: 9,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 12.5, fontWeight: 700, color: DSH_TOKENS.textPrimary }}>
            {isSession ? `${presetLabel ?? '裸模预设'} · 会话额外要求` : '裸模额外要求 · 共用默认提示词'}
          </span>
          {isBareToolsSession && (
            <span
              style={{
                fontSize: 10.5,
                fontWeight: 700,
                padding: '2px 7px',
                borderRadius: 999,
                background: BADGE_STYLES.amber.bg,
                color: BADGE_STYLES.amber.color,
                border: `1px solid ${BADGE_STYLES.amber.border}`,
              }}
            >
              当前会话生效中
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span
            style={{
              fontSize: 10.5,
              fontWeight: 600,
              padding: '2px 8px',
              borderRadius: 999,
              background: activeBadge.bg,
              color: activeBadge.color,
              border: `1px solid ${activeBadge.border}`,
            }}
          >
            {activeBadge.label}
          </span>
          {collapsible && !isBareToolsSession && (
            <button
              type="button"
              onClick={() => setOpen(v => !v)}
              style={{ ...btnStyle, padding: '2px 8px', fontSize: 11 }}
            >
              {open ? '收起' : '展开配置'}
            </button>
          )}
        </div>
      </div>

      {open && (
        <>
          <div style={{ fontSize: 11.5, color: DSH_TOKENS.textSecondary, lineHeight: 1.5 }}>
            {isSession
              ? `${isBareToolsSession ? '' : '此设置只在三种裸模预设中生效。'}${sessionOverride !== null ? '当前会话使用独立的额外要求。' : '当前会话跟随默认的额外要求。'}`
              : '工具清单、PTC 和 OPS-PTC 三个裸模预设共用此默认值；可在会话右侧栏单独覆盖。'}
            {' '}留空只表示不添加额外要求，不会关闭已选的人设或插件提示。PTC 和 OPS-PTC 仍保留调用工具所需的说明。
            {isSession && ' 人设与插件提示在「设置 → 人设控制台 → 裸模提示词注入」中选择，不用复制到这里。'}
          </div>

          <textarea
            value={draft}
            disabled={saving || !canEditSession}
            onChange={e => setDraft(e.target.value)}
            rows={isBareToolsSession || !isSession ? 5 : 4}
            placeholder="额外要求（可选），例如：先给结论，再解释原因。"
            aria-label={isSession ? '裸模当前会话额外要求' : '裸模共用默认额外要求'}
            style={{
              width: '100%',
              boxSizing: 'border-box',
              resize: 'vertical',
              minHeight: 78,
              maxHeight: 320,
              padding: '8px 10px',
              borderRadius: 9,
              border: `1px solid ${DSH_TOKENS.borderStrong}`,
              background: DSH_TOKENS.bgSurface,
              color: DSH_TOKENS.textPrimary,
              fontFamily: 'inherit',
              fontSize: 12,
              lineHeight: 1.5,
            }}
          />

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 6,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              {isSession ? (
                <>
                  <button
                    type="button"
                    disabled={saving || !canEditSession || (!dirty && sessionOverride !== null)}
                    onClick={() => void handleSaveSession(draft)}
                    style={{
                      ...primaryBtnStyle,
                      opacity: saving || !canEditSession || (!dirty && sessionOverride !== null) ? 0.55 : 1,
                    }}
                  >
                    保存至当前会话
                  </button>
                  <button
                    type="button"
                    disabled={saving || draft === globalPrompt}
                    onClick={() => void handleSaveGlobal(draft)}
                    style={{
                      ...btnStyle,
                      opacity: saving || draft === globalPrompt ? 0.55 : 1,
                    }}
                  >
                    设为默认
                  </button>
                  <button
                    type="button"
                    disabled={saving || !canEditSession || (effectivePrompt === '' && draft === '' && sessionOverride !== null)}
                    onClick={() => void handleSaveSession('')}
                    style={{
                      ...btnStyle,
                      opacity: saving || !canEditSession ? 0.55 : 1,
                    }}
                  >
                    清空会话额外要求
                  </button>
                  {sessionOverride !== null && (
                    <button
                      type="button"
                      disabled={saving || !canEditSession}
                      onClick={() => void handleSaveSession(null)}
                      style={btnStyle}
                    >
                      恢复跟随默认
                    </button>
                  )}
                </>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={saving || !dirty}
                    onClick={() => void handleSaveGlobal(draft)}
                    style={{
                      ...primaryBtnStyle,
                      opacity: saving || !dirty ? 0.55 : 1,
                    }}
                  >
                    保存默认额外要求
                  </button>
                  <button
                    type="button"
                    disabled={saving || (globalPrompt === '' && draft === '')}
                    onClick={() => void handleSaveGlobal('')}
                    style={{
                      ...btnStyle,
                      opacity: saving || (globalPrompt === '' && draft === '') ? 0.55 : 1,
                    }}
                  >
                    清空默认额外要求
                  </button>
                </>
              )}
            </div>
            <span style={{ fontSize: 11, color: DSH_TOKENS.textTertiary }}>
              {trimmedLen > 0 ? `${trimmedLen} 字` : '未填写额外要求'}
              {dirty ? ' · 未保存' : ''}
            </span>
          </div>
        </>
      )}
    </div>
  )
}
