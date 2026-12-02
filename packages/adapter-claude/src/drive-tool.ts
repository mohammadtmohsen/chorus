import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import {
  DRIVE_NAMESPACE_DESCRIPTION,
  DRIVE_READ_TOOL_NAMES,
  DRIVE_TOOL_DESCRIPTIONS,
  DRIVE_TOOL_INPUT_SCHEMAS,
  DRIVE_TOOL_NAMES,
  DRIVE_TOOL_NAMESPACE,
  DRIVE_TOOL_SHAPES,
  driveToolNames,
  boundFailure,
  runDriveTool,
  type DriveAccess,
} from '@chorus/agent-protocol'

const CALL_PARAMS = z
  .object({
    name: z.string().min(1),
    arguments: z.unknown().optional(),
    _meta: z.unknown().optional(),
  })
  .strict()

const answer = (
  access: DriveAccess,
  name: string,
  args: unknown
): Promise<{ content: { type: 'text'; text: string }[]; isError?: boolean }> => {
  const result = runDriveTool(access, name, args)
  return Promise.resolve({
    content: [{ type: 'text', text: result.text }],
    ...(result.ok ? {} : { isError: true }),
  })
}

export function driveTools(access: DriveAccess) {
  return driveToolNames(access).map((name) =>
    tool(name, DRIVE_TOOL_DESCRIPTIONS[name], DRIVE_TOOL_SHAPES[name], (args) =>
      answer(access, name, args)
    )
  )
}

export function driveMcpServer(
  access: DriveAccess | undefined
): Record<string, ReturnType<typeof createSdkMcpServer>> | undefined {
  if (access === undefined) return undefined
  const definitions = driveTools(access)
  const sdk = createSdkMcpServer({
    name: DRIVE_TOOL_NAMESPACE,
    version: '1.0.0',
    instructions: DRIVE_NAMESPACE_DESCRIPTION,
    tools: definitions,
  })
  sdk.instance.server.setRequestHandler(
    z.object({ method: z.literal('tools/list'), params: z.unknown().optional() }),
    () => ({
      tools: driveToolNames(access).map((name) => {
        const definition = definitions.find((entry) => entry.name === name)
        return {
          name,
          description: definition?.description ?? DRIVE_TOOL_DESCRIPTIONS[name],
          inputSchema: DRIVE_TOOL_INPUT_SCHEMAS[name],
          ...(definition?.annotations === undefined ? {} : { annotations: definition.annotations }),
          ...(definition?._meta === undefined ? {} : { _meta: definition._meta }),
        }
      }),
    })
  )
  sdk.instance.server.setRequestHandler(
    z.object({ method: z.literal('tools/call'), params: z.unknown().optional() }),
    ({ params }) => {
      const parsed = CALL_PARAMS.safeParse(params)
      if (!parsed.success) {
        return {
          content: [
            {
              type: 'text' as const,
              text: boundFailure(
                `Invalid Drive tool call: ${parsed.error.issues.map((issue) => `${issue.path.map(String).join('.')}: ${issue.message}`).join('; ')}`
              ),
            },
          ],
          isError: true,
        }
      }
      return answer(access, parsed.data.name, parsed.data.arguments)
    }
  )
  return { [DRIVE_TOOL_NAMESPACE]: sdk }
}

export const DRIVE_READ_TOOL_IDS: ReadonlySet<string> = new Set(
  DRIVE_READ_TOOL_NAMES.map((name) => `mcp__${DRIVE_TOOL_NAMESPACE}__${name}`)
)

export const DRIVE_TOOL_IDS: ReadonlySet<string> = new Set(
  DRIVE_TOOL_NAMES.map((name) => `mcp__${DRIVE_TOOL_NAMESPACE}__${name}`)
)
