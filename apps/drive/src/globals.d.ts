import type { ChorusDriveBridge } from '@chorus/drive-protocol'

declare global {
  interface Window {
    chorusDrive: ChorusDriveBridge
    EXCALIDRAW_ASSET_PATH: string
  }
}

export {}
