import type { AssembleContext } from '@deepseek-ai/dsh-system-prompt'

/**
 * Freeze one plugin contribution for an explicit turn signal and scope.
 *
 * DSH may evaluate a context both at assembly and again at admission. Always
 * return the complete cached text, including empty text: returning '' merely
 * because this is a later step would remove it from the Host's full snapshot.
 * No event-log scans, synthetic turn ids, timers, or global current-session state.
 */
export function createTurnTextCache() {
  const scopes = new WeakMap<object, WeakMap<AbortSignal, { revision: string; text: string }>>()
  return (assembly: AssembleContext, revision: string, compose: () => string): string => {
    const { scope, signal } = assembly
    // Previews and older hosts without explicit turn identity stay live rather
    // than accidentally retaining one session's text indefinitely.
    if (!scope || typeof scope !== 'object' || !signal) return compose()
    let turns = scopes.get(scope)
    if (!turns) {
      turns = new WeakMap()
      scopes.set(scope, turns)
    }
    const cached = turns.get(signal)
    if (cached?.revision === revision) return cached.text
    const text = compose()
    turns.set(signal, { revision, text })
    return text
  }
}
