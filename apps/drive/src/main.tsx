import { TranslatedError } from '@/i18n/errors'
import i18n from '@/i18n'
import { useTranslation } from 'react-i18next'
import { createRoot } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { lazy, Suspense } from 'react'
import AppShell from './AppShell'
import { queryClient } from '@/utils/query/queryClient'
import { ConfirmProvider, ToastContainer } from '@/utils/toast/toast'
import { connectDriveBridge } from '@/storage/service'
import { connectDriveCache } from '@/queries/driveQueries/driveCache'
import { usePathname } from '@/routing/navigation'
import './index.css'

window.EXCALIDRAW_ASSET_PATH = '/excalidraw-assets/'
if (window.location.pathname === '/')
  window.history.replaceState(null, '', `/drive${window.location.search}`)
connectDriveCache(queryClient)
connectDriveBridge(window.chorusDrive)

const Drive = lazy(() => import('@/routes/drive/Drive'))
const DriveDetail = lazy(() => import('@/routes/drive/DriveDetail'))
const Routes = () => {
  const { t: translate } = useTranslation()
  const pathname = usePathname()
  return (
    <AppShell>
      <Suspense fallback={<div className="p-3 text-textMuted">{translate('common.loading')}</div>}>
        {pathname === '/drive' || pathname === '/drive/' ? <Drive /> : <DriveDetail />}
      </Suspense>
    </AppShell>
  )
}
const root = document.getElementById('root')
if (!root) throw new TranslatedError(i18n.t('errors.rootMissing'))
createRoot(root).render(
  <ConfirmProvider>
    <QueryClientProvider client={queryClient}>
      <Routes />
    </QueryClientProvider>
    <ToastContainer />
  </ConfirmProvider>
)
