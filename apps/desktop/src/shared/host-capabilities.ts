import { z } from 'zod'

export const HostCapabilities = z.object({
  drive: z.boolean(),
  passages: z.boolean().optional(),
  embeddedEditor: z.boolean(),
  nativeBrowserViews: z.boolean(),
  streamedBrowser: z.boolean(),
  detachedWindows: z.boolean(),
  globalTerminal: z.boolean(),
  ownTheme: z.boolean(),
  railOnRight: z.boolean(),
})

export type HostCapabilities = z.infer<typeof HostCapabilities>

export const DESKTOP_CAPABILITIES: HostCapabilities = {
  drive: true,
  embeddedEditor: true,
  nativeBrowserViews: true,
  streamedBrowser: false,
  detachedWindows: true,
  globalTerminal: true,
  ownTheme: true,
  railOnRight: false,
}

export const EXTENSION_CAPABILITIES: HostCapabilities = {
  drive: false,
  embeddedEditor: false,
  nativeBrowserViews: false,
  streamedBrowser: true,
  detachedWindows: false,
  globalTerminal: false,
  ownTheme: false,
  railOnRight: true,
}
