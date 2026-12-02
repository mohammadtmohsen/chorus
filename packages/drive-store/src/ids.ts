import { randomBytes } from 'node:crypto'

const HEX24 = /^[a-f\d]{24}$/i

export const isValidObjectId = (id: unknown): id is string =>
  typeof id === 'string' && HEX24.test(id)

export const newId = (): string =>
  (Math.floor(Date.now() / 1000) >>> 0).toString(16).padStart(8, '0') +
  randomBytes(8).toString('hex')
