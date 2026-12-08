import 'server-only'
import { createOpenAI } from '@ai-sdk/openai'
import { generateText, stepCountIs, type ModelMessage } from 'ai'
import { getAiEnv } from '@/lib/env'
import { logger } from '@/lib/logger'
import { buildSystemPrompt } from './system-prompt'
import { buildTools, type AgentContext } from './tools'

/**
 * One function, used by both the chat API route and the eval runner, so
 * evals test exactly what is deployed (ARCHITECTURE.md §2 design note).
 *
 * Cost control (see DECISIONS.md for the measured per-conversation cost):
 *  - a small model, set by OPENAI_MODEL;
 *  - at most 5 tool-calling steps per turn (stepCountIs(5));
 *  - history capped to the last 20 messages;
 *  - a customer message capped at 1000 characters before it reaches the model.
 */
const MAX_HISTORY_MESSAGES = 20
const MAX_MESSAGE_CHARS = 1000
const MAX_STEPS = 5

export interface AgentTurnInput {
  history: ModelMessage[]
  userMessage: string
  context: AgentContext
}

export interface AgentTurnResult {
  text: string
  toolCalls: { name: string; args: unknown; result: unknown }[]
}

let openai: ReturnType<typeof createOpenAI> | undefined
function getModel() {
  const { OPENAI_API_KEY, OPENAI_MODEL } = getAiEnv()
  openai ??= createOpenAI({ apiKey: OPENAI_API_KEY })
  return openai(OPENAI_MODEL)
}

export async function runAgent(input: AgentTurnInput): Promise<AgentTurnResult> {
  const userMessage = input.userMessage.slice(0, MAX_MESSAGE_CHARS)
  const history = input.history.slice(-MAX_HISTORY_MESSAGES)
  const tools = buildTools(input.context)

  try {
    const result = await generateText({
      model: getModel(),
      system: buildSystemPrompt(input.context.now.date),
      messages: [...history, { role: 'user', content: userMessage }],
      tools,
      stopWhen: stepCountIs(MAX_STEPS),
    })

    const toolCalls = result.steps.flatMap((step) =>
      step.toolCalls.map((call) => {
        const output = step.toolResults.find((r) => r.toolCallId === call.toolCallId)
        return {
          name: call.toolName,
          args: call.input,
          result: output?.output ?? null,
        }
      }),
    )

    return { text: result.text || 'Sorry, I was not able to respond. Please try again.', toolCalls }
  } catch (err) {
    logger.error('agent.run_failed', err)
    return {
      text: 'Sorry, something went wrong on my side. Please try again, or call our office on (555) 010-0100.',
      toolCalls: [],
    }
  }
}
