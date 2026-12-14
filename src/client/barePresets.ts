const labels = {
  'bare-tools': '裸模 · 工具模式',
  'bare-ptc': '裸模 · PTC 模式',
} as const

export function barePresetLabel(id?: string | null): string | null {
  return id && Object.hasOwn(labels, id) ? labels[id as keyof typeof labels] : null
}
