/**
 * 16-3: `appearance: none` (index.css) les saca a los desplegables la flecha del navegador. La pone
 * la hoja global para todos los de una línea; ningún componente dibuja otra encima.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const css = fs.readFileSync(path.join(SRC, 'index.css'), 'utf-8').replace(/\/\*[\s\S]*?\*\//g, '')

const SELECTOR = 'select:not([multiple]):not([size])'

/** El cuerpo de la regla cuyos selectores son exactamente estos (con o sin `.dark`). */
function regla(prefijo: '' | '.dark '): string {
  const esperados = [`${prefijo}${SELECTOR}`, `${prefijo}select:not([multiple])[size="1"]`]
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectores = m[1].split(',').map(s => s.trim())
    if (esperados.every(s => selectores.includes(s))) return m[2]
  }
  throw new Error(`No hay regla para ${esperados.join(', ')}`)
}

const trazo = (cuerpo: string) => /stroke='%23([0-9a-fA-F]{6})'/.exec(cuerpo)?.[1]

function archivos(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return e.name === '__tests__' ? [] : archivos(p)
    return /\.(tsx|jsx)$/.test(e.name) && !/\.test\./.test(e.name) ? [p] : []
  })
}

describe('la flecha de los desplegables', () => {
  it('va como fondo, a la derecha, sin repetirse y con lugar para que el texto no la pise', () => {
    const cuerpo = regla('')
    expect(cuerpo).toMatch(/background-image:\s*url\("data:image\/svg\+xml/)
    expect(cuerpo).toMatch(/background-repeat:\s*no-repeat/)
    expect(cuerpo).toMatch(/background-position:\s*right [\d.]+rem center/)
    const [, derecha] = /background-position:\s*right ([\d.]+)rem/.exec(cuerpo)!
    const [, ancho] = /background-size:\s*([\d.]+)rem/.exec(cuerpo)!
    const [, lugar] = /padding-right:\s*([\d.]+)rem/.exec(cuerpo)!
    expect(Number(lugar)).toBeGreaterThanOrEqual(Number(derecha) + Number(ancho) + 0.25)
    // El `padding-left` queda del componente: hay selects con ícono a la izquierda.
    expect(cuerpo).not.toMatch(/padding(-left)?:/)
  })

  it('en oscuro cambia el color del trazo', () => {
    expect(trazo(regla('.dark '))).toBeDefined()
    expect(trazo(regla('.dark '))).not.toBe(trazo(regla('')))
  })

  it('ningún componente dibuja su propia flecha al lado de un <select>', () => {
    const conDosFlechas = archivos(SRC).filter(p =>
      /(<\/select>|<select\b[^<]*\/>)\s*(\{\/\*[\s\S]*?\*\/\}\s*)?<ChevronDown\b/.test(fs.readFileSync(p, 'utf-8')),
    )
    expect(conDosFlechas.map(p => path.relative(SRC, p).replace(/\\/g, '/'))).toEqual([])
  })
})
