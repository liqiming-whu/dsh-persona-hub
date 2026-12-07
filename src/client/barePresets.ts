const labels = {
  'bare-tools': '裸模 · 工具清单（最多 128）',
  'bare-ptc': '裸模 · PTC',
  'bare-ops-ptc': '裸模 · OPS-PTC',
} as const

export function barePresetLabel(id?: string | null): string | null {
  return id && Object.hasOwn(labels, id) ? labels[id as keyof typeof labels] : null
}
