import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * La CSP del repo: la meta de index.html, nginx.conf y el plugin de headers de
 * vite.config.js (dev y preview) dicen lo mismo, y dejan ver la factura escaneada (INF-7, #1563).
 *
 * El visor de la factura la muestra como `blob:` (`archivoParaMostrar`): la imagen
 * entra por `img-src blob:` y el PDF, por `frame-src 'self' blob:`. Sin
 * `frame-src`, el `<iframe>` cae en `default-src 'self'`, que no incluye `blob:`,
 * y el PDF queda en blanco. El archivo es el que se acaba de elegir: no sale de
 * Supabase, que no se abre a imágenes ni a frames.
 *
 * Ojo: la CSP de producción vive en el panel de Coolify, no acá. Este test cuida
 * el repo; la de producción se mira con `curl -I`.
 */
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const RAIZ = path.resolve(__dirname, '../..')
const leer = (archivo: string) => fs.readFileSync(path.join(RAIZ, archivo), 'utf8')

const CSPS = {
  'index.html': leer('index.html').match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)?.[1],
  'nginx.conf': leer('nginx.conf').match(/add_header Content-Security-Policy "([^"]+)"/)?.[1],
  // Tercera copia (1600-b10): la que `vite dev` y `vite preview` mandan como header, y contra la
  // que corre e2e/security.spec.js. Sin `frame-src`, el visor de la factura se probaba contra
  // una CSP más estricta que la del repo. (`public/_headers` ya no existe: producción es nginx.)
  'vite.config.js': leer('vite.config.js').match(/'Content-Security-Policy',\s*"([^"]+)"/)?.[1],
}

function directiva(csp: string, nombre: string): string[] | undefined {
  const parte = csp.split(';').map(d => d.trim().split(/\s+/)).find(([n]) => n === nombre)
  return parte?.slice(1)
}

describe('la CSP del repo', () => {
  it('está en los tres lugares, y es la misma', () => {
    expect(Object.keys(CSPS)).toHaveLength(3)
    for (const [archivo, csp] of Object.entries(CSPS)) expect(csp, archivo).toBeTruthy()
    expect(new Set(Object.values(CSPS)).size).toBe(1)
  })

  const csp = CSPS['index.html'] ?? ''

  it('deja ver la factura escaneada como blob: la imagen y el PDF', () => {
    expect(directiva(csp, 'img-src')).toContain('blob:')
    expect(directiva(csp, 'frame-src')).toEqual(["'self'", 'blob:'])
  })

  it('no abre Supabase a imágenes ni a frames: se baja por connect-src', () => {
    expect(directiva(csp, 'img-src')?.some(s => s.includes('supabase'))).toBe(false)
    expect(directiva(csp, 'frame-src')?.some(s => s.includes('supabase'))).toBe(false)
    expect(directiva(csp, 'connect-src')).toContain('https://hmuchlzmuqqxcldbzkgc.supabase.co')
    // H6 de #1803: sin comodines sobre Supabase; un proyecto ajeno no recibe datos de esta app.
    expect(directiva(csp, 'connect-src')?.some(s => s.includes('*.supabase'))).toBe(false)
  })

  it('nadie puede enmarcar la app', () => {
    expect(directiva(csp, 'frame-ancestors')).toEqual(["'none'"])
  })
})
