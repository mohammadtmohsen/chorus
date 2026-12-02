import { errorMessage } from '@/i18n/errors'
import { useTranslation } from 'react-i18next'
import { useEffect, useRef, useState } from 'react'
import type { DriveFileFull } from '@chorus/drive-protocol'
import { useConvertFile } from '@/queries/driveQueries/driveQueries'
import { conversionAttemptKey, FileConversionAttempt } from './fileConversion'

export const useFileConversion = (file: DriveFileFull | undefined) => {
  const { t: translate } = useTranslation()
  const [attempts] = useState(() => new FileConversionAttempt())
  const [, refresh] = useState(0)
  const { mutateAsync } = useConvertFile()
  const key = conversionAttemptKey(file)
  const id = file?.id
  const currentKey = useRef(key)
  currentKey.current = key

  useEffect(() => {
    const ticket = attempts.begin(key)
    if (!ticket || !id) return undefined
    void mutateAsync(id).catch((error: unknown) => {
      if (currentKey.current !== ticket.key) return
      if (attempts.fail(ticket, errorMessage(error, translate('errors.convertFailed')))) {
        refresh((previous) => previous + 1)
      }
    })
    return () => {
      attempts.cancel(ticket)
    }
  }, [attempts, key, id, mutateAsync, translate])

  return { needsConversion: key !== null, error: attempts.errorFor(key) }
}
