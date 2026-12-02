import { defaultTheme } from '@univerjs/presets'

export const hubTheme = {
  ...defaultTheme,

  white: '#ffffff',
  black: '#000000',

  gray: {
    50: '#ffffff',
    100: '#e0e8ef',
    200: '#c4d6e3',
    300: '#a8bed1',
    400: '#7a8c9f',
    500: '#60738a',
    600: '#2d4a60',
    700: '#1d3a4f',
    800: '#10243a',
    900: '#0b1220',
  },

  primary: {
    50: '#001a20',
    100: '#003c4a',
    200: '#005e73',
    300: '#0083a0',
    400: '#00a8cd',
    500: '#00e5ff',
    600: '#33eaff',
    700: '#66efff',
    800: '#99f4ff',
    900: '#cdf9ff',
  },
}

export type HubTheme = typeof hubTheme
