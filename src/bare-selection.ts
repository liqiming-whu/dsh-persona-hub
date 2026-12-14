// The Host loads the bundle and the two preset entries separately. Share only
// name readers, keyed by the owning Cordis root or the exact preset generation.
export const LIMITED_TOOL_CAP = 128
export const LIMITED_TOOL_SELECTION = Symbol.for('dsh-persona-hub.limitedToolSelection')
const CANDIDATES = Symbol.for('dsh-persona-hub.limitedToolCandidates')
type Names = () => readonly string[]
type Selection = Names & { ready(): Promise<void> }
const g = globalThis as typeof globalThis & {
  [LIMITED_TOOL_SELECTION]?: WeakMap<object, Selection>
  [CANDIDATES]?: WeakMap<object, Names>
}
export const selections = g[LIMITED_TOOL_SELECTION] ??= new WeakMap<object, Selection>()
export const candidates = g[CANDIDATES] ??= new WeakMap<object, Names>()

export function selectable(name: unknown): name is string {
  return typeof name === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(name) && name !== 'run_code' && !name.startsWith('ops_')
}
