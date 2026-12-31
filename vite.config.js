import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import path from 'path'
import os from 'os'
import process from 'node:process'
import { execSync } from 'node:child_process'
import { fileURLToPath } from 'url'
import { respaldoNavegacionSinRed, respaldoRecursoSinRed } from './src/utils/swRespaldos'
import { exigirPrecacheCompleto } from './src/utils/swPrecache'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const cpuCount = os.availableParallelism?.() ?? os.cpus().length

// Identidad del build. Una pestaña abierta se queda con el bundle que cargó
// el día que se abrió: es lo que dejó a la usuaria cancelando pedidos con el
// modal de julio en agosto. Con esto la app se da cuenta de que hay un deploy
// nuevo aunque el navegador todavía no haya revisado el service worker
// (ver useActualizacionDisponible.ts).
function resolverBuildId() {
  const desdeCI = process.env.VITE_BUILD_ID
    || process.env.VERCEL_GIT_COMMIT_SHA
    || process.env.CF_PAGES_COMMIT_SHA
    || process.env.GITHUB_SHA
  if (desdeCI) return desdeCI.slice(0, 12)

  // El de Coolify. Con el commit apagado en el panel no viene, o viene un texto fijo («unknown»): con ése
  // todas las publicaciones tendrían la misma identidad y la app no vería la nueva.
  const desdeCoolify = process.env.SOURCE_COMMIT ?? ''
  if (/^[0-9a-f]{12,}$/i.test(desdeCoolify)) return desdeCoolify.slice(0, 12)

  try {
    return execSync('git rev-parse --short=12 HEAD', {
      stdio: ['ignore', 'pipe', 'ignore'],
    }).toString().trim()
  } catch {
    // Build fuera de un repo (tarball, contenedor sin .git): la marca de
    // tiempo alcanza, solo tiene que cambiar cuando cambia el bundle.
    return `t${Date.now().toString(36)}`
  }
}

const BUILD_ID = resolverBuildId()

// Se sirve desde la raíz y lo consulta useActualizacionDisponible.
function versionJsonPlugin() {
  return {
    name: 'emit-version-json',
    apply: 'build',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: JSON.stringify({ buildId: BUILD_ID }),
      })
    },
  }
}

function cspConnectSrcPlugin() {
  let resolvedEnv = {}

  return {
    name: 'inject-csp-connect-src',
    configResolved(config) {
      resolvedEnv = loadEnv(config.mode, config.root, 'VITE_N8N')
    },
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        const extraDomains = new Set()

        for (const [, val] of Object.entries(resolvedEnv)) {
          if (val) {
            try {
              extraDomains.add(new URL(val).origin)
            } catch {
              // Ignore invalid URLs
            }
          }
        }

        if (extraDomains.size === 0) return html

        const domainsStr = [...extraDomains].join(' ')
        return html.replace(
          /connect-src 'self'/,
          `connect-src 'self' ${domainsStr}`
        )
      }
    }
  }
}

// nginx.conf (y el panel de Coolify en prod) son los que mandan estos headers
// de verdad; acá sólo se replican para que e2e/security.spec.js pueda
// verificarlos contra `vite dev` / `vite preview`, que playwright.config.ts
// usa como servidor de los tests (nunca contra nginx). La CSP de acá es la
// cuarta copia: `src/test/csp.contract.test.ts` la compara con las otras tres.
function securityHeadersDevPlugin() {
  const setHeaders = (res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin')
    res.setHeader('Permissions-Policy', 'geolocation=(self), camera=(), microphone=(), payment=()')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' https://maps.googleapis.com blob:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https://*.googleapis.com https://*.gstatic.com https://*.google.com https://*.googleusercontent.com https://*.tile.openstreetmap.org https://*.basemaps.cartocdn.com; connect-src 'self' https://hmuchlzmuqqxcldbzkgc.supabase.co wss://hmuchlzmuqqxcldbzkgc.supabase.co https://*.googleapis.com https://*.gstatic.com https://*.ingest.sentry.io https://*.ingest.us.sentry.io https://*.ingest.de.sentry.io; frame-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'; form-action 'self';"
    )
  }

  return {
    name: 'security-headers-dev',
    configureServer(server) {
      server.middlewares.use((_req, res, next) => {
        setHeaders(res)
        next()
      })
    },
    configurePreviewServer(server) {
      server.middlewares.use((_req, res, next) => {
        setHeaders(res)
        next()
      })
    }
  }
}

// El preámbulo de React Refresh que @vitejs/plugin-react le agrega al
// index.html de dev es un <script type="module"> INLINE, y el script-src de
// arriba no lleva 'unsafe-inline': el navegador lo bloquea, `window.$RefreshReg$`
// nunca se define, y el wrapper que el plugin le pega a todo módulo con
// componentes tira "can't detect preamble". La app no monta y `npm run dev`
// queda en pantalla blanca en cualquier navegador que respete el CSP.
// (El <meta http-equiv="Content-Security-Policy"> de index.html no tiene nada
// que ver: el preámbulo se inyecta antes que el meta. El que bloquea es el
// header de securityHeadersDevPlugin, que no se toca: existe para que
// e2e/security.spec.js pueda verificarlo contra `vite dev` / `vite preview`.)
//
// El mismo plugin publica ese preámbulo como módulo virtual, que se sirve
// desde el propio origen y por lo tanto pasa el CSP. Acá se cambia uno por el
// otro. El texto a reemplazar sale de `react.preambleCode` —la constante del
// propio plugin, declarada en sus tipos—, no de un regex escrito a mano: si una
// versión nueva lo cambia, no hay nada que se desincronice en silencio. El
// <script> inline sobrevive y el chequeo del final corta el arranque.
const PREAMBULO_VIRTUAL = '/@id/__x00__@vitejs/plugin-react/preamble'

// Un <script> sin `src`. Bajo este CSP es código muerto, y se manifiesta como
// una pantalla en blanco sin causa visible: mejor que no arranque. El mensaje
// se lee en la terminal de `npm run dev`, no en el navegador: el overlay de
// error de Vite es a su vez un script inline, así que este CSP también lo
// bloquea y la pestaña queda igual de blanca.
const SCRIPT_INLINE = /<script(?![^>]*\ssrc=)[^>]*>[\s\S]*?<\/script>/

function preambuloReactSinInlinePlugin() {
  let base = '/'

  return {
    name: 'react-preamble-sin-inline',
    apply: 'serve',
    configResolved(config) {
      base = config.base
    },
    transformIndexHtml: {
      // 'post': el tag lo inyecta @vitejs/plugin-react, que corre en 'pre'.
      order: 'post',
      handler(html) {
        const inline = `<script type="module">${react.preambleCode.replace('__BASE__', base)}</script>`
        const nuevo = html.replace(
          inline,
          `<script type="module" src="${PREAMBULO_VIRTUAL}"></script>`
        )

        const sobreviviente = nuevo.match(SCRIPT_INLINE)
        if (sobreviviente) {
          throw new Error(
            'El index.html de dev quedó con un <script> inline, que el CSP del ' +
            'dev server bloquea (pantalla en blanco, sin error de chunk):\n\n' +
            `${sobreviviente[0].slice(0, 400)}\n\n` +
            'Si es el preámbulo de React Refresh, @vitejs/plugin-react cambió ' +
            'cómo lo emite: ver preambuloReactSinInlinePlugin en vite.config.js.'
          )
        }

        return nuevo
      },
    },
  }
}

// Los archivos que emitió este build, para comparar contra lo que guarda el
// service worker (ver `manifestTransforms` más abajo).
const archivosDelBuild = new Set()

function anotarArchivosDelBuildPlugin() {
  return {
    name: 'anotar-archivos-del-build',
    apply: 'build',
    // Con `--watch` cada vuelta es un build nuevo: sin esto se compararía contra los nombres de la anterior.
    buildStart() {
      archivosDelBuild.clear()
    },
    generateBundle: {
      order: 'post',
      handler(_opciones, bundle) {
        for (const archivo of Object.keys(bundle)) archivosDelBuild.add(archivo)
      },
    },
  }
}

export default defineConfig({
  define: {
    __APP_BUILD_ID__: JSON.stringify(BUILD_ID),
  },

  plugins: [
    securityHeadersDevPlugin(),
    cspConnectSrcPlugin(),
    preambuloReactSinInlinePlugin(),
    versionJsonPlugin(),
    anotarArchivosDelBuildPlugin(),
    react(),
    VitePWA({
      // El registro lo hace la app a mano, en `src/utils/serviceWorker.ts`:
      // el modo inline del plugin inyecta un <script> inline y el CSP de
      // index.html no permite scripts inline.
      injectRegister: false,
      // 'prompt', NO 'autoUpdate': la recarga la decide la usuaria con el
      // cartel (BannerActualizacion). Un reload sorpresa mientras carga un
      // pedido le borra lo tipeado.
      registerType: 'prompt',
      // selfDestroying debe estar en false para que el SW persista y la PWA
      // funcione offline (Workbox precache + Dexie). El deploy previo con
      // selfDestroying:true ya desregistró SW corruptos; ahora los usuarios
      // registran un SW válido que habilita el modo offline real.
      selfDestroying: false,
      includeAssets: ['favicon.ico', 'apple-touch-icon.png'],
      manifest: {
        name: 'Crecer Distribuciones',
        short_name: 'Crecer',
        description: 'Sistema de gestion para distribuidora de alimentos',
        theme_color: '#0E5A75',
        background_color: '#f5f5f4',
        display: 'standalone',
        orientation: 'portrait-primary',
        scope: '/',
        start_url: '/',
        categories: ['business', 'productivity'],
        // Sólo PNG y opacos (ver el comentario de los íconos en index.html). El de
        // 180 es el de iOS: el iOS reciente también elige del manifest.
        icons: [
          {
            src: 'pwa-64x64.png',
            sizes: '64x64',
            type: 'image/png'
          },
          {
            src: 'apple-touch-icon.png',
            sizes: '180x180',
            type: 'image/png'
          },
          {
            src: 'pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png'
          },
          {
            src: 'pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any'
          },
          {
            src: 'maskable-icon-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable'
          }
        ],
        screenshots: [
          {
            src: 'screenshot-wide.png',
            sizes: '1280x720',
            type: 'image/png',
            form_factor: 'wide',
            label: 'Dashboard de Distribuidora'
          },
          {
            src: 'screenshot-narrow.png',
            sizes: '640x1136',
            type: 'image/png',
            form_factor: 'narrow',
            label: 'Vista movil de pedidos'
          }
        ],
        shortcuts: [
          {
            name: 'Nuevo Pedido',
            short_name: 'Pedido',
            description: 'Crear un nuevo pedido',
            url: '/?action=nuevo-pedido',
            icons: [{ src: 'shortcut-pedido.png', sizes: '96x96' }]
          },
          {
            name: 'Ver Clientes',
            short_name: 'Clientes',
            description: 'Lista de clientes',
            url: '/?vista=clientes',
            icons: [{ src: 'shortcut-clientes.png', sizes: '96x96' }]
          }
        ]
      },
      workbox: {
        runtimeCaching: [
          // PRIMERA a proposito: el router de workbox se queda con la primera
          // ruta que matchea. Las navegaciones van a la RED primero y solo
          // caen al cache si la red falla.
          //
          // El porque, que es el motivo de existir de esta entrada: si la
          // navegacion se sirve del cache y WebKit no puede leer el cuerpo
          // guardado (purga sus archivos y deja el indice: pasa en iOS), la
          // pagina muere con "WebKitBlobResource error 1" y no hay JS que lo
          // pueda atajar, porque el fallo ocurre al streamear la respuesta.
          // Yendo a la red primero, un telefono con senal nunca toca esa
          // bomba. Sin senal cae al cache, que es para lo que esta.
          //
          // El cache es el index.html que precacheo el propio SW (#1267), no
          // el ultimo HTML de la red: ese podia ser de otra version que la del
          // SW al mando y, si era mas viejo, su JS de entrada ya no estaba en
          // el precache y la app quedaba en el spinner de arranque. Por eso
          // `cacheWillUpdate` no guarda nada y `cachedResponseWillBeUsed`
          // cambia lo que haya por el index.html del precache. Sigue siendo
          // NetworkFirst y no NetworkOnly porque workbox-build solo acepta
          // `networkTimeoutSeconds` con NetworkFirst. `html-cache` ya no se
          // escribe: en los telefonos que lo tenian queda una entrada muerta.
          // La app es una SPA: el mismo HTML sirve para cualquier ruta, tambien
          // la que nunca se abrio online (iOS restaura la ultima URL).
          {
            urlPattern: ({ request }) => request.mode === 'navigate',
            handler: 'NetworkFirst',
            options: {
              cacheName: 'html-cache',
              // Con senal mala no la hacemos esperar: a los 3 s sirve el shell.
              networkTimeoutSeconds: 3,
              plugins: [{
                cacheWillUpdate: async () => null,
                cachedResponseWillBeUsed: respaldoNavegacionSinRed,
              }],
            },
          },
          {
            urlPattern: /\.(?:png|jpg|jpeg|svg|gif|webp)$/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'images-cache',
              expiration: {
                maxEntries: 60,
                maxAgeSeconds: 60 * 60 * 24 * 30
              }
            }
          },
          {
            urlPattern: /\.(?:woff|woff2|ttf|eot)$/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'fonts-cache',
              expiration: {
                maxEntries: 20,
                maxAgeSeconds: 60 * 60 * 24 * 365
              }
            }
          },
          {
            urlPattern: /\.(?:js|css)$/i,
            handler: 'StaleWhileRevalidate',
            options: {
              cacheName: 'static-resources',
              expiration: {
                maxEntries: 100,
                maxAgeSeconds: 60 * 60 * 24 * 7
              },
              // Sin red y sin copia aca, el precache: tras un deploy el HTML
              // nuevo corre con el SW viejo, que no rutea los chunks del build
              // nuevo aunque el SW que espera ya los dejo en el precache (#1267).
              plugins: [{ handlerDidError: respaldoRecursoSinRed }]
            }
          }
        ],
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
        globIgnores: ['**/*.map'],
        // Corta el build si al precache le falta algo de la app: el porqué, en
        // src/utils/swPrecache.ts.
        manifestTransforms: [
          (manifest) => {
            exigirPrecacheCompleto(manifest.map(entrada => entrada.url), archivosDelBuild)
            return { manifest, warnings: [] }
          },
        ],
        cleanupOutdatedCaches: true,
        // Sin navigateFallback a propósito: workbox lo registra ANTES que
        // runtimeCaching y se comería la ruta network-first de arriba, que es
        // la que evita el "WebKitBlobResource error 1". El fallback offline
        // ahora lo da esa misma ruta (html-cache con clave única).
        navigateFallback: undefined,
        // Por el mismo motivo. Con el default ('index.html') la ruta de
        // precache resuelve "/" contra el index.html precacheado y se queda
        // ella con la navegación, antes de que la vea el network-first.
        directoryIndex: null,
        // Los dos en false a propósito, y es el corazón del arreglo de marzo:
        // el SW nuevo se queda ESPERANDO en vez de tomar control de la pestaña
        // abierta. Así la sesión en curso sigue sirviéndose del precache viejo
        // —completo y consistente— y los import() lazy del bundle viejo no se
        // van a 404. El salto al build nuevo lo dispara el botón "Actualizar"
        // del cartel, vía aplicarActualizacionSW(). Eso vale para la pestaña
        // abierta: una navegación nueva va a la red (arriba) y trae el HTML
        // del build nuevo con el SW viejo al mando; sus chunks los sirve el
        // respaldo de la ruta de JS/CSS (#1267).
        skipWaiting: false,
        clientsClaim: false
      },
      devOptions: {
        enabled: false,
        type: 'module'
      }
    })
  ],

  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@components': path.resolve(__dirname, './src/components'),
      '@hooks': path.resolve(__dirname, './src/hooks'),
      '@services': path.resolve(__dirname, './src/services'),
      '@utils': path.resolve(__dirname, './src/utils'),
      '@lib': path.resolve(__dirname, './src/lib')
    }
  },

  build: {
    chunkSizeWarningLimit: 500,
    rollupOptions: {
      output: {
        manualChunks(id) {
          // El helper de precarga de Vite (`__vitePreload`) lo usa cada import()
          // de la app. Sin esta regla Rollup lo dejaba dentro de `lib-pdf`
          // (jsPDF también hace import() adentro), y el chunk de entrada
          // importaba los 378 KB de jsPDF al arrancar sólo para tener ese helper.
          if (id.includes('vite/preload-helper')) {
            return 'vendor-react'
          }

          if (id.includes('node_modules/react/') ||
              id.includes('node_modules/react-dom/')) {
            return 'vendor-react'
          }

          if (id.includes('node_modules/@radix-ui/') ||
              id.includes('node_modules/lucide-react/')) {
            return 'vendor-ui'
          }

          if (id.includes('node_modules/@supabase/')) {
            return 'vendor-supabase'
          }

          if (id.includes('node_modules/@sentry/')) {
            return 'vendor-sentry'
          }

          if (id.includes('node_modules/jspdf/')) {
            return 'lib-pdf'
          }

          if (id.includes('node_modules/exceljs/')) {
            return 'lib-excel'
          }

          if (id.includes('node_modules/zod/')) {
            return 'lib-validation'
          }

          if (id.includes('node_modules/react-window/')) {
            return 'lib-virtual'
          }
        },

        chunkFileNames: (chunkInfo) => {
          const facadeModuleId = chunkInfo.facadeModuleId
            ? chunkInfo.facadeModuleId.split('/').pop()
            : 'chunk'
          return `assets/${chunkInfo.name || facadeModuleId}-[hash].js`
        }
      }
    },
    minify: 'esbuild',
    sourcemap: false,
    target: 'es2020'
  },

  optimizeDeps: {
    include: [
      'react',
      'react-dom',
      '@supabase/supabase-js',
      'lucide-react',
      'zod'
    ],
    exclude: [
      'jspdf',
      'exceljs'
    ]
  },

  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: './src/test/setup.js',
    // `virtual:pwa-register` lo genera el plugin durante el build; bajo vitest
    // el id virtual no resuelve y rompe la carga del archivo que lo importe.
    alias: {
      'virtual:pwa-register': path.resolve(__dirname, 'src/test/stubs/pwaRegister.ts')
    },
    include: ['src/**/*.{test,spec}.{js,jsx,ts,tsx}'],
    // El default (5s) produce timeouts aleatorios en tests jsdom pesados
    // cuando la máquina está cargada (p. ej. la suite completa en el hook
    // de pre-commit): fallaba un test distinto en cada corrida.
    //
    // 15 s ya no alcanza (#951, #960): medida SIN carga extra, la suite completa
    // deja a ModalPedido.sheet en 14,1 s (solo, 3,5 s) y hay 71 tests de más de
    // 3 s; con otra corrida en paralelo fallan 3-5 tests distintos por corrida,
    // casi siempre en archivos que nadie había listado. Subirlo NO es lo único
    // que se hizo: setup.js saca el delay de userEvent y alarga el findBy, que
    // son las otras dos causas. Un test colgado de verdad sigue fallando, sólo
    // que a los 30 s.
    testTimeout: 30000,
    // El beforeAll que precarga chunks lazy (ConfirmacionSobreModalAMano) importa
    // ModalCompra y compañía: bajo carga pasa de los 10 s del default.
    hookTimeout: 30000,
    // Sin tope, vitest levanta un fork jsdom por core lógico; en máquinas
    // con muchos cores (20+) se autosaturan y vuelven los timeouts.
    maxWorkers: Number(process.env.VITEST_MAX_WORKERS)
      || Math.min(6, Math.max(2, Math.floor(cpuCount / 2))),
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html', 'lcov'],
      exclude: [
        'node_modules/',
        'src/test/',
        'src/**/*.d.ts',
        'src/vite-env.d.ts',
        'src/main.jsx'
      ],
      thresholds: {
        statements: 50,
        branches: 40,
        functions: 45,
        lines: 50
      }
    }
  }
})
