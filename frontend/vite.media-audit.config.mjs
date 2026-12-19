import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { collapseWordVariants, readHebrewMediaInventory } from '../scripts/hebrew-media-inventory.mjs'

const root = fileURLToPath(new URL('.', import.meta.url))
const assets = '^/(?:api/v1/(?:hebrew/(?:audio|image)/|audio/(?:anki|letter|word|play|play-raw)/|image/anki/)|images/words/)'

function mountInventory(server) {
  server.middlewares.use((req, res, next) => {
    if (!['GET', 'HEAD'].includes(req.method)) {
      res.writeHead(405, { Allow: 'GET, HEAD' }).end()
      return
    }
    const path = req.url?.split('?')[0]
    if (path === '/') {
      res.writeHead(302, { Location: '/hebrew-media-audit.html' }).end()
      return
    }
    if (path !== '/audit/inventory.json') return next()
    try {
      const lessons = collapseWordVariants(readHebrewMediaInventory())
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
        .end(JSON.stringify({ lessons }))
    } catch (error) {
      server.config.logger.error(`Media inventory: ${error.message}`)
      res.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'Could not read data/memorize.db.' }))
    }
  })
}

export default defineConfig({
  root,
  publicDir: false,
  plugins: [react(), {
    name: 'local-hebrew-media-inventory',
    configureServer: mountInventory,
    configurePreviewServer: mountInventory,
  }],
  build: {
    outDir: 'dist-hebrew-media-audit',
    rollupOptions: { input: fileURLToPath(new URL('hebrew-media-audit.html', import.meta.url)) },
  },
  preview: {
    host: '127.0.0.1', port: 5200, strictPort: true,
    allowedHosts: process.env.HEBREW_AUDIT_HOST ? [process.env.HEBREW_AUDIT_HOST] : [],
  },
  server: {
    host: '127.0.0.1', port: 5199, strictPort: true, cors: false,
    fs: { strict: true, allow: [root] },
    proxy: {
      [assets]: {
        target: 'http://127.0.0.1:5174',
        configure(proxy) {
          proxy.on('proxyReq', proxyRequest => {
            proxyRequest.removeHeader('Cookie')
            proxyRequest.removeHeader('Authorization')
          })
        },
      },
    },
  },
  // The standalone audit entry is never part of the main app build.
  appType: 'mpa',
})
