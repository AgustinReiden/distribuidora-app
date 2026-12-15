import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * Contrato de la estética que vino de cash-flow-app (dic-2026): una tarjeta, un
 * aviso o un panel no marcan su estado con una FRANJA de color a la izquierda, y
 * nada se pinta con un degradado de decoración. El estado lo dicen el punto de
 * 6 px, la cifra en su tono y la palabra (badge, «Al día»).
 *
 * Permitido: la línea fina y NEUTRA (gray/stone) que agrupa o separa, como el
 * grupo de renglones de la revisión de una compra.
 *
 * Las excepciones van con su motivo y la lista sólo se achica.
 */
const EXCEPCIONES: Record<string, string> = {
  // Marca de 2 px del renglón con salvedad DENTRO de la lista de ítems de un
  // pedido: se lee al recorrer los renglones de un vistazo, como en una planilla.
  'src/components/pedidos/PedidoCard.tsx': 'renglón con salvedad en la lista de ítems',
}

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const COMPONENTES = join(RAIZ, 'src', 'components')

// Fuera del contrato: los tests y la librería de vidrio, que es código de
// terceros (cash-flow-app, MIT) y se copia tal cual.
const CARPETAS_FUERA = new Set(['__tests__', 'liquid-glass'])

function archivos(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const ruta = join(dir, e.name)
    if (e.isDirectory()) return CARPETAS_FUERA.has(e.name) ? [] : archivos(ruta)
    return /\.(tsx|ts)$/.test(e.name) && !/\.test\./.test(e.name) ? [ruta] : []
  })
}

const NEUTRO = /^(gray|stone|transparent)/
/** Franja gruesa: cualquier `border-l-4`, `border-l-8` o `border-l-[Npx]`. */
const FRANJA_GRUESA = /\bborder-l-(?:4|8|\[\d+px\])(?![\w-])/
/** Franja fina de color: `border-l-2` junto a un color de borde que no es neutro. */
const COLOR_BORDE = /\bborder(?:-l)?-([a-z]+)-\d{2,3}\b/g

function violaciones(texto: string): string[] {
  const encontradas: string[] = []
  texto.split('\n').forEach((linea, i) => {
    if (FRANJA_GRUESA.test(linea)) encontradas.push(`${i + 1}: franja: ${linea.trim()}`)
    if (/\bborder-l-2\b/.test(linea)) {
      const colores = [...linea.matchAll(COLOR_BORDE)].map((m) => m[1])
      if (colores.some((c) => !NEUTRO.test(c))) encontradas.push(`${i + 1}: franja de color: ${linea.trim()}`)
    }
    if (/\bbg-gradient-to-/.test(linea)) encontradas.push(`${i + 1}: degradado: ${linea.trim()}`)
  })
  return encontradas
}

describe('estética: sin franjas laterales ni degradados', () => {
  const todos = archivos(COMPONENTES).map((ruta) => relative(RAIZ, ruta).replace(/\\/g, '/'))

  it('ningún componente marca un estado con una franja lateral ni usa un degradado', () => {
    const malos = todos
      .filter((ruta) => !(ruta in EXCEPCIONES))
      .flatMap((ruta) => violaciones(readFileSync(join(RAIZ, ruta), 'utf8')).map((v) => `${ruta}:${v}`))
    expect(malos).toEqual([])
  })

  it('cada excepción sigue haciendo falta (la lista sólo se achica)', () => {
    for (const ruta of Object.keys(EXCEPCIONES)) {
      expect(violaciones(readFileSync(join(RAIZ, ruta), 'utf8')), ruta).not.toEqual([])
    }
  })

  it('el detector muerde', () => {
    expect(violaciones("'border-l-4 border-l-amber-500'")).toHaveLength(1)
    expect(violaciones("'border-l-2 border-l-blue-400'")).toHaveLength(1)
    expect(violaciones("'bg-gradient-to-r from-blue-500'")).toHaveLength(1)
    expect(violaciones("'border-l-2 border-l-stone-300'")).toEqual([])
  })
})
