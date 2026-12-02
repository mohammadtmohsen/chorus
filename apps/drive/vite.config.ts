import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath, URL } from 'node:url'
import { cpSync, createReadStream, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, extname, join, resolve, sep } from 'node:path'

const require = createRequire(import.meta.url)
const excalidrawDirectory = dirname(dirname(dirname(require.resolve('@excalidraw/excalidraw'))))
const pdfjsDirectory = dirname(dirname(require.resolve('pdfjs-dist')))
const bundledDirectories = [
  { route: '/excalidraw-assets/fonts/', directory: join(excalidrawDirectory, 'dist/prod/fonts') },
  ...['wasm', 'cmaps', 'standard_fonts', 'iccs'].map((name) => ({
    route: `/pdfjs/${name}/`,
    directory: join(pdfjsDirectory, name),
  })),
]
const assetContentTypes: Record<string, string> = {
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.js': 'text/javascript',
  '.ttf': 'font/ttf',
  '.icc': 'application/vnd.iccprofile',
}

export default defineConfig({
  base: './',
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'drive-local-assets',
      configureServer(server) {
        for (const asset of bundledDirectories) {
          server.middlewares.use(asset.route, (request, response, next) => {
            let target: string
            try {
              const pathname = new URL(request.url ?? '/', 'http://localhost').pathname
              target = resolve(asset.directory, `.${decodeURIComponent(pathname)}`)
            } catch {
              next()
              return
            }
            if (!target.startsWith(`${asset.directory}${sep}`)) {
              next()
              return
            }
            const stream = createReadStream(target)
            stream.on('error', () => {
              if (!response.headersSent) response.statusCode = 404
              response.end()
            })
            response.setHeader(
              'Content-Type',
              assetContentTypes[extname(target)] ?? 'application/octet-stream'
            )
            stream.pipe(response)
          })
        }
      },
      closeBundle() {
        for (const asset of bundledDirectories) {
          const destination = fileURLToPath(new URL(`./dist${asset.route}`, import.meta.url))
          mkdirSync(destination, { recursive: true })
          cpSync(asset.directory, destination, { recursive: true })
        }
      },
      transformIndexHtml: {
        order: 'post',
        handler: (html) => html.replaceAll(/(src|href)="\.\/assets\//g, '$1="/assets/'),
      },
    },
  ],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  build: { sourcemap: false },
})
