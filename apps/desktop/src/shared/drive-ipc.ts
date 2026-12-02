import { z } from 'zod'

export const DRIVE_GEOMETRY_CHANNEL = 'drive:geometry'
export const DRIVE_VIEW_ID = 'chorus-drive-view'

export const DriveGeometry = z
  .object({
    revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    active: z.boolean(),
    rect: z
      .object({
        x: z.number().min(-100_000).max(100_000),
        y: z.number().min(-100_000).max(100_000),
        width: z.number().min(0).max(100_000),
        height: z.number().min(0).max(100_000),
      })
      .strict(),
  })
  .strict()

export type DriveGeometry = z.infer<typeof DriveGeometry>
export const DriveGeometryReply = z.object({ ok: z.literal(true) }).strict()

export interface DriveShellApi {
  readonly setDriveGeometry: (request: DriveGeometry) => Promise<{ ok: true }>
}
