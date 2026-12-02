import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import en from './en.json'
import i18n from './index'

interface Catalogue {
  [key: string]: string | Catalogue
}

const leaves = (node: Catalogue, prefix = ''): [string, string][] =>
  Object.entries(node).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key
    return typeof value === 'string' ? [[path, value] as [string, string]] : leaves(value, path)
  })

interface KeyReference {
  key: string
  line: number
}

const translationReferences = (source: string, filename: string) => {
  const file = ts.createSourceFile(
    filename,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
  )
  const translators = new Set<string>()
  const hooks = new Set<string>()
  const instances = new Set<string>()
  const transComponents = new Set<string>()
  const keys: KeyReference[] = []
  const dynamic: string[] = []

  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier))
      continue
    const module = statement.moduleSpecifier.text
    const clause = statement.importClause
    if (module === '@/i18n' || module === './index') {
      if (clause?.name) instances.add(clause.name.text)
    }
    if (module !== 'react-i18next' || !clause?.namedBindings) continue
    if (!ts.isNamedImports(clause.namedBindings)) continue
    for (const binding of clause.namedBindings.elements) {
      const imported = binding.propertyName?.text ?? binding.name.text
      if (imported === 'useTranslation') hooks.add(binding.name.text)
      if (imported === 'Trans') transComponents.add(binding.name.text)
    }
  }

  const findAliases = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isObjectBindingPattern(node.name) &&
      node.initializer &&
      ts.isCallExpression(node.initializer) &&
      ts.isIdentifier(node.initializer.expression) &&
      hooks.has(node.initializer.expression.text)
    ) {
      for (const binding of node.name.elements) {
        if (
          ts.isIdentifier(binding.name) &&
          (binding.propertyName?.getText(file) ?? binding.name.text) === 't'
        )
          translators.add(binding.name.text)
      }
    }
    ts.forEachChild(node, findAliases)
  }
  findAliases(file)

  const readKey = (node: ts.Expression | undefined): void => {
    if (!node) return
    const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      keys.push({ key: node.text, line })
      return
    }
    if (
      ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isSatisfiesExpression(node)
    ) {
      readKey(node.expression)
      return
    }
    if (ts.isConditionalExpression(node)) {
      readKey(node.whenTrue)
      readKey(node.whenFalse)
      return
    }
    if (ts.isArrayLiteralExpression(node)) {
      for (const value of node.elements) readKey(value)
      return
    }
    dynamic.push(`${String(line)}: ${node.getText(file)}`)
  }

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const called = node.expression
      if (
        (ts.isIdentifier(called) && translators.has(called.text)) ||
        (ts.isPropertyAccessExpression(called) &&
          called.name.text === 't' &&
          ts.isIdentifier(called.expression) &&
          instances.has(called.expression.text))
      )
        readKey(node.arguments[0])
    }
    if (
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      transComponents.has(node.tagName.getText(file))
    ) {
      for (const attribute of node.attributes.properties) {
        if (!ts.isJsxAttribute(attribute) || attribute.name.getText(file) !== 'i18nKey') continue
        const value = attribute.initializer
        if (value && ts.isStringLiteral(value)) readKey(value)
        else if (value && ts.isJsxExpression(value)) readKey(value.expression)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return { keys, dynamic }
}

const all = leaves(en)
const paths = new Set(all.map(([path]) => path))
const plurals = all.filter(([path]) => /_(one|other)$/.test(path))
const hasKey = (key: string): boolean =>
  paths.has(key) || (paths.has(`${key}_one`) && paths.has(`${key}_other`))

describe('Drive English catalogue', () => {
  it('contains nonempty strings and no legacy plural suffixes', () => {
    expect(all.filter(([, text]) => text.trim() === '')).toEqual([])
    expect(all.filter(([key]) => key.endsWith('_plural'))).toEqual([])
  })

  it('pairs English plurals and interpolates their counts', () => {
    const invalid = plurals.filter(([key, value]) => {
      const stem = key.slice(0, key.lastIndexOf('_'))
      return (
        !paths.has(`${stem}_one`) || !paths.has(`${stem}_other`) || !value.includes('{{count}}')
      )
    })
    expect(invalid).toEqual([])
  })

  it('resolves both plural forms through the initialized instance', () => {
    expect(i18n.t('common.itemCount', { count: 1 })).toBe('1 item')
    expect(i18n.t('common.itemCount', { count: 16 })).toBe('16 items')
    expect(i18n.t('notebook.tabCount', { count: 1 })).toBe('1 tab')
    expect(i18n.t('notebook.tabCount', { count: 2 })).toBe('2 tabs')
  })
})

describe('Drive translation key coverage', () => {
  it('reads hook aliases, initialized instances, literal branches, and Trans components', () => {
    const refs = translationReferences(
      `import i18n from '@/i18n'
       import { useTranslation, Trans } from 'react-i18next'
       const { t, t: translate } = useTranslation()
       const labels = { file: i18n.t('common.files'), folder: translate('common.folders') }
       t(flag ? 'common.save' : 'common.cancel')
       const message = <Trans i18nKey="drive.selectedCount" />`,
      'fixture.tsx'
    )
    expect(refs.keys.map(({ key }) => key)).toEqual([
      'common.files',
      'common.folders',
      'common.save',
      'common.cancel',
      'drive.selectedCount',
    ])
    expect(refs.dynamic).toEqual([])
  })

  it('flags variable keys for an explicit coverage decision', () => {
    const refs = translationReferences(
      `import { useTranslation } from 'react-i18next'
       const { t } = useTranslation()
       t(keys[surface])`,
      'fixture.tsx'
    )
    expect(refs.keys).toEqual([])
    expect(refs.dynamic).toEqual(['3: keys[surface]'])
  })

  it('finds no key used by Drive source that the catalogue lacks', () => {
    const root = join(import.meta.dirname, '..')
    const sources: string[] = []
    const walk = (directory: string): void => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const full = join(directory, entry.name)
        if (entry.isDirectory()) walk(full)
        else if (/\.tsx?$/.test(entry.name) && !entry.name.includes('.test.')) sources.push(full)
      }
    }
    walk(root)
    const missing: string[] = []
    const unsupported: string[] = []
    for (const source of sources) {
      const refs = translationReferences(readFileSync(source, 'utf8'), source)
      for (const { key, line } of refs.keys) {
        if (!hasKey(key)) missing.push(`${key} (${relative(root, source)}:${String(line)})`)
      }
      unsupported.push(...refs.dynamic.map((entry) => `${relative(root, source)}:${entry}`))
    }
    expect(unsupported).toEqual([])
    expect(missing).toEqual([])
  })
})
