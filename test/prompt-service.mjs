import { checkSessionLog } from '@deepseek-ai/dsh-session'
import { ArraySessionData, SessionDataService } from '@deepseek-ai/dsh-session-data'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'

// Supply RC1's projection registry without access to any persisted sessions.
class TestSessionData extends SessionDataService {
  async createData() { throw new Error('Unexpected session creation') }
  async open() { throw new Error('Unexpected session read') }
}

export async function mountPrompt(ctx) {
  await ctx.plugin(TestSessionData).await()
  await ctx.plugin(SessionProjectionRegistry).await()
  const prompt = ctx.plugin(SystemPrompt)
  await prompt.await()
  return prompt
}

export function memorySession(ctx, id) {
  const data = new ArraySessionData(checkSessionLog(id, undefined, [], 0, 'snapshot'), ctx.sessionData)
  const session = ctx.sessions.prepare(data, { mode: 'create' })
  ctx.effect(() => ctx.sessions.enter(session))
  ctx.sessions.announce(session)
  return session
}
