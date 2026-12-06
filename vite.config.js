import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import scanCajetinHandler from './api/scan-cajetin.js'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const buildId = String(Date.now())
  const env = loadEnv(mode, process.cwd(), '')
  if (env.GEMINI_API_KEY && !process.env.GEMINI_API_KEY) {
    process.env.GEMINI_API_KEY = env.GEMINI_API_KEY
  }
  if (env.VITE_GEMINI_API_KEY && !process.env.VITE_GEMINI_API_KEY) {
    process.env.VITE_GEMINI_API_KEY = env.VITE_GEMINI_API_KEY
  }

  return {
  define: {
    __CDI_BUILD_ID__: JSON.stringify(buildId)
  },
  plugins: [
    react(),
    {
      name: 'cdi-version-manifest',
      generateBundle() {
        this.emitFile({
          type: 'asset',
          fileName: 'version.json',
          source: JSON.stringify({ version: buildId, buildId })
        })
      }
    },
    {
      name: 'local-api-scan-cajetin',
      configureServer(server) {
        server.middlewares.use('/api/scan-cajetin', (req, res) => {
          let body = ''
          req.on('data', chunk => { body += chunk })
          req.on('end', async () => {
            try {
              req.body = body ? JSON.parse(body) : {}
            } catch (_) {
              req.body = {}
            }
            res.status = (code) => {
              res.statusCode = code
              return res
            }
            res.json = (obj) => {
              res.setHeader('Content-Type', 'application/json')
              res.end(JSON.stringify(obj))
            }
            await scanCajetinHandler(req, res)
          })
        })
      }
    },
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: 'auto',
      workbox: {
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: true,
        navigateFallback: null,
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
        globPatterns: ['**/*.{js,css,ico,png,svg}'],
        globIgnores: ['**/pwa-screenshot-*.png', '**/version.json'],
        navigateFallbackDenylist: [/^\/api\//, /\/version\.json/i, /supabase\.co/i]
      },
      manifest: {
        id: '/',
        name: 'CDI EXHIBICIONES',
        short_name: 'CDI EXHIBICIONES',
        description: 'Sistema de Control de Producción, Trazabilidad y Colorimetría CDI Exhibiciones',
        theme_color: '#1E293B',
        background_color: '#0B1120',
        display: 'standalone',
        orientation: 'any',
        start_url: '/',
        scope: '/',
        icons: [
          {
            src: '/pwa-icon-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any'
          },
          {
            src: '/pwa-icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any'
          },
          {
            src: '/pwa-icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable'
          }
        ],
        screenshots: [
          {
            src: '/pwa-screenshot-wide.png',
            sizes: '1280x720',
            type: 'image/png',
            form_factor: 'wide',
            label: 'Panel de Control de Producción y Trazabilidad CDI Exhibiciones'
          },
          {
            src: '/pwa-screenshot-narrow.png',
            sizes: '720x1280',
            type: 'image/png',
            form_factor: 'narrow',
            label: 'Control Móvil de Planta, Empaque y Escáner QR CDI Exhibiciones'
          }
        ]
      }
    })
  ],
  build: {
    chunkSizeWarningLimit: 3000,
    rollupOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'vendor-react',
              test: (id) =>
                id.includes('preload-helper') ||
                /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id),
              priority: 30
            },
            {
              name: 'vendor-supabase',
              test: /[\\/]node_modules[\\/]@supabase[\\/]/,
              priority: 25
            },
            {
              name: 'vendor-core',
              test: /[\\/]node_modules[\\/](dompurify|localforage)[\\/]/,
              priority: 22
            },
            {
              name: 'vendor-icons',
              test: /[\\/]node_modules[\\/]lucide-react[\\/]/,
              priority: 20
            },
            {
              name: 'vendor-qr',
              test: /[\\/]node_modules[\\/]html5-qrcode[\\/]/,
              priority: 10
            },
            {
              name: 'vendor-xlsx',
              test: /[\\/]node_modules[\\/]xlsx[\\/]/,
              priority: 10
            },
            {
              name: 'vendor-pdf',
              test: /[\\/]node_modules[\\/](jspdf|html2canvas|canvg|stackblur-canvas|svg-pathdata|rgbcolor)[\\/]/,
              priority: 10
            }
          ]
        }
      }
    }
  }
  }
})

