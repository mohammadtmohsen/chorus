import { z } from 'zod'

export const PASSAGE_MAX_LENGTH = 20_000
export const PASSAGES_PER_MESSAGE = 10
export const PASSAGES_MESSAGE_BUDGET = 40_000

export const AttributedPassage = z.object({
  sourceConversationId: z.string(),
  sourceTitle: z.string(),
  verified: z.boolean(),
  text: z.string().min(1).max(PASSAGE_MAX_LENGTH),
  passedAt: z.number().int(),
})
export type AttributedPassage = z.infer<typeof AttributedPassage>

export interface PassageHead {
  passageId: string
  sourceTitle: string
  sourceProjectId: string
  verified: boolean
  length: number
  createdAt: number
}
