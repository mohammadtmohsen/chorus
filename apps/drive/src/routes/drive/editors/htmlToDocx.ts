import i18n from '@/i18n'
import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  HeadingLevel,
  ImageRun,
  LevelFormat,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  type IParagraphOptions,
  type ParagraphChild,
} from 'docx'

const ORDERED_REF = 'flowdrive-ordered'

const MONO_FONT = 'Courier New'
const MAX_IMAGE_PX = 600

interface InlineStyle {
  bold?: boolean
  italics?: boolean
  underline?: boolean
  strike?: boolean
  mono?: boolean
  color?: string
  highlight?: string
  superScript?: boolean
  subScript?: boolean
  link?: string
}

const isElement = (n: Node): n is HTMLElement => n.nodeType === Node.ELEMENT_NODE

const toHex = (raw: string | null | undefined): string | undefined => {
  if (!raw) return undefined
  const v = raw.trim()
  const hex = /^#([0-9a-f]{6})$/i.exec(v)
  if (hex?.[1]) return hex[1].toLowerCase()
  const short = /^#([0-9a-f]{3})$/i.exec(v)
  if (short?.[1]) {
    const [r = '', g = '', b = ''] = short[1].split('')
    return `${r}${r}${g}${g}${b}${b}`.toLowerCase()
  }
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(v)
  if (rgb?.[1] && rgb[2] && rgb[3]) {
    const c = (n: string): string =>
      Math.max(0, Math.min(255, Number(n)))
        .toString(16)
        .padStart(2, '0')
    return `${c(rgb[1])}${c(rgb[2])}${c(rgb[3])}`.toLowerCase()
  }
  return undefined
}

const styleFor = (el: HTMLElement, base: InlineStyle): InlineStyle => {
  const next: InlineStyle = { ...base }
  switch (el.tagName) {
    case 'STRONG':
    case 'B':
      next.bold = true
      break
    case 'EM':
    case 'I':
      next.italics = true
      break
    case 'U':
      next.underline = true
      break
    case 'S':
    case 'STRIKE':
    case 'DEL':
      next.strike = true
      break
    case 'CODE':
    case 'KBD':
    case 'SAMP':
      next.mono = true
      break
    case 'SUP':
      next.superScript = true
      break
    case 'SUB':
      next.subScript = true
      break
    case 'MARK': {
      next.highlight = toHex(el.style.backgroundColor) ?? 'ffff00'
      break
    }
    case 'A': {
      const href = el.getAttribute('href')
      if (href) next.link = href
      break
    }
    default:
      break
  }
  const color = toHex(el.style.color)
  if (color) next.color = color
  const bg = toHex(el.style.backgroundColor)
  if (bg && el.tagName !== 'MARK') next.highlight = bg
  return next
}

const runFrom = (text: string, style: InlineStyle): TextRun =>
  new TextRun({
    text,
    ...(style.bold ? { bold: true } : {}),
    ...(style.italics ? { italics: true } : {}),
    ...(style.underline ? { underline: {} } : {}),
    ...(style.strike ? { strike: true } : {}),
    ...(style.mono ? { font: MONO_FONT } : {}),
    ...(style.color ? { color: style.color } : {}),
    ...(style.highlight ? { shading: { type: ShadingType.CLEAR, fill: style.highlight } } : {}),
    ...(style.superScript ? { superScript: true } : {}),
    ...(style.subScript ? { subScript: true } : {}),
  })

const DATA_URL_RE = /^data:(image\/([a-z0-9.+-]+));base64,(.*)$/i

type DocxImageType = 'png' | 'jpg' | 'gif' | 'bmp'

const imageTypeFor = (subtype: string): DocxImageType | null => {
  const s = subtype.toLowerCase()
  if (s === 'png') return 'png'
  if (s === 'jpeg' || s === 'jpg') return 'jpg'
  if (s === 'gif') return 'gif'
  if (s === 'bmp') return 'bmp'
  return null
}

const base64ToBytes = (b64: string): Uint8Array => {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i)
  return out
}

const imageSize = (src: string): Promise<{ w: number; h: number } | null> =>
  new Promise((resolve) => {
    const img = new Image()
    img.onload = () => {
      resolve({ w: img.naturalWidth, h: img.naturalHeight })
    }
    img.onerror = () => {
      resolve(null)
    }
    img.src = src
  })

const imageRunFrom = async (el: HTMLElement): Promise<ImageRun | null> => {
  const src = el.getAttribute('src') ?? ''
  const m = DATA_URL_RE.exec(src)
  if (!m) return null
  const type = imageTypeFor(m[2] ?? '')
  if (!type) return null
  const size = (await imageSize(src)) ?? { w: MAX_IMAGE_PX, h: MAX_IMAGE_PX }
  const attrW = Number(el.getAttribute('width'))
  const targetW = Math.min(MAX_IMAGE_PX, Number.isFinite(attrW) && attrW > 0 ? attrW : size.w)
  const scale = size.w > 0 ? targetW / size.w : 1
  return new ImageRun({
    type,
    data: base64ToBytes(m[3] ?? ''),
    transformation: {
      width: Math.max(1, Math.round(targetW)),
      height: Math.max(1, Math.round(size.h * scale)),
    },
  })
}

const collectInline = async (node: Node, style: InlineStyle): Promise<ParagraphChild[]> => {
  const out: ParagraphChild[] = []

  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.textContent ?? ''
    if (text.length > 0) out.push(runFrom(text, style))
    return out
  }

  if (!isElement(node)) return out

  if (node.tagName === 'BR') {
    out.push(new TextRun({ text: '', break: 1 }))
    return out
  }

  if (node.tagName === 'IMG') {
    const run = await imageRunFrom(node)
    if (run) out.push(run)
    else {
      const alt = node.getAttribute('alt')
      if (alt)
        out.push(runFrom(i18n.t('export.imagePlaceholder', { alt }), { ...style, italics: true }))
    }
    return out
  }

  const nextStyle = styleFor(node, style)
  const children: ParagraphChild[] = []
  for (const child of Array.from(node.childNodes)) {
    children.push(...(await collectInline(child, nextStyle)))
  }

  if (node.tagName === 'A' && nextStyle.link) {
    out.push(
      new ExternalHyperlink({
        link: nextStyle.link,
        children: children.length > 0 ? children : [runFrom(nextStyle.link, nextStyle)],
      })
    )
    return out
  }

  out.push(...children)
  return out
}

const HEADINGS: Record<string, (typeof HeadingLevel)[keyof typeof HeadingLevel]> = {
  H1: HeadingLevel.HEADING_1,
  H2: HeadingLevel.HEADING_2,
  H3: HeadingLevel.HEADING_3,
  H4: HeadingLevel.HEADING_4,
  H5: HeadingLevel.HEADING_5,
  H6: HeadingLevel.HEADING_6,
}

const ALIGNMENTS: Record<string, (typeof AlignmentType)[keyof typeof AlignmentType]> = {
  left: AlignmentType.LEFT,
  center: AlignmentType.CENTER,
  right: AlignmentType.RIGHT,
  justify: AlignmentType.JUSTIFIED,
}

const alignOpt = (el: HTMLElement): Pick<IParagraphOptions, 'alignment'> | object => {
  const a = ALIGNMENTS[el.style.textAlign]
  return a ? { alignment: a } : {}
}

type Block = Paragraph | Table

const listBlocks = async (el: HTMLElement, level: number): Promise<Block[]> => {
  const ordered = el.tagName === 'OL'
  const out: Block[] = []
  for (const li of Array.from(el.children)) {
    if (!isElement(li) || li.tagName !== 'LI') continue
    const nested: HTMLElement[] = []
    const inlineNodes: Node[] = []
    for (const child of Array.from(li.childNodes)) {
      if (isElement(child) && (child.tagName === 'UL' || child.tagName === 'OL')) {
        nested.push(child)
      } else {
        inlineNodes.push(child)
      }
    }
    const children: ParagraphChild[] = []
    for (const n of inlineNodes) children.push(...(await collectInline(n, {})))
    out.push(
      new Paragraph({
        children,
        ...(ordered
          ? { numbering: { reference: ORDERED_REF, level: Math.min(level, 4) } }
          : { bullet: { level: Math.min(level, 4) } }),
      })
    )
    for (const sub of nested) out.push(...(await listBlocks(sub, level + 1)))
  }
  return out
}

const tableBlock = async (el: HTMLElement): Promise<Table> => {
  const rows: TableRow[] = []
  const trs = el.querySelectorAll('tr')
  for (const tr of Array.from(trs)) {
    const cells: TableCell[] = []
    for (const cell of Array.from(tr.children)) {
      if (!isElement(cell)) continue
      if (cell.tagName !== 'TD' && cell.tagName !== 'TH') continue
      const inner = await blocksFrom(cell)
      const fill = toHex(cell.style.backgroundColor)
      const colSpan = Number(cell.getAttribute('colspan'))
      const rowSpan = Number(cell.getAttribute('rowspan'))
      cells.push(
        new TableCell({
          children: inner.length > 0 ? inner : [new Paragraph({ children: [] })],
          ...(fill ? { shading: { type: ShadingType.CLEAR, fill } } : {}),
          ...(Number.isFinite(colSpan) && colSpan > 1 ? { columnSpan: colSpan } : {}),
          ...(Number.isFinite(rowSpan) && rowSpan > 1 ? { rowSpan } : {}),
        })
      )
    }
    if (cells.length > 0) rows.push(new TableRow({ children: cells }))
  }
  return new Table({
    rows:
      rows.length > 0
        ? rows
        : [
            new TableRow({
              children: [new TableCell({ children: [new Paragraph({ children: [] })] })],
            }),
          ],
    width: { size: 100, type: WidthType.PERCENTAGE },
  })
}

const blocksFrom = async (root: HTMLElement): Promise<Block[]> => {
  const out: Block[] = []

  for (const node of Array.from(root.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = (node.textContent ?? '').trim()
      if (text) out.push(new Paragraph({ children: [runFrom(text, {})] }))
      continue
    }
    if (!isElement(node)) continue

    const tag = node.tagName

    if (HEADINGS[tag]) {
      out.push(
        new Paragraph({
          heading: HEADINGS[tag],
          ...alignOpt(node),
          children: await collectInline(node, {}),
        })
      )
      continue
    }

    if (tag === 'P') {
      out.push(
        new Paragraph({
          ...alignOpt(node),
          children: await collectInline(node, {}),
        })
      )
      continue
    }

    if (tag === 'UL' || tag === 'OL') {
      out.push(...(await listBlocks(node, 0)))
      continue
    }

    if (tag === 'BLOCKQUOTE') {
      const paras = node.children.length > 0 ? Array.from(node.children) : [node]
      for (const p of paras) {
        if (!isElement(p)) continue
        out.push(
          new Paragraph({
            children: await collectInline(p, { italics: true }),
            indent: { left: 720 },
            border: {
              left: { style: BorderStyle.SINGLE, size: 12, color: '888888', space: 8 },
            },
          })
        )
      }
      continue
    }

    if (tag === 'PRE') {
      const text = node.textContent
      for (const line of text.replace(/\n$/, '').split('\n')) {
        out.push(
          new Paragraph({
            children: [runFrom(line || ' ', { mono: true })],
            shading: { type: ShadingType.CLEAR, fill: 'f4f4f4' },
          })
        )
      }
      continue
    }

    if (tag === 'HR') {
      out.push(
        new Paragraph({
          children: [],
          border: {
            bottom: { style: BorderStyle.SINGLE, size: 6, color: 'cccccc', space: 1 },
          },
        })
      )
      continue
    }

    if (tag === 'TABLE') {
      out.push(await tableBlock(node))
      continue
    }

    if (tag === 'IMG') {
      const run = await imageRunFrom(node)
      if (run) out.push(new Paragraph({ children: [run] }))
      continue
    }

    const inner = await blocksFrom(node)
    if (inner.length > 0) {
      out.push(...inner)
      continue
    }

    const children = await collectInline(node, {})
    if (children.length > 0) out.push(new Paragraph({ children }))
  }

  return out
}

export const docxFromHtml = async (html: string, title: string): Promise<Blob> => {
  const parsed = new DOMParser().parseFromString(html, 'text/html')
  const blocks = await blocksFrom(parsed.body)

  const doc = new Document({
    title,
    numbering: {
      config: [
        {
          reference: ORDERED_REF,
          levels: [0, 1, 2, 3, 4].map((level) => ({
            level,
            format: LevelFormat.DECIMAL,
            text: `%${String(level + 1)}.`,
            alignment: AlignmentType.START,
            style: { paragraph: { indent: { left: 720 * (level + 1), hanging: 360 } } },
          })),
        },
      ],
    },
    sections: [
      {
        children: blocks.length > 0 ? blocks : [new Paragraph({ children: [] })],
      },
    ],
  })

  return Packer.toBlob(doc)
}
