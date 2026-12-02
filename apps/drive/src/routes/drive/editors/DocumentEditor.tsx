import { errorMessage } from '@/i18n/errors'
import i18n from '@/i18n'
import { useTranslation } from 'react-i18next'
import type { EditorContentProps } from '@/routes/drive/editors/useConflictHold'
import { useCallback, useEffect, useRef, useState, useMemo } from 'react'
import {
  ReactNodeViewRenderer,
  type Editor,
  type NodeViewProps,
  NodeViewContent,
  NodeViewWrapper,
  useEditorState,
  useEditor,
  EditorContent,
} from '@tiptap/react'
import { Node as TiptapNode, Extension, mergeAttributes } from '@tiptap/core'
import { DOMSerializer } from '@tiptap/pm/model'
import Image from '@tiptap/extension-image'
import TableCellBase from '@tiptap/extension-table-cell'
import TableHeaderBase from '@tiptap/extension-table-header'
import { common, createLowlight } from 'lowlight'
import type { DriveFileFull } from '@/types/drive'
import {
  Check,
  Copy,
  Replace,
  Trash2,
  Download,
  Square,
  MessageSquare,
  Sheet as SheetIcon,
  Shapes as DiagramIcon,
  Quote,
  Type,
  Indent,
  Outdent,
  Rows2,
  Columns2,
  TableRowsSplit,
  TableColumnsSplit,
  Merge,
  PaintBucket as PaintBucketIcon,
} from 'lucide-react'
import { NodeSelection } from '@tiptap/pm/state'
import {
  LeftJustifyingIcon as AlignLeft,
  HorizontallyIcon as AlignCenter,
  RightJustifyingIcon as AlignRight,
  BoldIcon as Bold,
  ItalicIcon as Italic,
  UnderlineIcon,
  StrikethroughIcon as Strikethrough,
  CodeIcon as Code,
  SubscriptIcon,
  SuperscriptIcon,
  UnorderIcon as List,
  OrderIcon as ListOrdered,
  TodoListDoubleIcon as ListChecks,
  LinkIcon as Link2,
  UnlinkIcon as Link2Off,
  AddImageIcon as ImageIcon,
  TableIcon,
  AlignTextBothIcon as AlignJustify,
  BrushIcon as Paintbrush,
  ClearFormatDoubleIcon as Eraser,
  PaintBucketDoubleIcon as Highlighter,
  DividerIcon as Minus,
  UndoIcon as Undo,
  RedoIcon as Redo,
  CutIcon as CutGlyph,
  CopyIcon as CopyGlyph,
  PasteSpecialDoubleIcon as PasteGlyph,
  AlignTopIcon as AlignTop,
  VerticalCenterIcon as AlignMiddle,
  AlignBottomIcon as AlignBottom,
} from '@univerjs/icons'
import { Tooltip } from '@/components/ui'
import type { IWorkbookData } from '@univerjs/presets'
import { HubSheet } from '@/components/sheet/HubSheet'
import { HubDiagram, type HubDiagramScene } from '@/components/diagram/HubDiagram'
import {
  ToolbarButton,
  ToolbarSeparator,
  ToolbarMenu,
  ToolbarColorPicker,
  ToolbarTablePicker,
  OverflowToolbar,
} from '@/components/editor/toolbar'
import StarterKit from '@tiptap/starter-kit'
import { Table } from '@tiptap/extension-table'
import TableRow from '@tiptap/extension-table-row'
import TextAlign from '@tiptap/extension-text-align'
import { TextStyle } from '@tiptap/extension-text-style'
import { Color } from '@tiptap/extension-color'
import Highlight from '@tiptap/extension-highlight'
import TaskList from '@tiptap/extension-task-list'
import TaskItem from '@tiptap/extension-task-item'
import { FontFamily } from '@tiptap/extension-font-family'
import Subscript from '@tiptap/extension-subscript'
import Superscript from '@tiptap/extension-superscript'
import Placeholder from '@tiptap/extension-placeholder'
import CharacterCount from '@tiptap/extension-character-count'
import { CodeBlockLowlight } from '@tiptap/extension-code-block-lowlight'
import { EditorShell } from '@/routes/drive/editors/EditorShell'

const cellBackgroundColor = {
  default: null as string | null,
  parseHTML: (el: HTMLElement) => el.style.backgroundColor || null,
  renderHTML: (attrs: Record<string, unknown>) => {
    const v = attrs['backgroundColor']
    if (!v || typeof v !== 'string') return {}
    return { style: `background-color: ${v}` }
  },
}

const cellVerticalAlign = {
  default: null as string | null,
  parseHTML: (el: HTMLElement) => el.style.verticalAlign || null,
  renderHTML: (attrs: Record<string, unknown>) => {
    const v = attrs['verticalAlign']
    if (!v || typeof v !== 'string') return {}
    return { style: `vertical-align: ${v}` }
  },
}

const TableCell = TableCellBase.extend({
  addAttributes() {
    return {
      ...(this.parent?.() ?? {}),
      backgroundColor: cellBackgroundColor,
      verticalAlign: cellVerticalAlign,
    }
  },
})

const TableHeader = TableHeaderBase.extend({
  addAttributes() {
    return {
      ...(this.parent?.() ?? {}),
      backgroundColor: cellBackgroundColor,
      verticalAlign: cellVerticalAlign,
    }
  },
})

const lowlight = createLowlight(common)

const nodeToHtml = (editor: Editor, node: NodeViewProps['node']): string => {
  const serializer = DOMSerializer.fromSchema(editor.schema)
  const fragment = serializer.serializeNode(node)
  const wrapper = document.createElement('div')
  wrapper.appendChild(fragment)
  return wrapper.innerHTML
}

const nodeToText = (node: NodeViewProps['node']): string => {
  return node.textBetween(0, node.content.size, '\n', '\n')
}

const writeClipboardRich = async (text: string, html: string): Promise<boolean> => {
  try {
    const item = new ClipboardItem({
      'text/html': new Blob([html], { type: 'text/html' }),
      'text/plain': new Blob([text], { type: 'text/plain' }),
    })
    await navigator.clipboard.write([item])
    return true
  } catch {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      return false
    }
  }
}

const copyEditorSelection = async (editor: Editor, cut: boolean): Promise<boolean> => {
  try {
    const documentBefore = editor.state.doc
    const selection = editor.state.selection
    if (selection.empty) return false
    const serializer = DOMSerializer.fromSchema(editor.schema)
    const wrapper = document.createElement('div')
    wrapper.appendChild(serializer.serializeFragment(selection.content().content))
    const text = documentBefore.textBetween(selection.from, selection.to, '\n', '\n')
    const copied = await writeClipboardRich(text, wrapper.innerHTML)
    if (copied && cut && !editor.isDestroyed && editor.state.doc.eq(documentBefore)) {
      editor.commands.deleteRange({ from: selection.from, to: selection.to })
    }
    return copied
  } catch {
    return false
  }
}

const CodeBlockView = ({ node, editor }: NodeViewProps) => {
  const { t: translate } = useTranslation()
  const [copied, setCopied] = useState(false)
  const onCopy = useCallback(() => {
    const text = node.textContent
    const html = nodeToHtml(editor, node)
    void writeClipboardRich(text, html).then((ok) => {
      if (!ok) return undefined
      setCopied(true)
      window.setTimeout(() => {
        setCopied(false)
      }, 1500)
    })
  }, [node, editor])
  return (
    <NodeViewWrapper className="hub-rt-codeblock-wrapper relative my-3">
      <button
        type="button"
        contentEditable={false}
        onClick={onCopy}
        aria-label={translate('document.copyCode')}
        title={copied ? translate('common.copied') : translate('document.copyCode')}
        className="hub-rt-copybtn"
      >
        {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
      </button>
      <pre>
        <NodeViewContent<'code'> as="code" />
      </pre>
    </NodeViewWrapper>
  )
}

const CalloutView = ({ node, editor }: NodeViewProps) => {
  const { t: translate } = useTranslation()
  const [copied, setCopied] = useState(false)
  const onCopy = useCallback(() => {
    const text = nodeToText(node)
    const html = nodeToHtml(editor, node)
    void writeClipboardRich(text, html).then((ok) => {
      if (!ok) return undefined
      setCopied(true)
      window.setTimeout(() => {
        setCopied(false)
      }, 1500)
    })
  }, [node, editor])
  return (
    <NodeViewWrapper className="hub-rt-callout relative my-3">
      <button
        type="button"
        contentEditable={false}
        onClick={onCopy}
        aria-label={translate('document.copyText')}
        title={copied ? translate('common.copied') : translate('document.copyText')}
        className="hub-rt-copybtn"
      >
        {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
      </button>
      <NodeViewContent className="hub-rt-callout-body" />
    </NodeViewWrapper>
  )
}

type ImageAlign = 'left' | 'center' | 'right'

const ImageView = ({ node, updateAttributes, deleteNode, editor, getPos }: NodeViewProps) => {
  const { t: translate } = useTranslation()
  const wrapperRef = useRef<HTMLDivElement>(null)
  const imgRef = useRef<HTMLImageElement>(null)
  const replaceInputRef = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState<null | 'nw' | 'ne' | 'sw' | 'se'>(null)

  const selected = useEditorState({
    editor,
    selector: ({ editor: ed }) => {
      const sel = ed.state.selection
      if (!(sel instanceof NodeSelection)) return false
      const pos = typeof getPos === 'function' ? getPos() : null
      return typeof pos === 'number' && sel.from === pos
    },
  })

  const width = (node.attrs['width'] as number | null) ?? null
  const align = (node.attrs['align'] as ImageAlign | undefined) ?? 'center'
  const rounded = Boolean(node.attrs['rounded'])
  const alt = (node.attrs['alt'] as string | undefined) ?? ''
  const src = (node.attrs['src'] as string | undefined) ?? ''

  const startResize = useCallback(
    (corner: 'nw' | 'ne' | 'sw' | 'se') => (e: React.PointerEvent) => {
      e.preventDefault()
      e.stopPropagation()
      if (!imgRef.current) return undefined
      const startX = e.clientX
      const startWidth = imgRef.current.offsetWidth
      const direction = corner === 'ne' || corner === 'se' ? 1 : -1
      setDragging(corner)

      const onMove = (ev: PointerEvent): void => {
        const dx = (ev.clientX - startX) * direction
        const next = Math.max(60, Math.round(startWidth + dx))
        updateAttributes({ width: next })
      }
      const onUp = (): void => {
        document.removeEventListener('pointermove', onMove)
        document.removeEventListener('pointerup', onUp)
        setDragging(null)
      }
      document.addEventListener('pointermove', onMove)
      document.addEventListener('pointerup', onUp)
    },
    [updateAttributes]
  )

  const setAlign = useCallback(
    (next: ImageAlign) => {
      updateAttributes({ align: next })
    },
    [updateAttributes]
  )

  const selectSelf = useCallback(() => {
    const pos = typeof getPos === 'function' ? getPos() : null
    if (typeof pos !== 'number') return undefined
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)))
  }, [editor, getPos])

  const triggerReplace = useCallback(() => replaceInputRef.current?.click(), [])
  const onReplacePicked = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const f = e.target.files?.[0]
      e.target.value = ''
      if (!f) return undefined
      const reader = new FileReader()
      reader.onload = () => {
        const dataUrl = typeof reader.result === 'string' ? reader.result : ''
        if (dataUrl) updateAttributes({ src: dataUrl, alt: f.name })
      }
      reader.readAsDataURL(f)
    },
    [updateAttributes]
  )

  const resetWidth = useCallback(() => {
    updateAttributes({ width: null })
  }, [updateAttributes])

  const toggleRounded = useCallback(() => {
    updateAttributes({ rounded: !rounded })
  }, [rounded, updateAttributes])

  useEffect(() => {
    const onDragStart = (e: DragEvent): void => {
      const wrap = wrapperRef.current
      const img = imgRef.current
      if (!wrap || !img) return undefined
      const target = e.target as Node | null
      if (!target || !wrap.contains(target)) return undefined

      if (e.dataTransfer) {
        const w = img.offsetWidth
        const h = img.offsetHeight
        const ghost = img.cloneNode(true) as HTMLImageElement
        ghost.removeAttribute('data-drag-handle')
        ghost.style.position = 'fixed'
        ghost.style.top = '-10000px'
        ghost.style.left = '-10000px'
        ghost.style.width = `${String(w)}px`
        ghost.style.height = `${String(h)}px`
        ghost.style.borderRadius = window.getComputedStyle(img).borderRadius
        ghost.style.pointerEvents = 'none'
        document.body.appendChild(ghost)
        e.dataTransfer.setDragImage(ghost, Math.round(w / 2), Math.round(h / 2))
        window.setTimeout(() => {
          ghost.remove()
        }, 0)
      }

      const draggedSrc = (node.attrs['src'] as string | undefined) ?? ''
      const onEnd = (): void => {
        document.removeEventListener('dragend', onEnd, true)
        requestAnimationFrame(() => {
          const cursor = editor.state.selection.from
          let bestPos = -1
          let bestDist = Infinity
          editor.state.doc.descendants((n, p) => {
            if (n.type.name === 'image' && n.attrs['src'] === draggedSrc) {
              const dist = Math.abs(p - cursor)
              if (dist < bestDist) {
                bestDist = dist
                bestPos = p
              }
            }
            return true
          })
          if (bestPos < 0) return undefined
          editor.view.dispatch(
            editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, bestPos))
          )
        })
      }
      document.addEventListener('dragend', onEnd, true)
    }

    document.addEventListener('dragstart', onDragStart, false)
    return () => {
      document.removeEventListener('dragstart', onDragStart, false)
    }
  }, [editor, node])

  const downloadImage = useCallback(() => {
    if (!src) return undefined
    const a = document.createElement('a')
    a.href = src
    const fromUrl = (() => {
      try {
        const u = new URL(src, window.location.href)
        const last = u.pathname.split('/').pop()
        return last && last.length > 0 ? last : ''
      } catch {
        return ''
      }
    })()
    a.download =
      fromUrl || alt || translate('defaults.imageWithTimestamp', { timestamp: String(Date.now()) })
    document.body.appendChild(a)
    a.click()
    a.remove()
  }, [src, alt, translate])

  return (
    <NodeViewWrapper
      as="div"
      ref={wrapperRef}
      className={`hub-rt-image-wrap ${selected || dragging ? 'is-selected' : ''}`}
      data-align={align}
      data-rounded={rounded ? '1' : undefined}
      data-dragging={dragging ?? undefined}
    >
      <img
        ref={imgRef}
        src={src}
        alt={(node.attrs['alt'] as string | undefined) ?? ''}
        title={(node.attrs['title'] as string | undefined) ?? ''}
        style={width ? { width: `${String(width)}px` } : undefined}
        data-drag-handle
        onClick={selectSelf}
      />
      {(selected || dragging) && (
        <>
          <span
            className="hub-rt-image-handle handle-nw"
            onPointerDown={startResize('nw')}
            contentEditable={false}
          />
          <span
            className="hub-rt-image-handle handle-ne"
            onPointerDown={startResize('ne')}
            contentEditable={false}
          />
          <span
            className="hub-rt-image-handle handle-sw"
            onPointerDown={startResize('sw')}
            contentEditable={false}
          />
          <span
            className="hub-rt-image-handle handle-se"
            onPointerDown={startResize('se')}
            contentEditable={false}
          />
          <span
            className="hub-rt-image-toolbar"
            contentEditable={false}
            onMouseDown={(e) => {
              e.preventDefault()
            }}
          >
            <Tooltip label={translate('document.wrapLeft')}>
              <button
                type="button"
                aria-label={translate('document.wrapLeft')}
                aria-pressed={align === 'left'}
                onClick={() => {
                  setAlign('left')
                }}
              >
                <AlignLeft className="h-3.5 w-3.5" />
              </button>
            </Tooltip>
            <Tooltip label={translate('document.center')}>
              <button
                type="button"
                aria-label={translate('document.center')}
                aria-pressed={align === 'center'}
                onClick={() => {
                  setAlign('center')
                }}
              >
                <AlignCenter className="h-3.5 w-3.5" />
              </button>
            </Tooltip>
            <Tooltip label={translate('document.wrapRight')}>
              <button
                type="button"
                aria-label={translate('document.wrapRight')}
                aria-pressed={align === 'right'}
                onClick={() => {
                  setAlign('right')
                }}
              >
                <AlignRight className="h-3.5 w-3.5" />
              </button>
            </Tooltip>
            <span className="hub-rt-image-toolbar-sep" />
            <Tooltip label={translate('document.resetToNaturalSize')}>
              <button
                type="button"
                aria-label={translate('document.resetToNaturalSize')}
                onClick={resetWidth}
              >
                <span className="text-[10px] font-bold">1×</span>
              </button>
            </Tooltip>
            <Tooltip label={translate('document.replaceImage')}>
              <button
                type="button"
                aria-label={translate('document.replaceImage')}
                onClick={triggerReplace}
              >
                <Replace className="h-3.5 w-3.5" />
              </button>
            </Tooltip>
            <Tooltip
              label={
                rounded ? translate('document.squareCorners') : translate('document.roundedCorners')
              }
            >
              <button
                type="button"
                aria-label={
                  rounded
                    ? translate('document.squareCorners')
                    : translate('document.roundedCorners')
                }
                aria-pressed={rounded}
                onClick={toggleRounded}
              >
                <Square className="h-3.5 w-3.5" />
              </button>
            </Tooltip>
            <Tooltip label={translate('common.download')}>
              <button
                type="button"
                aria-label={translate('common.download')}
                onClick={downloadImage}
              >
                <Download className="h-3.5 w-3.5" />
              </button>
            </Tooltip>
            <Tooltip label={translate('document.deleteImage')}>
              <button
                type="button"
                aria-label={translate('document.deleteImage')}
                onClick={deleteNode}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </Tooltip>
          </span>
          <input
            ref={replaceInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={onReplacePicked}
          />
        </>
      )}
    </NodeViewWrapper>
  )
}

const HubImage = Image.extend({
  draggable: true,
  addAttributes() {
    return {
      ...this.parent?.(),
      width: {
        default: null,
        parseHTML: (el) => {
          const raw = el.getAttribute('width')
          const n = raw ? Number(raw) : NaN
          return Number.isFinite(n) && n > 0 ? n : null
        },
        renderHTML: (attrs) => {
          const w: unknown = attrs['width']
          return typeof w === 'number' && w > 0 ? { width: String(w) } : {}
        },
      },
      align: {
        default: 'center',
        parseHTML: (el) => el.getAttribute('data-align') ?? 'center',
        renderHTML: (attrs) => {
          const align: unknown = attrs['align']
          return { 'data-align': typeof align === 'string' ? align : 'center' }
        },
      },
      rounded: {
        default: false,
        parseHTML: (el) => el.getAttribute('data-rounded') === '1',
        renderHTML: (attrs) => (attrs['rounded'] === true ? { 'data-rounded': '1' } : {}),
      },
    }
  },
  addNodeView() {
    return ReactNodeViewRenderer(ImageView)
  },
})

const SheetNodeView = ({ node, updateAttributes }: NodeViewProps) => {
  const { t: translate } = useTranslation()
  const snapshot = (node.attrs['snapshot'] as IWorkbookData | null | undefined) ?? null
  const manualHeight = (node.attrs['height'] as number | null | undefined) ?? null
  const wrapperRef = useRef<HTMLDivElement>(null)

  const [interactive, setInteractive] = useState(false)

  const handleSnapshotChange = useCallback(
    (next: IWorkbookData) => {
      updateAttributes({ snapshot: next })
    },
    [updateAttributes]
  )

  const onResizeStart = useCallback(
    (e: React.PointerEvent) => {
      e.preventDefault()
      e.stopPropagation()
      const startY = e.clientY
      const startHeight =
        manualHeight ??
        (wrapperRef.current?.firstElementChild as HTMLElement | null)?.offsetHeight ??
        320
      const onMove = (ev: PointerEvent): void => {
        const dy = ev.clientY - startY
        const next = Math.max(200, Math.round(startHeight + dy))
        updateAttributes({ height: next })
      }
      const onUp = (): void => {
        document.removeEventListener('pointermove', onMove)
        document.removeEventListener('pointerup', onUp)
      }
      document.addEventListener('pointermove', onMove)
      document.addEventListener('pointerup', onUp)
    },
    [manualHeight, updateAttributes]
  )

  const resetHeight = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault()
      e.stopPropagation()
      updateAttributes({ height: null })
    },
    [updateAttributes]
  )

  useEffect(() => {
    const dom = wrapperRef.current
    if (!dom) return undefined
    const mountedAt = performance.now()
    const POST_MOUNT_QUIET_MS = 500

    const activate = (): void => {
      setInteractive(true)
    }
    const onFocusIn = (): void => {
      if (performance.now() - mountedAt < POST_MOUNT_QUIET_MS) return undefined
      activate()
    }
    dom.addEventListener('mousedown', activate)
    dom.addEventListener('focusin', onFocusIn)
    return () => {
      dom.removeEventListener('mousedown', activate)
      dom.removeEventListener('focusin', onFocusIn)
    }
  }, [])

  useEffect(() => {
    if (!interactive) return undefined
    const wrapper = wrapperRef.current
    if (!wrapper) return undefined
    let scrollEl: HTMLElement | null = wrapper.parentElement
    while (scrollEl && scrollEl !== document.body) {
      const overflow = window.getComputedStyle(scrollEl).overflowY
      if (overflow === 'auto' || overflow === 'scroll') break
      scrollEl = scrollEl.parentElement
    }
    if (!scrollEl) return undefined
    const PAD = 20
    const wrapperRect = wrapper.getBoundingClientRect()
    const scrollRect = scrollEl.getBoundingClientRect()
    const targetTop = Math.max(0, scrollEl.scrollTop + (wrapperRect.top - scrollRect.top) - PAD)
    if (Math.abs(targetTop - scrollEl.scrollTop) < 4) return undefined
    scrollEl.scrollTo({ top: targetTop, behavior: 'smooth' })
  }, [interactive])

  useEffect(() => {
    const dom = wrapperRef.current
    if (!dom) return undefined
    const onWheel = (e: WheelEvent): void => {
      if (interactive) {
        e.preventDefault()
        return undefined
      }
      e.preventDefault()
      e.stopPropagation()
      let el: HTMLElement | null = dom.parentElement
      while (el) {
        const cs = window.getComputedStyle(el)
        if (cs.overflowY === 'auto' || cs.overflowY === 'scroll') {
          el.scrollTop += e.deltaY
          el.scrollLeft += e.deltaX
          return undefined
        }
        el = el.parentElement
      }
    }
    dom.addEventListener('wheel', onWheel, { capture: true, passive: false })
    return () => {
      dom.removeEventListener('wheel', onWheel, { capture: true })
    }
  }, [interactive])

  useEffect(() => {
    const onDocPointer = (e: PointerEvent): void => {
      const target = e.target as HTMLElement | null
      if (!target) return undefined
      if (wrapperRef.current?.contains(target)) return undefined
      if (target.closest('[data-hub-sheet-toolbar]')) return undefined
      if (target.closest('[class*="univer-"]:not(html):not(body)')) return undefined
      if (
        target.closest(
          '[role="dialog"], [role="menu"], [role="menuitem"], [role="tooltip"], [role="listbox"], [role="alertdialog"]'
        )
      ) {
        return undefined
      }
      setInteractive(false)
    }
    document.addEventListener('pointerdown', onDocPointer)
    return () => {
      document.removeEventListener('pointerdown', onDocPointer)
    }
  }, [])

  return (
    <NodeViewWrapper
      as="div"
      className={`hub-rt-sheet-wrap${interactive ? ' is-interactive' : ''}`}
      data-edit-hint={translate('document.clickToEdit')}
      contentEditable={false}
    >
      <div ref={wrapperRef}>
        <HubSheet
          snapshot={snapshot}
          onSnapshotChange={handleSnapshotChange}
          onDirty={handleSnapshotChange}
          height={manualHeight ?? undefined}
        />
      </div>
      <div
        className="hub-rt-sheet-resize"
        contentEditable={false}
        onPointerDown={onResizeStart}
        onDoubleClick={resetHeight}
        title={translate('document.dragToResizeDoubleClickToAutoFit')}
        aria-label={translate('document.resizeSheet')}
      />
    </NodeViewWrapper>
  )
}

const HubSheetNode = TiptapNode.create({
  name: 'sheet',
  group: 'block',
  atom: true,
  draggable: false,
  selectable: false,
  addAttributes() {
    return {
      snapshot: {
        default: null,
        renderHTML: () => ({}),
        parseHTML: () => null,
      },
      height: {
        default: null,
        renderHTML: (attrs) => {
          const h: unknown = attrs['height']
          return typeof h === 'number' && h > 0 ? { 'data-height': String(h) } : {}
        },
        parseHTML: (el) => {
          const raw = el.getAttribute('data-height')
          const n = raw ? Number(raw) : NaN
          return Number.isFinite(n) && n > 0 ? n : null
        },
      },
    }
  },
  parseHTML() {
    return [{ tag: 'div[data-type="hub-sheet"]' }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'hub-sheet' })]
  },
  addNodeView() {
    return ReactNodeViewRenderer(SheetNodeView)
  },
})

const DiagramNodeView = ({ node, updateAttributes }: NodeViewProps) => {
  const { t: translate } = useTranslation()
  const scene = (node.attrs['scene'] as HubDiagramScene | null | undefined) ?? null
  const manualHeight = (node.attrs['height'] as number | null | undefined) ?? null
  const wrapperRef = useRef<HTMLDivElement>(null)

  const [interactive, setInteractive] = useState(false)

  const handleSceneChange = useCallback(
    (next: HubDiagramScene) => {
      updateAttributes({ scene: next })
    },
    [updateAttributes]
  )

  const onResizeStart = useCallback(
    (e: React.PointerEvent) => {
      e.preventDefault()
      e.stopPropagation()
      const startY = e.clientY
      const startHeight =
        manualHeight ??
        (wrapperRef.current?.firstElementChild as HTMLElement | null)?.offsetHeight ??
        360
      const onMove = (ev: PointerEvent): void => {
        const dy = ev.clientY - startY
        const next = Math.max(200, Math.round(startHeight + dy))
        updateAttributes({ height: next })
      }
      const onUp = (): void => {
        document.removeEventListener('pointermove', onMove)
        document.removeEventListener('pointerup', onUp)
      }
      document.addEventListener('pointermove', onMove)
      document.addEventListener('pointerup', onUp)
    },
    [manualHeight, updateAttributes]
  )

  const resetHeight = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault()
      e.stopPropagation()
      updateAttributes({ height: null })
    },
    [updateAttributes]
  )

  useEffect(() => {
    const dom = wrapperRef.current
    if (!dom) return undefined
    const mountedAt = performance.now()
    const POST_MOUNT_QUIET_MS = 500

    const activate = (): void => {
      setInteractive(true)
    }
    const onFocusIn = (): void => {
      if (performance.now() - mountedAt < POST_MOUNT_QUIET_MS) return undefined
      activate()
    }
    dom.addEventListener('mousedown', activate)
    dom.addEventListener('focusin', onFocusIn)
    return () => {
      dom.removeEventListener('mousedown', activate)
      dom.removeEventListener('focusin', onFocusIn)
    }
  }, [])

  useEffect(() => {
    if (!interactive) return undefined
    const wrapper = wrapperRef.current
    if (!wrapper) return undefined
    let scrollEl: HTMLElement | null = wrapper.parentElement
    while (scrollEl && scrollEl !== document.body) {
      const overflow = window.getComputedStyle(scrollEl).overflowY
      if (overflow === 'auto' || overflow === 'scroll') break
      scrollEl = scrollEl.parentElement
    }
    if (!scrollEl) return undefined
    const PAD = 20
    const wrapperRect = wrapper.getBoundingClientRect()
    const scrollRect = scrollEl.getBoundingClientRect()
    const targetTop = Math.max(0, scrollEl.scrollTop + (wrapperRect.top - scrollRect.top) - PAD)
    if (Math.abs(targetTop - scrollEl.scrollTop) < 4) return undefined
    scrollEl.scrollTo({ top: targetTop, behavior: 'smooth' })
  }, [interactive])

  useEffect(() => {
    const dom = wrapperRef.current
    if (!dom) return undefined
    const onWheel = (e: WheelEvent): void => {
      if (interactive) {
        e.preventDefault()
        return undefined
      }
      e.preventDefault()
      e.stopPropagation()
      let el: HTMLElement | null = dom.parentElement
      while (el) {
        const cs = window.getComputedStyle(el)
        if (cs.overflowY === 'auto' || cs.overflowY === 'scroll') {
          el.scrollTop += e.deltaY
          el.scrollLeft += e.deltaX
          return undefined
        }
        el = el.parentElement
      }
    }
    dom.addEventListener('wheel', onWheel, { capture: true, passive: false })
    return () => {
      dom.removeEventListener('wheel', onWheel, { capture: true })
    }
  }, [interactive])

  useEffect(() => {
    const onDocPointer = (e: PointerEvent): void => {
      const target = e.target as HTMLElement | null
      if (!target) return undefined
      if (wrapperRef.current?.contains(target)) return undefined
      if (
        target.closest('[class*="excalidraw"], [class*="App-toolbar"], .excalidraw-modal-container')
      )
        return undefined
      setInteractive(false)
    }
    document.addEventListener('pointerdown', onDocPointer)
    return () => {
      document.removeEventListener('pointerdown', onDocPointer)
    }
  }, [])

  return (
    <NodeViewWrapper
      as="div"
      className={`hub-rt-diagram-wrap${interactive ? ' is-interactive' : ''}`}
      data-edit-hint={translate('document.clickToDraw')}
      contentEditable={false}
    >
      <div ref={wrapperRef}>
        <HubDiagram
          scene={scene}
          onSceneChange={handleSceneChange}
          onDirty={handleSceneChange}
          height={manualHeight ?? undefined}
          bare
        />
      </div>
      <div
        className="hub-rt-diagram-resize"
        contentEditable={false}
        onPointerDown={onResizeStart}
        onDoubleClick={resetHeight}
        title={translate('document.dragToResizeDoubleClickToReset')}
        aria-label={translate('document.resizeDiagram')}
      />
    </NodeViewWrapper>
  )
}

const HubDiagramNode = TiptapNode.create({
  name: 'diagram',
  group: 'block',
  atom: true,
  draggable: false,
  selectable: false,
  addAttributes() {
    return {
      scene: {
        default: null,
        renderHTML: () => ({}),
        parseHTML: () => null,
      },
      height: {
        default: null,
        renderHTML: (attrs) => {
          const h: unknown = attrs['height']
          return typeof h === 'number' && h > 0 ? { 'data-height': String(h) } : {}
        },
        parseHTML: (el) => {
          const raw = el.getAttribute('data-height')
          const n = raw ? Number(raw) : NaN
          return Number.isFinite(n) && n > 0 ? n : null
        },
      },
    }
  },
  parseHTML() {
    return [{ tag: 'div[data-type="hub-diagram"]' }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'hub-diagram' })]
  },
  addNodeView() {
    return ReactNodeViewRenderer(DiagramNodeView)
  },
})

const MAX_INDENT = 8

const INDENT_STEP_PX = 24

const HubIndent = Extension.create({
  name: 'hubIndent',
  addOptions() {
    return { types: ['paragraph', 'heading'] }
  },
  addGlobalAttributes() {
    return [
      {
        types: this.options.types,
        attributes: {
          indent: {
            default: 0,
            parseHTML: (el) => {
              const v = el.getAttribute('data-indent')
              const n = v == null ? 0 : Number(v)
              return Number.isFinite(n) ? Math.max(0, Math.min(MAX_INDENT, n)) : 0
            },
            renderHTML: (attrs) => {
              const n = Number(attrs['indent']) || 0
              if (n <= 0) return {}
              return {
                'data-indent': String(n),
                style: `padding-left: ${String(n * INDENT_STEP_PX)}px;`,
              }
            },
          },
        },
      },
    ]
  },
  addCommands() {
    return {
      increaseIndent:
        () =>
        ({ editor, chain, commands }) => {
          if (editor.isActive('listItem') || editor.isActive('taskItem')) {
            const itemType = editor.isActive('taskItem') ? 'taskItem' : 'listItem'
            return commands.sinkListItem(itemType)
          }
          const { state } = editor
          const { $from } = state.selection
          for (let d = $from.depth; d >= 0; d--) {
            const node = $from.node(d)
            if ((this as { options: { types: string[] } }).options.types.includes(node.type.name)) {
              const current = Number(node.attrs['indent']) || 0
              const next = Math.min(MAX_INDENT, current + 1)
              if (next === current) return false
              return chain().updateAttributes(node.type.name, { indent: next }).run()
            }
          }
          return false
        },
      decreaseIndent:
        () =>
        ({ editor, chain, commands }) => {
          if (editor.isActive('listItem') || editor.isActive('taskItem')) {
            const itemType = editor.isActive('taskItem') ? 'taskItem' : 'listItem'
            return commands.liftListItem(itemType)
          }
          const { state } = editor
          const { $from } = state.selection
          for (let d = $from.depth; d >= 0; d--) {
            const node = $from.node(d)
            if ((this as { options: { types: string[] } }).options.types.includes(node.type.name)) {
              const current = Number(node.attrs['indent']) || 0
              const next = Math.max(0, current - 1)
              if (next === current) return false
              return chain().updateAttributes(node.type.name, { indent: next }).run()
            }
          }
          return false
        },
    }
  },
})

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    hubIndent: {
      increaseIndent: () => ReturnType
      decreaseIndent: () => ReturnType
    }
  }
}

const Callout = TiptapNode.create({
  name: 'callout',
  group: 'block',
  content: 'block+',
  defining: true,
  parseHTML() {
    return [{ tag: 'div[data-type="callout"]' }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'callout' }), 0]
  },
  addNodeView() {
    return ReactNodeViewRenderer(CalloutView)
  },
})

const initialFromFile = (file: DriveFileFull): string | object => {
  const ic = file.inlineContent
  if (ic === undefined || ic === null) return '<p></p>'
  if (typeof ic === 'string') return ic
  if (typeof ic === 'object' && 'json' in (ic as Record<string, unknown>)) {
    const json = (ic as { json: unknown }).json
    if (json && typeof json === 'object') return json
  }
  if (typeof ic === 'object' && 'html' in (ic as Record<string, unknown>)) {
    const html = (ic as { html: unknown }).html
    return typeof html === 'string' ? html : '<p></p>'
  }
  return ic
}

const FONT_FAMILIES = [
  { label: i18n.t('document.default'), value: '' },
  { label: i18n.t('document.sansSerif'), value: 'sans-serif' },
  { label: i18n.t('document.serif'), value: 'serif' },
  { label: i18n.t('document.monospace'), value: 'Fira Code, monospace' },
  { label: i18n.t('document.georgia'), value: 'Georgia, serif' },
  { label: i18n.t('document.times'), value: '"Times New Roman", Times, serif' },
  { label: i18n.t('document.arial'), value: 'Arial, sans-serif' },
  { label: i18n.t('document.verdana'), value: 'Verdana, sans-serif' },
]

const CODE_LANGUAGES = [
  { label: i18n.t('document.auto'), value: '' },
  { label: i18n.t('document.typescript'), value: 'typescript' },
  { label: i18n.t('document.javascript'), value: 'javascript' },
  { label: i18n.t('document.tsx'), value: 'tsx' },
  { label: i18n.t('document.jsx'), value: 'jsx' },
  { label: i18n.t('fileTypes.json'), value: 'json' },
  { label: i18n.t('document.html'), value: 'xml' },
  { label: i18n.t('document.css'), value: 'css' },
  { label: i18n.t('document.scss'), value: 'scss' },
  { label: i18n.t('document.python'), value: 'python' },
  { label: i18n.t('document.go'), value: 'go' },
  { label: i18n.t('document.rust'), value: 'rust' },
  { label: i18n.t('document.java'), value: 'java' },
  { label: i18n.t('document.c'), value: 'c' },
  { label: i18n.t('document.cPlusPlus'), value: 'cpp' },
  { label: i18n.t('document.cSharp'), value: 'csharp' },
  { label: i18n.t('document.php'), value: 'php' },
  { label: i18n.t('document.ruby'), value: 'ruby' },
  { label: i18n.t('document.bash'), value: 'bash' },
  { label: i18n.t('document.sql'), value: 'sql' },
  { label: i18n.t('fileTypes.markdown'), value: 'markdown' },
  { label: i18n.t('document.yaml'), value: 'yaml' },
  { label: i18n.t('document.plainText'), value: 'plaintext' },
]

interface ToolbarState {
  bold: boolean
  italic: boolean
  underline: boolean
  strike: boolean
  code: boolean
  paragraph: boolean
  h1: boolean
  h2: boolean
  h3: boolean
  h4: boolean
  h5: boolean
  h6: boolean
  bulletList: boolean
  orderedList: boolean
  taskList: boolean
  blockquote: boolean
  codeBlock: boolean
  alignLeft: boolean
  alignCenter: boolean
  alignRight: boolean
  alignJustify: boolean
  link: boolean
  highlight: boolean
  highlightColor: string
  subscript: boolean
  superscript: boolean
  canUndo: boolean
  canRedo: boolean
  fontFamily: string
  textColor: string
  codeLanguage: string
}

interface CapturedMark {
  type: string
  attrs?: Record<string, unknown> | undefined
}

const useFormatPainter = (editor: Editor | null) => {
  const [active, setActive] = useState(false)
  const marksRef = useRef<CapturedMark[] | null>(null)

  const capture = useCallback((): CapturedMark[] => {
    if (!editor) return []
    const { from, $from } = editor.state.selection
    const stored = editor.state.storedMarks ?? $from.marksAcross(editor.state.doc.resolve(from))
    const marks = stored ?? $from.marks()
    return marks.map((m) => ({
      type: m.type.name,
      attrs: Object.keys(m.attrs).length > 0 ? { ...m.attrs } : undefined,
    }))
  }, [editor])

  const arm = useCallback(() => {
    if (!editor) return undefined
    if (active) {
      setActive(false)
      marksRef.current = null
      return undefined
    }
    marksRef.current = capture()
    setActive(true)
  }, [active, capture, editor])

  const cancel = useCallback(() => {
    setActive(false)
    marksRef.current = null
  }, [])

  useEffect(() => {
    if (!editor || !active) return undefined
    const dom = editor.view.dom
    const onMouseUp = (): void => {
      const sel = editor.state.selection
      const marks = marksRef.current
      setActive(false)
      marksRef.current = null
      if (sel.empty || !marks || marks.length === 0) return undefined
      const chain = editor.chain().focus().unsetAllMarks()
      for (const m of marks) {
        chain.setMark(m.type, m.attrs)
      }
      chain.run()
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') cancel()
    }
    dom.addEventListener('mouseup', onMouseUp)
    document.addEventListener('keydown', onKey)
    return () => {
      dom.removeEventListener('mouseup', onMouseUp)
      document.removeEventListener('keydown', onKey)
    }
  }, [active, cancel, editor])

  useEffect(() => {
    if (!editor) return undefined
    const dom = editor.view.dom
    dom.classList.toggle('hub-rt-painting', active)
    return () => {
      dom.classList.remove('hub-rt-painting')
    }
  }, [active, editor])

  return { active, arm }
}

interface DocumentToolbarProps {
  editor: Editor
}

const DocumentToolbar = ({ editor }: DocumentToolbarProps) => {
  const { t: translate } = useTranslation()
  const painter = useFormatPainter(editor)
  const imageInputRef = useRef<HTMLInputElement | null>(null)
  const [uploadingImage, setUploadingImage] = useState(false)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const state = useEditorState<ToolbarState>({
    editor,
    selector: ({ editor: ed }) => ({
      bold: ed.isActive('bold'),
      italic: ed.isActive('italic'),
      underline: ed.isActive('underline'),
      strike: ed.isActive('strike'),
      code: ed.isActive('code'),
      paragraph: ed.isActive('paragraph'),
      h1: ed.isActive('heading', { level: 1 }),
      h2: ed.isActive('heading', { level: 2 }),
      h3: ed.isActive('heading', { level: 3 }),
      h4: ed.isActive('heading', { level: 4 }),
      h5: ed.isActive('heading', { level: 5 }),
      h6: ed.isActive('heading', { level: 6 }),
      bulletList: ed.isActive('bulletList'),
      orderedList: ed.isActive('orderedList'),
      taskList: ed.isActive('taskList'),
      blockquote: ed.isActive('blockquote'),
      codeBlock: ed.isActive('codeBlock'),
      alignLeft: ed.isActive({ textAlign: 'left' }),
      alignCenter: ed.isActive({ textAlign: 'center' }),
      alignRight: ed.isActive({ textAlign: 'right' }),
      alignJustify: ed.isActive({ textAlign: 'justify' }),
      link: ed.isActive('link'),
      highlight: ed.isActive('highlight'),
      highlightColor: (ed.getAttributes('highlight')['color'] as string | undefined) ?? '',
      subscript: ed.isActive('subscript'),
      superscript: ed.isActive('superscript'),
      canUndo: ed.can().undo(),
      canRedo: ed.can().redo(),
      fontFamily: (ed.getAttributes('textStyle')['fontFamily'] as string | undefined) ?? '',
      textColor: (ed.getAttributes('textStyle')['color'] as string | undefined) ?? '',
      codeLanguage: (ed.getAttributes('codeBlock')['language'] as string | undefined) ?? '',
    }),
  })

  const setLink = useCallback(() => {
    const prev = (editor.getAttributes('link')['href'] as string | undefined) ?? ''
    const url = window.prompt(translate('document.linkUrl'), prev)
    if (url === null) return undefined
    if (url === '') {
      editor.chain().focus().extendMarkRange('link').unsetLink().run()
      return undefined
    }
    editor.chain().focus().extendMarkRange('link').setLink({ href: url }).run()
  }, [editor, translate])

  const insertImageFromUrl = useCallback(() => {
    const url = window.prompt(translate('document.imageUrl'))
    if (!url) return undefined
    editor.chain().focus().setImage({ src: url }).run()
  }, [editor, translate])

  const insertImageFromDevice = useCallback(() => {
    imageInputRef.current?.click()
  }, [])

  const onImagePicked = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const f = e.target.files?.[0]
      e.target.value = ''
      if (!f) return undefined
      setUploadError(null)
      setUploadingImage(true)
      const reader = new FileReader()
      reader.onload = () => {
        const dataUrl = typeof reader.result === 'string' ? reader.result : ''
        if (dataUrl) {
          editor.chain().focus().setImage({ src: dataUrl, alt: f.name }).run()
        } else {
          setUploadError(translate('errors.imageReadFailed'))
        }
        setUploadingImage(false)
      }
      reader.onerror = () => {
        setUploadError(translate('errors.imageReadFailed'))
        setUploadingImage(false)
      }
      reader.readAsDataURL(f)
    },
    [editor, translate]
  )

  const insertTable = useCallback(
    (rows: number, cols: number) =>
      editor.chain().focus().insertTable({ rows, cols, withHeaderRow: true }).run(),
    [editor]
  )

  const currentFontLabel =
    FONT_FAMILIES.find((f) => f.value === state.fontFamily)?.label ?? translate('document.default')

  const setFontFamily = (value: string): void => {
    if (value === '') editor.chain().focus().unsetFontFamily().run()
    else editor.chain().focus().setFontFamily(value).run()
  }

  const setTextColor = (color: string): void => {
    if (!color) editor.chain().focus().unsetColor().run()
    else editor.chain().focus().setColor(color).run()
  }

  const setHighlight = (color: string | null): void => {
    if (color === null) editor.chain().focus().unsetHighlight().run()
    else editor.chain().focus().setHighlight({ color }).run()
  }

  const setBlockType = (value: 'p' | 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'): void => {
    if (value === 'p') editor.chain().focus().setParagraph().run()
    else {
      const level = Number(value.slice(1)) as 1 | 2 | 3 | 4 | 5 | 6
      editor.chain().focus().toggleHeading({ level }).run()
    }
  }

  const blockLabel = state.h1
    ? translate('document.heading1')
    : state.h2
      ? translate('document.heading2')
      : state.h3
        ? translate('document.heading3')
        : state.h4
          ? translate('document.heading4')
          : state.h5
            ? translate('document.heading5')
            : state.h6
              ? translate('document.heading6')
              : translate('document.normalText')

  return (
    <div className="hub-rt-ribbon border-b border-border bg-surface/60">
      <OverflowToolbar>
        <ToolbarButton
          label={translate('document.undoCommandZ')}
          disabled={!state.canUndo}
          onClick={() => editor.chain().focus().undo().run()}
        >
          <Undo className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarButton
          label={translate('document.redoShiftCommandZ')}
          disabled={!state.canRedo}
          onClick={() => editor.chain().focus().redo().run()}
        >
          <Redo className="h-4 w-4" />
        </ToolbarButton>

        <ToolbarSeparator />

        <ToolbarButton
          label={translate('document.cutCommandX')}
          onClick={() => {
            editor.commands.focus()
            void copyEditorSelection(editor, true)
          }}
        >
          <CutGlyph className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarButton
          label={translate('document.copyCommandC')}
          onClick={() => {
            editor.commands.focus()
            void copyEditorSelection(editor, false)
          }}
        >
          <CopyGlyph className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarButton
          label={translate('document.pasteCommandV')}
          onClick={() => {
            void (async () => {
              try {
                const text = await navigator.clipboard.readText()
                if (text) editor.chain().focus().insertContent(text).run()
              } catch {
                return undefined
              }
            })()
          }}
        >
          <PasteGlyph className="h-4 w-4" />
        </ToolbarButton>

        <ToolbarSeparator />

        <ToolbarButton
          label={
            painter.active
              ? translate('document.formatPainterSelectTextToPaintEscToCancel')
              : translate('document.formatPainterCopyFormattingFromCursor')
          }
          active={painter.active}
          onClick={painter.arm}
        >
          <Paintbrush className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarButton
          label={translate('document.clearFormatting')}
          onClick={() => editor.chain().focus().unsetAllMarks().clearNodes().run()}
        >
          <Eraser className="h-4 w-4" />
        </ToolbarButton>

        <ToolbarSeparator />

        <ToolbarMenu
          label={translate('document.textStyle')}
          trigger={<span className="text-xs">{blockLabel}</span>}
          options={[
            { label: translate('document.normalText'), value: 'p' },
            { label: translate('document.heading1'), value: 'h1' },
            { label: translate('document.heading2'), value: 'h2' },
            { label: translate('document.heading3'), value: 'h3' },
            { label: translate('document.heading4'), value: 'h4' },
            { label: translate('document.heading5'), value: 'h5' },
            { label: translate('document.heading6'), value: 'h6' },
          ]}
          onSelect={setBlockType}
          width="10rem"
        />
        <ToolbarMenu
          label={translate('document.font')}
          trigger={
            <span className="flex items-center gap-1 text-xs">
              <Type className="h-3.5 w-3.5" />
              <span>{currentFontLabel}</span>
            </span>
          }
          options={FONT_FAMILIES}
          onSelect={setFontFamily}
          width="10rem"
        />

        <ToolbarSeparator />

        <ToolbarButton
          label={translate('document.boldCommandB')}
          active={state.bold}
          onClick={() => editor.chain().focus().toggleBold().run()}
        >
          <Bold className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarButton
          label={translate('document.italicCommandI')}
          active={state.italic}
          onClick={() => editor.chain().focus().toggleItalic().run()}
        >
          <Italic className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarButton
          label={translate('document.underlineCommandU')}
          active={state.underline}
          onClick={() => editor.chain().focus().toggleUnderline().run()}
        >
          <UnderlineIcon className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarButton
          label={translate('document.strikethrough')}
          active={state.strike}
          onClick={() => editor.chain().focus().toggleStrike().run()}
        >
          <Strikethrough className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarButton
          label={translate('document.inlineCode')}
          active={state.code}
          onClick={() => editor.chain().focus().toggleCode().run()}
        >
          <Code className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarButton
          label={translate('document.subscript')}
          active={state.subscript}
          onClick={() => editor.chain().focus().toggleSubscript().run()}
        >
          <SubscriptIcon className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarButton
          label={translate('document.superscript')}
          active={state.superscript}
          onClick={() => editor.chain().focus().toggleSuperscript().run()}
        >
          <SuperscriptIcon className="h-4 w-4" />
        </ToolbarButton>

        <ToolbarSeparator />

        <ToolbarColorPicker
          label={translate('document.textColor')}
          current={state.textColor}
          onSelect={(c) => {
            setTextColor(c ?? '')
          }}
          trigger={
            <span
              className="flex h-5 w-5 items-center justify-center rounded text-[10px] font-bold"
              style={{
                color: state.textColor || 'var(--color-textPrimary)',
                borderBottom: `3px solid ${state.textColor || 'var(--color-textPrimary)'}`,
              }}
            >
              A
            </span>
          }
        />
        <ToolbarColorPicker
          label={translate('document.highlightColor')}
          current={state.highlightColor || null}
          onSelect={setHighlight}
          trigger={
            <span className="flex flex-col items-center gap-0.5">
              <Highlighter className="h-4 w-4" />
              <span
                aria-hidden="true"
                className="h-0.75 w-4 rounded-sm"
                style={{
                  background: state.highlightColor || 'transparent',
                  boxShadow: state.highlightColor ? 'none' : 'inset 0 0 0 1px var(--color-border)',
                }}
              />
            </span>
          }
          active={state.highlight}
        />

        <ToolbarSeparator />

        <ToolbarButton
          label={translate('document.alignLeft')}
          active={state.alignLeft}
          onClick={() => editor.chain().focus().setTextAlign('left').run()}
        >
          <AlignLeft className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarButton
          label={translate('document.alignCenter')}
          active={state.alignCenter}
          onClick={() => editor.chain().focus().setTextAlign('center').run()}
        >
          <AlignCenter className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarButton
          label={translate('document.alignRight')}
          active={state.alignRight}
          onClick={() => editor.chain().focus().setTextAlign('right').run()}
        >
          <AlignRight className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarButton
          label={translate('document.justify')}
          active={state.alignJustify}
          onClick={() => editor.chain().focus().setTextAlign('justify').run()}
        >
          <AlignJustify className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarButton
          label={translate('document.decreaseIndent')}
          onClick={() => editor.chain().focus().decreaseIndent().run()}
        >
          <Outdent className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarButton
          label={translate('document.increaseIndent')}
          onClick={() => editor.chain().focus().increaseIndent().run()}
        >
          <Indent className="h-4 w-4" />
        </ToolbarButton>

        <ToolbarSeparator />

        <ToolbarButton
          label={translate('document.bulletList')}
          active={state.bulletList}
          onClick={() => editor.chain().focus().toggleBulletList().run()}
        >
          <List className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarButton
          label={translate('document.orderedList')}
          active={state.orderedList}
          onClick={() => editor.chain().focus().toggleOrderedList().run()}
        >
          <ListOrdered className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarButton
          label={translate('document.taskList')}
          active={state.taskList}
          onClick={() => editor.chain().focus().toggleTaskList().run()}
        >
          <ListChecks className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarButton
          label={translate('document.blockquote')}
          active={state.blockquote}
          onClick={() => editor.chain().focus().toggleBlockquote().run()}
        >
          <Quote className="h-4 w-4" />
        </ToolbarButton>

        <ToolbarSeparator />

        <ToolbarButton
          label={translate('document.insertLink')}
          active={state.link}
          onClick={setLink}
        >
          <Link2 className="h-4 w-4" />
        </ToolbarButton>
        {state.link && (
          <ToolbarButton
            label={translate('document.removeLink')}
            onClick={() => editor.chain().focus().extendMarkRange('link').unsetLink().run()}
          >
            <Link2Off className="h-4 w-4" />
          </ToolbarButton>
        )}
        <ToolbarMenu
          label={
            uploadingImage
              ? translate('document.uploadingImage')
              : translate('document.insertImage')
          }
          trigger={<ImageIcon className="h-4 w-4" />}
          active={uploadingImage}
          options={[
            { label: translate('document.uploadFromDevice'), value: 'device' },
            { label: translate('document.fromUrl'), value: 'url' },
          ]}
          onSelect={(value) => {
            if (value === 'device') insertImageFromDevice()
            else if (value === 'url') insertImageFromUrl()
          }}
          width="12rem"
        />
        <input
          ref={imageInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={onImagePicked}
        />
        {uploadError && (
          <span className="ml-1 text-[10px] text-danger" role="alert">
            {uploadError}
          </span>
        )}
        <ToolbarTablePicker
          label={translate('document.insertTable')}
          onSelect={insertTable}
          trigger={<TableIcon className="h-4 w-4" />}
        />
        <ToolbarButton
          label={translate('document.insertSheet')}
          onClick={() => editor.chain().focus().insertContent({ type: 'sheet' }).run()}
        >
          <SheetIcon className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarButton
          label={translate('document.insertDiagram')}
          onClick={() => editor.chain().focus().insertContent({ type: 'diagram' }).run()}
        >
          <DiagramIcon className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarButton
          label={translate('document.insertCopyBox')}
          onClick={() =>
            editor
              .chain()
              .focus()
              .insertContent({
                type: 'callout',
                content: [{ type: 'paragraph' }],
              })
              .run()
          }
        >
          <MessageSquare className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarButton
          label={translate('document.codeBlock')}
          active={state.codeBlock}
          onClick={() => editor.chain().focus().toggleCodeBlock().run()}
        >
          <Code className="h-4 w-4 rotate-12" />
        </ToolbarButton>
        {state.codeBlock && (
          <ToolbarMenu
            label={translate('document.codeLanguage')}
            trigger={
              <span className="text-xs">
                {CODE_LANGUAGES.find((l) => l.value === state.codeLanguage)?.label ??
                  translate('document.auto')}
              </span>
            }
            options={CODE_LANGUAGES}
            onSelect={(value) =>
              editor
                .chain()
                .focus()
                .updateAttributes('codeBlock', { language: value || null })
                .run()
            }
            width="10rem"
          />
        )}
        <ToolbarButton
          label={translate('document.horizontalRule')}
          onClick={() => editor.chain().focus().setHorizontalRule().run()}
        >
          <Minus className="h-4 w-4" />
        </ToolbarButton>
      </OverflowToolbar>
    </div>
  )
}

interface TableToolbarProps {
  editor: Editor
}

const TableToolbar = ({ editor }: TableToolbarProps) => {
  const { t: translate } = useTranslation()
  const local = useEditorState({
    editor,
    selector: ({ editor: ed }) => ({
      inTable: ed.isActive('table'),
      cellBg:
        (ed.getAttributes('tableCell')['backgroundColor'] as string | undefined) ??
        (ed.getAttributes('tableHeader')['backgroundColor'] as string | undefined) ??
        '',
      vAlign: ((ed.getAttributes('tableCell')['verticalAlign'] as string | undefined) ??
        (ed.getAttributes('tableHeader')['verticalAlign'] as string | undefined) ??
        '') as 'top' | 'middle' | 'bottom' | '',
      hAlignLeft: ed.isActive({ textAlign: 'left' }),
      hAlignCenter: ed.isActive({ textAlign: 'center' }),
      hAlignRight: ed.isActive({ textAlign: 'right' }),
    }),
  })

  if (!local.inTable) return null

  return (
    <div className="hub-rt-ribbon border-b border-border bg-surface/60">
      <OverflowToolbar>
        <ToolbarButton
          label={translate('document.addRowAbove')}
          onClick={() => editor.chain().focus().addRowBefore().run()}
        >
          <Rows2 className="h-4 w-4 -scale-y-100" />
        </ToolbarButton>
        <ToolbarButton
          label={translate('document.addRowBelow')}
          onClick={() => editor.chain().focus().addRowAfter().run()}
        >
          <Rows2 className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarButton
          label={translate('document.deleteRow')}
          onClick={() => editor.chain().focus().deleteRow().run()}
        >
          <TableRowsSplit className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarSeparator />
        <ToolbarButton
          label={translate('document.addColumnLeft')}
          onClick={() => editor.chain().focus().addColumnBefore().run()}
        >
          <Columns2 className="h-4 w-4 -scale-x-100" />
        </ToolbarButton>
        <ToolbarButton
          label={translate('document.addColumnRight')}
          onClick={() => editor.chain().focus().addColumnAfter().run()}
        >
          <Columns2 className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarButton
          label={translate('document.deleteColumn')}
          onClick={() => editor.chain().focus().deleteColumn().run()}
        >
          <TableColumnsSplit className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarSeparator />
        <ToolbarButton
          label={translate('document.mergeOrSplitCells')}
          onClick={() => editor.chain().focus().mergeOrSplit().run()}
        >
          <Merge className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarSeparator />
        <ToolbarButton
          label={translate('document.toggleHeaderRow')}
          onClick={() => editor.chain().focus().toggleHeaderRow().run()}
        >
          <span className="text-[11px] font-semibold">H</span>
        </ToolbarButton>
        <ToolbarButton
          label={translate('document.toggleHeaderColumn')}
          onClick={() => editor.chain().focus().toggleHeaderColumn().run()}
        >
          <span className="-rotate-90 text-[11px] font-semibold">H</span>
        </ToolbarButton>
        <ToolbarButton
          label={translate('document.toggleHeaderCellCurrentCellOnly')}
          onClick={() => editor.chain().focus().toggleHeaderCell().run()}
        >
          <span className="text-[11px] font-semibold">h</span>
        </ToolbarButton>
        <ToolbarSeparator />
        <ToolbarButton
          label={translate('document.cellAlignLeft')}
          active={local.hAlignLeft}
          onClick={() => editor.chain().focus().setTextAlign('left').run()}
        >
          <AlignLeft className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarButton
          label={translate('document.cellAlignCenter')}
          active={local.hAlignCenter}
          onClick={() => editor.chain().focus().setTextAlign('center').run()}
        >
          <AlignCenter className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarButton
          label={translate('document.cellAlignRight')}
          active={local.hAlignRight}
          onClick={() => editor.chain().focus().setTextAlign('right').run()}
        >
          <AlignRight className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarSeparator />
        <ToolbarButton
          label={translate('document.cellAlignTop')}
          active={local.vAlign === 'top'}
          onClick={() => editor.chain().focus().setCellAttribute('verticalAlign', 'top').run()}
        >
          <AlignTop className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarButton
          label={translate('document.cellAlignMiddle')}
          active={local.vAlign === 'middle'}
          onClick={() => editor.chain().focus().setCellAttribute('verticalAlign', 'middle').run()}
        >
          <AlignMiddle className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarButton
          label={translate('document.cellAlignBottom')}
          active={local.vAlign === 'bottom'}
          onClick={() => editor.chain().focus().setCellAttribute('verticalAlign', 'bottom').run()}
        >
          <AlignBottom className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarSeparator />
        <ToolbarColorPicker
          label={translate('document.cellBackground')}
          current={local.cellBg || null}
          onSelect={(c) => editor.chain().focus().setCellAttribute('backgroundColor', c).run()}
          trigger={
            <span className="flex flex-col items-center gap-0.5">
              <PaintBucketIcon className="h-4 w-4" />
              <span
                aria-hidden="true"
                className="h-0.75 w-4 rounded-sm"
                style={{
                  background: local.cellBg || 'transparent',
                  boxShadow: local.cellBg ? 'none' : 'inset 0 0 0 1px var(--color-border)',
                }}
              />
            </span>
          }
          active={!!local.cellBg}
        />
        <ToolbarSeparator />
        <ToolbarButton
          label={translate('document.deleteTable')}
          onClick={() => editor.chain().focus().deleteTable().run()}
        >
          <Trash2 className="h-4 w-4 text-danger" />
        </ToolbarButton>
      </OverflowToolbar>
    </div>
  )
}

const SURFACE_CSS = `
.hub-rt {
  color: var(--color-textPrimary);
  line-height: 1.65;
  outline: none;
  padding: 1.5rem 2rem;
  min-height: 60vh;
  caret-color: var(--color-primary);
  
  word-break: break-word;
  overflow-wrap: anywhere;
}
.hub-rt:focus { outline: none; }
.hub-rt p { margin: 0.5rem 0; }
.hub-rt h1 { font-size: 1.875rem; font-weight: 700; margin: 1.25rem 0 0.75rem; }
.hub-rt h2 { font-size: 1.5rem;   font-weight: 700; margin: 1rem 0 0.625rem; }
.hub-rt h3 { font-size: 1.25rem;  font-weight: 600; margin: 0.875rem 0 0.5rem; }
.hub-rt h4 { font-size: 1.125rem; font-weight: 600; margin: 0.75rem 0 0.4rem; }
.hub-rt h5 { font-size: 1rem;     font-weight: 600; margin: 0.5rem 0 0.25rem; }
.hub-rt h6 { font-size: 0.95rem;  font-weight: 600; margin: 0.5rem 0 0.25rem; }
.hub-rt ul, .hub-rt ol { margin: 0.5rem 0; padding-left: 1.6rem; }
.hub-rt ul { list-style: disc; }
.hub-rt ol { list-style: decimal; }
.hub-rt li { margin: 0.2rem 0; }
.hub-rt li > p { margin: 0; }


.hub-rt ul[data-type="taskList"] {
  list-style: none;
  padding: 0;
  margin: 0.5rem 0;
}
.hub-rt ul[data-type="taskList"] li[data-type="taskItem"] {
  display: flex;
  align-items: flex-start;
  gap: 0.5rem;
  margin: 0.3rem 0;
  padding: 0;
}
.hub-rt ul[data-type="taskList"] li[data-type="taskItem"] > label {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  margin-top: 0.45rem;
  user-select: none;
}
.hub-rt ul[data-type="taskList"] li[data-type="taskItem"] > label > input[type="checkbox"] {
  width: 1rem;
  height: 1rem;
  margin: 0;
  cursor: pointer;
  accent-color: var(--color-primary);
}
.hub-rt ul[data-type="taskList"] li[data-type="taskItem"] > label > span {
  display: none;
}
.hub-rt ul[data-type="taskList"] li[data-type="taskItem"] > div {
  flex: 1 1 auto;
  min-width: 0;
}
.hub-rt ul[data-type="taskList"] li[data-type="taskItem"] > div > p {
  margin: 0;
}
.hub-rt ul[data-type="taskList"] li[data-type="taskItem"][data-checked="true"] > div {
  color: var(--color-textMuted);
  text-decoration: line-through;
}


.hub-rt blockquote {
  margin: 0.75rem 0;
  padding: 0.25rem 0 0.25rem 1rem;
  border-left: 4px solid color-mix(in srgb, var(--color-primary) 50%, transparent);
  color: var(--color-textSecondary);
  font-style: italic;
}


.hub-rt code {
  background: color-mix(in srgb, var(--color-accent) 14%, var(--color-surfaceLight));
  color: var(--color-accent);
  padding: 0.1rem 0.4rem;
  border-radius: 0.3rem;
  border: 1px solid color-mix(in srgb, var(--color-accent) 25%, transparent);
  font-family: 'Fira Code', monospace;
  font-size: 0.9em;
}


.hub-rt-sheet-wrap {
  position: relative;
  margin: 1rem 0;
  border: 1px solid var(--color-border);
  border-radius: 0.5rem;
  background: var(--color-surface);
  overflow: hidden;
  width: 100%;
}
.hub-rt-sheet-wrap.ProseMirror-selectednode {
  outline: 2px solid var(--color-primary);
  outline-offset: 2px;
}


.hub-rt-sheet-wrap::before {
  content: attr(data-edit-hint);
  position: absolute;
  top: 0.5rem;
  right: 0.75rem;
  z-index: 3;
  background: color-mix(in srgb, var(--color-surface) 85%, transparent);
  border: 1px solid var(--color-border);
  border-radius: 0.25rem;
  padding: 0.2rem 0.55rem;
  font-size: 0.7rem;
  color: var(--color-textMuted);
  pointer-events: none;
  opacity: 0;
  transition: opacity 0.15s;
}
.hub-rt-sheet-wrap:hover:not(.is-interactive)::before {
  opacity: 1;
}
.hub-rt-sheet-wrap.is-interactive {
  outline: 1px solid color-mix(in srgb, var(--color-primary) 50%, transparent);
  outline-offset: 0;
}


.hub-rt-sheet-resize {
  height: 10px;
  background: var(--color-surface);
  border-top: 1px solid var(--color-border);
  cursor: ns-resize;
  position: relative;
  user-select: none;
}
.hub-rt-sheet-resize::after {
  content: "";
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  width: 36px;
  height: 3px;
  background: color-mix(in srgb, var(--color-textMuted) 60%, transparent);
  border-radius: 2px;
}
.hub-rt-sheet-resize:hover::after {
  background: var(--color-primary);
}


.hub-rt-ctx-menu {
  min-width: 200px;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: 6px;
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.55);
  padding: 0.3rem 0;
  display: flex;
  flex-direction: column;
}
.hub-rt-ctx-item {
  appearance: none;
  background: transparent;
  border: none;
  color: var(--color-textPrimary);
  text-align: left;
  padding: 0.35rem 0.85rem;
  font-size: 0.82rem;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
}
.hub-rt-ctx-item:hover {
  background: var(--color-surfaceLight);
}
.hub-rt-ctx-shortcut {
  color: var(--color-textMuted);
  font-size: 0.72rem;
  letter-spacing: 0.02em;
}
.hub-rt-ctx-divider {
  height: 1px;
  background: var(--color-border);
  margin: 0.25rem 0.4rem;
}


.hub-rt-diagram-wrap {
  position: relative;
  margin: 1rem 0;
  border: 1px solid var(--color-border);
  border-radius: 0.5rem;
  background: var(--color-surface);
  overflow: hidden;
  width: 100%;
}
.hub-rt-diagram-wrap.ProseMirror-selectednode {
  outline: 2px solid var(--color-primary);
  outline-offset: 2px;
}
.hub-rt-diagram-wrap::before {
  content: attr(data-edit-hint);
  position: absolute;
  top: 0.5rem;
  right: 0.75rem;
  z-index: 3;
  background: color-mix(in srgb, var(--color-surface) 85%, transparent);
  border: 1px solid var(--color-border);
  border-radius: 0.25rem;
  padding: 0.2rem 0.55rem;
  font-size: 0.7rem;
  color: var(--color-textMuted);
  pointer-events: none;
  opacity: 0;
  transition: opacity 0.15s;
}
.hub-rt-diagram-wrap:hover:not(.is-interactive)::before {
  opacity: 1;
}
.hub-rt-diagram-wrap.is-interactive {
  outline: 1px solid color-mix(in srgb, var(--color-primary) 50%, transparent);
  outline-offset: 0;
}
.hub-rt-diagram-resize {
  height: 10px;
  background: var(--color-surface);
  border-top: 1px solid var(--color-border);
  cursor: ns-resize;
  position: relative;
  user-select: none;
}
.hub-rt-diagram-resize::after {
  content: "";
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  width: 36px;
  height: 3px;
  background: color-mix(in srgb, var(--color-textMuted) 60%, transparent);
  border-radius: 2px;
}
.hub-rt-diagram-resize:hover::after {
  background: var(--color-primary);
}


.hub-rt.hub-rt-painting,
.hub-rt.hub-rt-painting * {
  cursor: crosshair !important;
}


.hub-rt-copybtn {
  position: absolute;
  top: 0.5rem;
  right: 0.5rem;
  z-index: 5;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.75rem;
  height: 1.75rem;
  border-radius: 0.375rem;
  border: 1px solid var(--color-border);
  background: color-mix(in srgb, var(--color-surface) 80%, transparent);
  color: var(--color-textSecondary);
  opacity: 0;
  transition: opacity 0.15s, background 0.15s, color 0.15s;
  cursor: pointer;
}
.hub-rt-codeblock-wrapper:hover .hub-rt-copybtn,
.hub-rt-callout:hover .hub-rt-copybtn,
.hub-rt-copybtn:focus-visible {
  opacity: 1;
}
.hub-rt-copybtn:hover {
  background: var(--color-surface);
  color: var(--color-textPrimary);
}


.hub-rt-callout {
  border: 1px solid var(--color-border);
  background: #0d1117;
  border-radius: 0.5rem;
  padding: 0.85rem 2.75rem 0.85rem 1.1rem;
  color: #e6edf3;
}
.hub-rt-callout > .hub-rt-callout-body > *:first-child { margin-top: 0; }
.hub-rt-callout > .hub-rt-callout-body > *:last-child { margin-bottom: 0; }


.hub-rt pre {
  margin: 0.75rem 0;
  background: #0d1117;
  color: #e6edf3;
  padding: 0.9rem 1.1rem;
  border-radius: 0.5rem;
  overflow: auto;
  border: 1px solid var(--color-border);
  font-family: 'Fira Code', monospace;
  font-size: 0.9em;
  line-height: 1.55;
}
.hub-rt pre code {
  background: transparent;
  color: inherit;
  padding: 0;
  border: none;
  font-size: inherit;
}




.hub-rt pre .hljs-comment,
.hub-rt pre .hljs-quote,
.hub-rt pre .hljs-doctag { color: #768390; font-style: italic; }


.hub-rt pre .hljs-keyword,
.hub-rt pre .hljs-operator,
.hub-rt pre .hljs-literal,
.hub-rt pre .hljs-tag,
.hub-rt pre .hljs-selector-tag,
.hub-rt pre .hljs-name,
.hub-rt pre .hljs-deletion { color: #f47067; }


.hub-rt pre .hljs-built_in,
.hub-rt pre .hljs-type,
.hub-rt pre .hljs-variable.language_,
.hub-rt pre .hljs-title.class_,
.hub-rt pre .hljs-title.class_.inherited__,
.hub-rt pre .hljs-class .hljs-title { color: #f69d50; font-weight: 600; }


.hub-rt pre .hljs-title,
.hub-rt pre .hljs-title.function_,
.hub-rt pre .hljs-section,
.hub-rt pre .hljs-selector-id,
.hub-rt pre .hljs-selector-class,
.hub-rt pre .hljs-attr,
.hub-rt pre .hljs-attribute,
.hub-rt pre .hljs-property { color: #dcbdfb; font-weight: 600; }


.hub-rt pre .hljs-params { color: #f69d50; }


.hub-rt pre .hljs-number,
.hub-rt pre .hljs-regexp,
.hub-rt pre .hljs-meta,
.hub-rt pre .hljs-meta .hljs-keyword,
.hub-rt pre .hljs-meta-keyword { color: #6cb6ff; }


.hub-rt pre .hljs-string,
.hub-rt pre .hljs-symbol,
.hub-rt pre .hljs-link,
.hub-rt pre .hljs-bullet,
.hub-rt pre .hljs-meta .hljs-string,
.hub-rt pre .hljs-template-tag { color: #96d0ff; }


.hub-rt pre .hljs-variable,
.hub-rt pre .hljs-template-variable,
.hub-rt pre .hljs-subst { color: #adbac7; }


.hub-rt pre .hljs-addition { color: #b4f1b4; background: rgba(70, 149, 74, 0.15); }


.hub-rt pre .hljs-emphasis { font-style: italic; }
.hub-rt pre .hljs-strong { font-weight: 700; }


.hub-rt hr {
  margin: 1.25rem 0;
  border: none;
  border-top: 1px solid var(--color-border);
}


.hub-rt a {
  color: var(--color-primary);
  text-decoration: underline;
  text-decoration-color: color-mix(in srgb, var(--color-primary) 40%, transparent);
  cursor: pointer;
}
.hub-rt a:hover { text-decoration-color: var(--color-primary); }


.hub-rt mark {
  padding: 0 0.15rem;
  border-radius: 0.2rem;
  color: inherit;
}


.hub-rt-image-wrap {
  position: relative;
  display: inline-block;
  max-width: 100%;
  margin: 0.25rem 0;
}
.hub-rt-image-wrap > img {
  display: block;
  max-width: 100%;
  height: auto;
  border-radius: 0.5rem;
  background: rgba(255, 255, 255, 0.02);
  min-width: 64px;
  min-height: 32px;
  user-select: none;
}
.hub-rt-image-wrap.is-selected > img {
  outline: 2px solid var(--color-primary);
  outline-offset: 2px;
}



.hub-rt-image-wrap[data-align="center"] {
  display: table;
  max-width: 100%;
  margin: 0.75rem auto;
  clear: both;
}
.hub-rt-image-wrap[data-align="left"] {
  float: left;
  margin: 0.25rem 1rem 0.5rem 0;
  clear: left;
}
.hub-rt-image-wrap[data-align="right"] {
  float: right;
  margin: 0.25rem 0 0.5rem 1rem;
  clear: right;
}


.hub-rt-image-handle {
  position: absolute;
  width: 12px;
  height: 12px;
  background: var(--color-primary);
  border: 2px solid var(--color-background);
  border-radius: 50%;
  z-index: 4;
  user-select: none;
}
.hub-rt-image-handle.handle-nw { top: -6px;    left: -6px;   cursor: nwse-resize; }
.hub-rt-image-handle.handle-ne { top: -6px;    right: -6px;  cursor: nesw-resize; }
.hub-rt-image-handle.handle-sw { bottom: -6px; left: -6px;   cursor: nesw-resize; }
.hub-rt-image-handle.handle-se { bottom: -6px; right: -6px;  cursor: nwse-resize; }


.hub-rt-image-toolbar {
  position: absolute;
  left: 50%;
  bottom: calc(100% + 8px);
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 4px;
  border-radius: 6px;
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
  z-index: 5;
  white-space: nowrap;
  user-select: none;
}
.hub-rt-image-toolbar button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: 4px;
  border: none;
  background: transparent;
  color: var(--color-textSecondary);
  cursor: pointer;
}
.hub-rt-image-toolbar button:hover {
  background: var(--color-surfaceLight);
  color: var(--color-textPrimary);
}
.hub-rt-image-toolbar button[aria-pressed="true"] {
  background: color-mix(in srgb, var(--color-primary) 18%, transparent);
  color: var(--color-primary);
}
.hub-rt-image-toolbar-sep {
  width: 1px;
  height: 18px;
  background: var(--color-border);
  margin: 0 2px;
}

.hub-rt-image-width-input {
  width: 4.5rem;
  height: 22px;
  background: var(--color-background);
  color: var(--color-textPrimary);
  border: 1px solid var(--color-border);
  border-radius: 4px;
  padding: 0 0.4rem;
  font-size: 0.75rem;
  outline: none;
}
.hub-rt-image-width-input:focus {
  border-color: var(--color-primary);
}


.hub-rt-image-drag-handle {
  position: absolute;
  top: -14px;
  left: -14px;
  width: 22px;
  height: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  color: var(--color-textSecondary);
  cursor: grab;
  z-index: 5;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.35);
}
.hub-rt-image-drag-handle:hover {
  color: var(--color-primary);
  border-color: var(--color-primary);
}
.hub-rt-image-drag-handle:active {
  cursor: grabbing;
}


.hub-rt-image-wrap[data-rounded="1"] > img {
  border-radius: 12px;
}



.hub-rt .tableWrapper {
  margin: 0.75rem 0;
  width: 100%;
  max-width: 100%;
  overflow: hidden;
}
.hub-rt table {
  border-collapse: collapse;
  border: 1px solid var(--color-border);
  width: 100%;
  max-width: 100%;
  
}
.hub-rt th, .hub-rt td {
  border: 1px solid var(--color-border);
  padding: 0.4rem 0.6rem;
  vertical-align: top;
  position: relative;
  word-break: break-word;
}
.hub-rt th {
  background: var(--color-surface);
  font-weight: 600;
  text-align: left;
}

.hub-rt td.selectedCell, .hub-rt th.selectedCell {
  background: color-mix(in srgb, var(--color-primary) 18%, transparent);
}

.hub-rt .column-resize-handle {
  position: absolute;
  right: -2px;
  top: 0;
  bottom: 0;
  width: 4px;
  background: var(--color-primary);
  opacity: 0;
  pointer-events: auto;
  cursor: col-resize;
}
.hub-rt table:hover .column-resize-handle {
  opacity: 0.4;
}
.hub-rt .column-resize-handle:hover {
  opacity: 1;
}
.hub-rt .resize-cursor {
  cursor: col-resize;
}


.hub-rt p.is-editor-empty:first-child::before {
  content: attr(data-placeholder);
  float: left;
  color: var(--color-textMuted);
  pointer-events: none;
  height: 0;
}


.hub-rt ::selection { background: color-mix(in srgb, var(--color-primary) 30%, transparent); }

`

const AUTOSAVE_DELAY_MS = 1500

export const DocumentEditor = ({ file, onSave, onDirty, embedded }: EditorContentProps) => {
  const { t: translate } = useTranslation()
  const [savingState, setSavingState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const initial = useMemo(() => initialFromFile(file), [file])
  const pendingTimerRef = useRef<number | null>(null)

  const docScrollRef = useRef<HTMLDivElement>(null)

  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null)

  useEffect(() => {
    const html = document.documentElement
    const body = document.body
    const prevHtml = html.style.overscrollBehaviorX
    const prevBody = body.style.overscrollBehaviorX
    html.style.overscrollBehaviorX = 'contain'
    body.style.overscrollBehaviorX = 'contain'
    return () => {
      html.style.overscrollBehaviorX = prevHtml
      body.style.overscrollBehaviorX = prevBody
    }
  }, [])

  useEffect(() => {
    const onContextMenu = (e: MouseEvent): void => {
      const target = e.target as Element | null
      if (!target) return undefined
      if (target.closest('.hub-rt-sheet-wrap, .hub-rt-diagram-wrap')) return undefined
      if (!target.closest('.hub-rt')) return undefined
      e.preventDefault()
      setCtxMenu({ x: e.clientX, y: e.clientY })
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setCtxMenu(null)
    }
    document.addEventListener('contextmenu', onContextMenu)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('contextmenu', onContextMenu)
      document.removeEventListener('keydown', onKey)
    }
  }, [])

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        link: { openOnClick: false, autolink: true },
        heading: { levels: [1, 2, 3, 4, 5, 6] },
        codeBlock: false,
      }),
      CodeBlockLowlight.extend({
        addNodeView() {
          return ReactNodeViewRenderer(CodeBlockView)
        },
      }).configure({ lowlight, defaultLanguage: 'typescript' }),
      Callout,
      HubIndent,
      HubSheetNode,
      HubDiagramNode,
      Placeholder.configure({ placeholder: translate('document.startTypingYourDocument') }),
      TextStyle,
      FontFamily.configure({ types: ['textStyle'] }),
      Color.configure({ types: ['textStyle'] }),
      Highlight.configure({ multicolor: true }),
      Subscript,
      Superscript,
      TextAlign.configure({ types: ['heading', 'paragraph'] }),
      TaskList,
      TaskItem.configure({ nested: true }),
      HubImage.configure({ inline: false, allowBase64: true }),
      Table.configure({ resizable: true }),
      TableRow,
      TableHeader,
      TableCell,
      CharacterCount,
    ],
    content: initial,
    autofocus: 'start',
    immediatelyRender: false,
    editorProps: {
      attributes: {
        class: 'hub-rt',
      },
      handleDOMEvents: {
        paste: (_view, event) => {
          const target = event.target as Element | null
          if (
            target?.closest(
              '.hub-rt-sheet-wrap.is-interactive, .hub-rt-diagram-wrap.is-interactive'
            )
          ) {
            return true
          }
          return false
        },
      },
    },
    onUpdate({ editor: ed }) {
      onDirty({ json: ed.getJSON(), html: ed.getHTML() })
      if (pendingTimerRef.current !== null) {
        window.clearTimeout(pendingTimerRef.current)
      }
      setSavingState('saving')
      pendingTimerRef.current = window.setTimeout(() => {
        pendingTimerRef.current = null
        const payload = { json: ed.getJSON(), html: ed.getHTML() }
        void onSave(payload)
          .then(() => {
            setSavingState('saved')
            setErrorMsg(null)
          })
          .catch((err: unknown) => {
            setSavingState('error')
            setErrorMsg(errorMessage(err, translate('errors.saveFailed')))
          })
      }, AUTOSAVE_DELAY_MS)
    },
  })

  useEffect(() => {
    return () => {
      if (pendingTimerRef.current !== null) {
        window.clearTimeout(pendingTimerRef.current)
        pendingTimerRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    if (!editor) return undefined
    const scrollEl = docScrollRef.current
    const mountedAt = performance.now()
    const CLAW_WINDOW_MS = 2500
    let clawed = false

    const tryClaw = (): void => {
      if (clawed) return undefined
      if (performance.now() - mountedAt > CLAW_WINDOW_MS) return undefined
      if (
        document.querySelector(
          '.hub-rt-sheet-wrap.is-interactive, .hub-rt-diagram-wrap.is-interactive'
        )
      ) {
        return undefined
      }
      const active = document.activeElement
      if (!(active instanceof Element)) return undefined
      if (!active.closest('.hub-rt-sheet-wrap, .hub-rt-diagram-wrap')) return undefined
      clawed = true
      requestAnimationFrame(() => {
        editor.commands.focus('start', { scrollIntoView: false })
        if (scrollEl) scrollEl.scrollTop = 0
      })
    }

    const onFocusIn = (e: FocusEvent): void => {
      const target = e.target as Element | null
      if (target?.closest('.hub-rt-sheet-wrap, .hub-rt-diagram-wrap')) tryClaw()
    }
    document.addEventListener('focusin', onFocusIn, true)

    const tickIds: number[] = []
    for (let delay = 150; delay <= CLAW_WINDOW_MS; delay += 150) {
      tickIds.push(window.setTimeout(tryClaw, delay))
    }

    return () => {
      document.removeEventListener('focusin', onFocusIn, true)
      tickIds.forEach((id) => {
        window.clearTimeout(id)
      })
    }
  }, [editor])

  const retrySave = useCallback(() => {
    if (!editor || editor.isDestroyed) return undefined
    setSavingState('saving')
    void onSave({ json: editor.getJSON(), html: editor.getHTML() })
      .then(() => {
        setSavingState('saved')
        setErrorMsg(null)
      })
      .catch((err: unknown) => {
        setSavingState('error')
        setErrorMsg(errorMessage(err, translate('errors.saveFailed')))
      })
  }, [editor, onSave, translate])

  return (
    <EditorShell
      savingState={savingState}
      errorMsg={errorMsg}
      onRetrySave={retrySave}
      scrollable
      scrollRef={docScrollRef}
      bodyStyle={{ scrollPaddingTop: '30px', scrollPaddingBottom: '40px' }}
      embedded={embedded}
      toolbar={
        editor ? (
          <>
            <DocumentToolbar editor={editor} />
            <TableToolbar editor={editor} />
          </>
        ) : null
      }
    >
      <style>{SURFACE_CSS}</style>
      <div className="hub-editor-workspace">
        <EditorContent editor={editor} />
      </div>

      {ctxMenu && editor && (
        <>
          <div
            className="fixed inset-0 z-50"
            onMouseDown={() => {
              setCtxMenu(null)
            }}
            onContextMenu={(e) => {
              e.preventDefault()
              setCtxMenu(null)
            }}
          />
          <div
            className="hub-rt-ctx-menu fixed z-51"
            style={{
              left: Math.min(ctxMenu.x, window.innerWidth - 220),
              top: Math.min(ctxMenu.y, window.innerHeight - 320),
            }}
          >
            <CtxItem
              label={translate('document.bold')}
              shortcut="⌘B"
              onClick={() => {
                editor.chain().focus().toggleBold().run()
                setCtxMenu(null)
              }}
            />
            <CtxItem
              label={translate('document.italic')}
              shortcut="⌘I"
              onClick={() => {
                editor.chain().focus().toggleItalic().run()
                setCtxMenu(null)
              }}
            />
            <CtxItem
              label={translate('document.underline')}
              shortcut="⌘U"
              onClick={() => {
                editor.chain().focus().toggleUnderline().run()
                setCtxMenu(null)
              }}
            />
            <CtxItem
              label={translate('document.strikethrough')}
              onClick={() => {
                editor.chain().focus().toggleStrike().run()
                setCtxMenu(null)
              }}
            />
            <div className="hub-rt-ctx-divider" />
            <CtxItem
              label={translate('document.paragraph')}
              onClick={() => {
                editor.chain().focus().setParagraph().run()
                setCtxMenu(null)
              }}
            />
            <CtxItem
              label={translate('document.heading1')}
              onClick={() => {
                editor.chain().focus().toggleHeading({ level: 1 }).run()
                setCtxMenu(null)
              }}
            />
            <CtxItem
              label={translate('document.heading2')}
              onClick={() => {
                editor.chain().focus().toggleHeading({ level: 2 }).run()
                setCtxMenu(null)
              }}
            />
            <CtxItem
              label={translate('document.heading3')}
              onClick={() => {
                editor.chain().focus().toggleHeading({ level: 3 }).run()
                setCtxMenu(null)
              }}
            />
            <div className="hub-rt-ctx-divider" />
            <CtxItem
              label={translate('document.bulletList')}
              onClick={() => {
                editor.chain().focus().toggleBulletList().run()
                setCtxMenu(null)
              }}
            />
            <CtxItem
              label={translate('document.numberedList')}
              onClick={() => {
                editor.chain().focus().toggleOrderedList().run()
                setCtxMenu(null)
              }}
            />
            <CtxItem
              label={translate('document.taskList')}
              onClick={() => {
                editor.chain().focus().toggleTaskList().run()
                setCtxMenu(null)
              }}
            />
            <CtxItem
              label={translate('document.blockquote')}
              onClick={() => {
                editor.chain().focus().toggleBlockquote().run()
                setCtxMenu(null)
              }}
            />
            <div className="hub-rt-ctx-divider" />
            <CtxItem
              label={translate('document.insertLink')}
              onClick={() => {
                const url = window.prompt(translate('document.url'))
                if (url) editor.chain().focus().extendMarkRange('link').setLink({ href: url }).run()
                setCtxMenu(null)
              }}
            />
            <CtxItem
              label={translate('document.clearFormatting')}
              onClick={() => {
                editor.chain().focus().unsetAllMarks().clearNodes().run()
                setCtxMenu(null)
              }}
            />
          </div>
        </>
      )}
    </EditorShell>
  )
}

interface CtxItemProps {
  label: string
  shortcut?: string
  onClick: () => void
}

const CtxItem = ({ label, shortcut, onClick }: CtxItemProps) => (
  <button type="button" className="hub-rt-ctx-item" onClick={onClick}>
    <span>{label}</span>
    {shortcut && <span className="hub-rt-ctx-shortcut">{shortcut}</span>}
  </button>
)

export default DocumentEditor
