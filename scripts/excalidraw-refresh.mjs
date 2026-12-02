import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zip } from '../apps/workbench-fixture/zip.mjs'

const repository = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const revision = '84b91041e99223369853ed913fc11d9661b8684f'
const patch = join(repository, 'patches', 'excalidraw-editor-3.9.0-refresh.patch')
const [action, sourceArgument, outputArgument, ...extra] = process.argv.slice(2)
const source = resolve(
  sourceArgument ?? join(repository, '.workbench-cache', 'excalidraw-refresh-3.9.0')
)
const output = resolve(
  outputArgument ??
    join(repository, '.workbench-cache', 'pomdtr.excalidraw-editor-3.9.0-chorus-refresh.vsix')
)

function git(...args) {
  return execFileSync('git', args, { cwd: source, encoding: 'utf8' }).trim()
}

function prepare() {
  if (existsSync(source)) throw new Error(`Choose a new source directory: ${source}`)
  mkdirSync(dirname(source), { recursive: true })
  execFileSync(
    'git',
    ['clone', '--no-checkout', 'https://github.com/excalidraw/excalidraw-vscode.git', source],
    { stdio: 'inherit' }
  )
  git('checkout', '--detach', revision)
  git('apply', patch)
  process.stdout.write(`Prepared source: ${source}\nNo build or installation was run.\n`)
}

function filesAt(directory, prefix) {
  return readdirSync(directory, { withFileTypes: true })
    .sort((left, right) => left.name.localeCompare(right.name))
    .flatMap((entry) => {
      const path = join(directory, entry.name)
      const name = `${prefix}/${entry.name}`
      if (entry.isDirectory()) return filesAt(path, name)
      if (!entry.isFile()) throw new Error(`Cannot package a symbolic link: ${path}`)
      return [[name, readFileSync(path)]]
    })
}

function xml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

function packageExtension() {
  if (existsSync(output)) throw new Error(`Choose a new archive path: ${output}`)
  if (git('rev-parse', 'HEAD') !== revision) throw new Error('Expected the pinned 3.9.0 source')
  const manifest = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'))
  if (
    manifest.publisher !== 'pomdtr' ||
    manifest.name !== 'excalidraw-editor' ||
    manifest.version !== '3.9.0' ||
    manifest.chorusExternalRefresh !== 1
  ) {
    throw new Error('Expected the prepared Excalidraw refresh source')
  }
  const entries = [
    ...['package.json', 'LICENSE', 'README.md', 'CHANGELOG.md'].map((name) => [
      `extension/${name}`,
      readFileSync(join(source, name)),
    ]),
    ...['assets', 'dist', 'webview/dist', 'l10n'].flatMap((name) =>
      filesAt(join(source, name), `extension/${name}`)
    ),
  ]
  const host = readFileSync(join(source, 'dist', 'extension.js'), 'utf8')
  const canvas = entries
    .filter(([name]) => name.startsWith('extension/webview/dist/') && name.endsWith('.js'))
    .map(([, contents]) => contents.toString('utf8'))
  if (!host.includes('canvas-change') || !canvas.some((code) => code.includes('canvas-dirty'))) {
    throw new Error('Build the patched extension and webview before packaging')
  }
  const extensions = [...new Set(entries.map(([name]) => extname(name).slice(1)).filter(Boolean))]
  const mimeTypes = {
    json: 'application/json',
    js: 'application/javascript',
    html: 'text/html',
    css: 'text/css',
    svg: 'image/svg+xml',
    png: 'image/png',
    woff2: 'font/woff2',
    md: 'text/markdown',
    map: 'application/json',
  }
  const defaultTypes = extensions
    .map(
      (extension) =>
        `  <Default Extension="${xml(extension)}" ContentType="${mimeTypes[extension] ?? 'application/octet-stream'}"/>`
    )
    .join('\n')
  const contentTypes = `<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="vsixmanifest" ContentType="text/xml"/>
${defaultTypes}
  <Override PartName="/extension/LICENSE" ContentType="text/plain"/>
</Types>
`
  const vsixManifest = `<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">
  <Metadata>
    <Identity Language="en-US" Id="${xml(manifest.name)}" Version="${xml(manifest.version)}" Publisher="${xml(manifest.publisher)}"/>
    <DisplayName>${xml(manifest.displayName)}</DisplayName>
    <Description xml:space="preserve">${xml(manifest.description)}</Description>
    <Tags>excalidraw</Tags>
    <Categories>Visualization</Categories>
    <GalleryFlags>Public</GalleryFlags>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="${xml(manifest.engines.vscode)}"/>
    </Properties>
  </Metadata>
  <Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation>
  <Dependencies/>
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/>
    <Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE" Addressable="true"/>
  </Assets>
</PackageManifest>
`
  mkdirSync(dirname(output), { recursive: true })
  writeFileSync(
    output,
    zip([
      ['[Content_Types].xml', Buffer.from(contentTypes)],
      ['extension.vsixmanifest', Buffer.from(vsixManifest)],
      ...entries,
    ]),
    { flag: 'wx' }
  )
  process.stdout.write(`Packaged: ${output}\nNo installation was run.\n`)
}

if (extra.length || (action === 'prepare' && outputArgument)) {
  throw new Error(
    'Usage: node scripts/excalidraw-refresh.mjs prepare|package [source] [output.vsix]'
  )
}
if (action === 'prepare') prepare()
else if (action === 'package') packageExtension()
else
  throw new Error(
    'Usage: node scripts/excalidraw-refresh.mjs prepare|package [source] [output.vsix]'
  )
