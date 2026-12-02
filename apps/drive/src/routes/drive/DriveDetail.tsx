import { errorMessage } from '@/i18n/errors'
import { useTranslation } from 'react-i18next'
import { lazy, Suspense, useCallback, useRef } from 'react'
import { useParams, useRouter } from '@/routing/navigation'
import { driveHref } from '@/routing/search'
import { ArrowLeft, Download } from 'lucide-react'
import { ImageViewer } from '@/components/ui/atoms/ImageViewer'
import { TextViewer } from '@/components/ui/atoms/TextViewer'
import { Button, Card } from '@/components/ui'
import { useDriveFile, useUpdateFile } from '@/queries/driveQueries/driveQueries'
import { useFileObjectUrl, downloadFile } from '@/utils/blobUrl'
import { useFileConversion } from '@/routes/drive/useFileConversion'
import { retainDetailFile } from '@/routes/drive/detailFile'
import { EditorSession } from '@/routes/drive/editors/EditorSession'
import type { DriveFileFull } from '@chorus/drive-protocol'

const DocumentEditor = lazy(() => import('@/routes/drive/editors/DocumentEditor'))

const DiagramEditorScreen = lazy(() => import('@/routes/drive/editors/DiagramEditorScreen'))

const SheetEditorScreen = lazy(() => import('@/routes/drive/editors/SheetEditorScreen'))

const JsonEditor = lazy(() => import('@/routes/drive/editors/JsonEditor'))

const MdEditor = lazy(() => import('@/routes/drive/editors/MdEditor'))

const NotebookEditor = lazy(() => import('@/routes/drive/editors/NotebookEditor'))

const PdfReader = lazy(() =>
  import('@/components/ui/atoms/PdfReader').then((m) => ({ default: m.PdfReader }))
)

const EditorFallback = ({ label }: { label: string }) => (
  <div className="flex h-full items-center justify-center text-textMuted">{label}</div>
)

const extOf = (name: string): string => {
  const i = name.lastIndexOf('.')
  return i < 0 ? '' : name.slice(i).toLowerCase()
}

const DriveDetail = () => {
  const { t: translate } = useTranslation()
  const router = useRouter()
  const { id } = useParams()
  const fileQuery = useDriveFile(id)
  const updateFileMut = useUpdateFile()
  const remembered = useRef<DriveFileFull | undefined>(undefined)
  const file = retainDetailFile(id, remembered.current, fileQuery.data)
  remembered.current = file
  const { needsConversion, error: convertError } = useFileConversion(file)
  const objectUrl = useFileObjectUrl(id)

  const close = useCallback(() => {
    const folderId = file?.folderId
    router.push(driveHref(folderId))
  }, [router, file?.folderId])

  const handleSaveContent = useCallback(
    async (content: unknown, opts?: { ifMatchContentRevision?: number }) => {
      return updateFileMut.mutateAsync({
        id,
        patch: { inlineContent: content },
        ...(opts?.ifMatchContentRevision !== undefined
          ? { contentRevision: opts.ifMatchContentRevision }
          : {}),
      })
    },
    [id, updateFileMut]
  )

  const renderFile = () => {
    if (fileQuery.isLoading && !file) {
      return (
        <div className="flex h-full items-center justify-center text-textMuted">
          {translate('common.loading')}
        </div>
      )
    }

    if (!file) {
      return (
        <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-danger">
          <span>{errorMessage(fileQuery.error, translate('errors.fileNotFound'))}</span>
          <Button type="button" variant="secondary" onClick={close}>
            <ArrowLeft className="mr-1 h-4 w-4" /> {translate('drive.backToDrive')}
          </Button>
        </div>
      )
    }

    if (needsConversion && !convertError) {
      return (
        <div className="flex h-full items-center justify-center text-textMuted">
          {translate('drive.loadingFile')}
        </div>
      )
    }
    if (needsConversion && convertError) {
      return (
        <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-danger">
          <span>{convertError}</span>
          <Button type="button" variant="secondary" onClick={close}>
            <ArrowLeft className="mr-1 h-4 w-4" /> {translate('drive.backToDrive')}
          </Button>
        </div>
      )
    }

    if (file.surface === 'word') {
      return (
        <Suspense fallback={<EditorFallback label={translate('drive.loadingEditor')} />}>
          <EditorSession key={`${file.id}:${file.surface}`} file={file} onSave={handleSaveContent}>
            {(contentProps) => <DocumentEditor {...contentProps} />}
          </EditorSession>
        </Suspense>
      )
    }
    if (file.surface === 'diagram') {
      return (
        <Suspense fallback={<EditorFallback label={translate('drive.loadingDiagramEditor')} />}>
          <EditorSession key={`${file.id}:${file.surface}`} file={file} onSave={handleSaveContent}>
            {(contentProps) => <DiagramEditorScreen {...contentProps} />}
          </EditorSession>
        </Suspense>
      )
    }
    if (file.surface === 'excel') {
      return (
        <Suspense fallback={<EditorFallback label={translate('drive.loadingSheetEditor')} />}>
          <EditorSession key={`${file.id}:${file.surface}`} file={file} onSave={handleSaveContent}>
            {(contentProps) => <SheetEditorScreen {...contentProps} />}
          </EditorSession>
        </Suspense>
      )
    }
    if (file.surface === 'json') {
      return (
        <Suspense fallback={<EditorFallback label={translate('drive.loadingEditor')} />}>
          <EditorSession key={`${file.id}:${file.surface}`} file={file} onSave={handleSaveContent}>
            {(contentProps) => <JsonEditor {...contentProps} />}
          </EditorSession>
        </Suspense>
      )
    }
    if (file.surface === 'md') {
      return (
        <Suspense fallback={<EditorFallback label={translate('drive.loadingMarkdownEditor')} />}>
          <EditorSession key={`${file.id}:${file.surface}`} file={file} onSave={handleSaveContent}>
            {(contentProps) => <MdEditor {...contentProps} />}
          </EditorSession>
        </Suspense>
      )
    }
    if (file.surface === 'notebook') {
      return (
        <Suspense fallback={<EditorFallback label={translate('drive.loadingNotebook')} />}>
          <EditorSession key={`${file.id}:${file.surface}`} file={file} onSave={handleSaveContent}>
            {(contentProps) => <NotebookEditor {...contentProps} />}
          </EditorSession>
        </Suspense>
      )
    }

    const isViewable = file.surface === 'pdf' || file.surface === 'image' || file.surface === 'text'
    if (isViewable && !objectUrl) {
      return (
        <div className="flex h-full items-center justify-center text-textMuted">
          {translate('drive.loadingFile')}
        </div>
      )
    }

    if (file.surface === 'pdf' && objectUrl) {
      return (
        <Suspense fallback={<EditorFallback label={translate('drive.loadingPdfViewer')} />}>
          <PdfReader url={objectUrl} name={file.name} onClose={close} />
        </Suspense>
      )
    }
    if (file.surface === 'image' && objectUrl) {
      return <ImageViewer url={objectUrl} name={file.name} onClose={close} />
    }
    if (file.surface === 'text' && objectUrl) {
      return <TextViewer url={objectUrl} name={file.name} ext={extOf(file.name)} onClose={close} />
    }

    return (
      <div className="mx-auto mt-3 max-w-md">
        <Card padding="lg" className="text-center">
          <div className="text-xs uppercase tracking-[0.24em] text-primary">
            {translate('common.drive')}
          </div>
          <h2 className="mt-3 text-base font-semibold text-textPrimary">{file.name}</h2>
          <p className="mt-2 text-sm text-textMuted">
            {translate('drive.noViewerForThisFileTypeYetDownloadToOpenItLocally')}
          </p>
          <div className="mt-3 flex justify-center gap-2">
            <Button type="button" variant="secondary" onClick={close}>
              <ArrowLeft className="mr-1 h-4 w-4" /> {translate('common.back')}
            </Button>
            <Button type="button" onClick={() => void downloadFile(file.id)}>
              <Download className="h-4 w-4" /> {translate('common.download')}
            </Button>
          </div>
        </Card>
      </div>
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {file && fileQuery.error && (
        <div
          role="alert"
          className="shrink-0 border-b border-danger/40 bg-danger/10 px-3 py-2 text-xs text-textPrimary"
        >
          {translate('drive.draftKept', { message: errorMessage(fileQuery.error) })}
        </div>
      )}
      <div key="drive-file-content" className="relative min-h-0 flex-1">
        {renderFile()}
      </div>
    </div>
  )
}

export default DriveDetail
