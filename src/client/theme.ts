// Derive tints from the RC1 theme aliases so custom themes and dark mode stay in sync.
export const DSH_TOKENS = {
  textPrimary: 'var(--dsw-alias-label-primary)',
  textSecondary: 'var(--dsw-alias-label-secondary)',
  textTertiary: 'var(--dsw-alias-state-idle-primary)',
  bgBase: 'var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-base))',
  bgCard: 'var(--dsw-alias-bg-layer-1)',
  bgSurface: 'var(--dsw-alias-bg-layer-2)',
  borderSubtle: 'var(--dsw-alias-border-l1)',
  borderStrong: 'var(--dsw-alias-border-l2)',
  brand: 'var(--dsw-alias-brand-primary)',
  brandSoft: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 16%, transparent)',
  success: 'var(--dsw-alias-state-success-primary)',
  warn: 'var(--dsw-alias-state-warn-primary)',
  error: 'var(--dsw-alias-state-error-primary)',
}

function tone(accent: string) {
  return {
    bg: `color-mix(in srgb, ${accent} 16%, transparent)`,
    color: `color-mix(in srgb, ${accent} 45%, ${DSH_TOKENS.textPrimary})`,
    border: `color-mix(in srgb, ${accent} 42%, transparent)`,
  }
}

export const TONE_STYLES = {
  indigo: tone(DSH_TOKENS.brand),
  amber: tone(DSH_TOKENS.warn),
  rose: tone(DSH_TOKENS.error),
  sky: tone(`color-mix(in srgb, ${DSH_TOKENS.brand} 70%, ${DSH_TOKENS.success})`),
  emerald: tone(DSH_TOKENS.success),
}
