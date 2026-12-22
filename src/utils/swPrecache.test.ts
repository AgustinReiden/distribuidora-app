/**
 * El control del precache (ver el porqué en `swPrecache.ts`). El caso real: el
 * `sw.js` publicado del 01/12 al 22/12 de 2026 guardaba sólo íconos.
 */
import { describe, it, expect } from 'vitest'
import { exigirPrecacheCompleto, faltantesEnPrecache } from './swPrecache'

const EMITIDOS = ['index.html', 'version.json', 'assets/index-a1.js', 'assets/index-b2.css', 'assets/VistaPedidos-c3.js', 'assets/archivo-d4.woff2']
const COMPLETO = ['index.html', 'favicon.ico', 'assets/index-a1.js', 'assets/index-b2.css', 'assets/VistaPedidos-c3.js']
/** Lo que traía `https://…/sw.js` el 22/12/2026. */
const EL_PUBLICADO = [
  'apple-touch-icon.png', 'favicon.ico', 'maskable-icon-512x512.png', 'pwa-192x192.png', 'pwa-512x512.png',
  'pwa-64x64.png', 'shortcut-clientes.png', 'shortcut-pedido.png', 'manifest.webmanifest',
]

describe('el precache tiene la app entera', () => {
  it('acepta el que tiene el index.html y todo el JS y el CSS del build', () => {
    expect(() => exigirPrecacheCompleto(COMPLETO, EMITIDOS)).not.toThrow()
  })

  it('corta el build con el que se publicó en diciembre: sólo íconos', () => {
    expect(() => exigirPrecacheCompleto(EL_PUBLICADO, EMITIDOS)).toThrow(/no abriría sin señal.*4 archivo\(s\).*index\.html/)
  })

  it('corta también si falta una sola pantalla', () => {
    const sinPedidos = COMPLETO.filter(a => !a.includes('VistaPedidos'))
    expect(faltantesEnPrecache(sinPedidos, EMITIDOS)).toEqual(['assets/VistaPedidos-c3.js'])
    expect(() => exigirPrecacheCompleto(sinPedidos, EMITIDOS)).toThrow('assets/VistaPedidos-c3.js')
  })

  it('no pide lo que la app no necesita para abrir (version.json, fuentes)', () => {
    expect(faltantesEnPrecache(COMPLETO, EMITIDOS)).toEqual([])
  })

  it('sin la lista de lo emitido falla: no da por bueno lo que no pudo comparar', () => {
    expect(() => exigirPrecacheCompleto(COMPLETO, [])).toThrow(/Precache sin controlar/)
  })
})
