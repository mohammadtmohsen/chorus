import type { ReactNode } from 'react'
import {
  File as FileIcon,
  FileImage,
  FileJson,
  FileSpreadsheet,
  FileText,
  FileType,
  NotebookTabs,
} from 'lucide-react'
import type { DriveSurface } from '@/types/drive'

export const surfaceIcon = (surface: DriveSurface): ReactNode => {
  switch (surface) {
    case 'pdf':
      return <FileType className="h-4 w-4 text-danger" />
    case 'image':
      return <FileImage className="h-4 w-4 text-primary" />
    case 'text':
      return <FileText className="h-4 w-4 text-textSecondary" />
    case 'md':
      return <FileText className="h-4 w-4 text-accent" />
    case 'json':
      return <FileJson className="h-4 w-4 text-accent" />
    case 'word':
      return <FileText className="h-4 w-4 text-primary" />
    case 'excel':
      return <FileSpreadsheet className="h-4 w-4 text-success" />
    case 'notebook':
      return <NotebookTabs className="h-4 w-4 text-primary" />
    case 'diagram':
    case 'other':
      return <FileIcon className="h-4 w-4 text-textMuted" />
  }
}
