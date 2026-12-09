import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * `optimizar-ruta` no le manda al cliente el mensaje crudo de una excepción (#1695).
 *
 * Los `catch` de la función atrapan lo que tiran las APIs de Google (`data.error.message`) y el
 * token de la cuenta de servicio (`OAuth token error: …`). Devolver `err.message` en el JSON lo
 * mostraba en la pantalla del chofer; el detalle va sólo al log (`console.error`), y la respuesta
 * lleva un texto fijo, como el 500 de `envolverConCors`. El front muestra `mensaje || error`, así
 * que sin `mensaje` muestra el `error` fijo.
 */
const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../supabase/functions/optimizar-ruta')

describe('optimizar-ruta: sin mensajes crudos de una excepción en la respuesta', () => {
  const archivos = fs.readdirSync(DIR).filter((f) => f.endsWith('.ts'))

  it('encuentra los archivos de la función', () => {
    expect(archivos).toContain('index.ts')
  })

  for (const archivo of archivos) {
    it(`${archivo}: ninguna respuesta lleva err.message`, () => {
      const src = fs.readFileSync(path.join(DIR, archivo), 'utf8')
      // Cada respuesta JSON armada en el código (jsonResponse({...}) o new Response(JSON.stringify({...}))).
      const respuestas = [...src.matchAll(/(jsonResponse|JSON\.stringify)\(\s*\{[\s\S]*?\}\s*[,)]/g)].map((m) => m[0])
      const crudas = respuestas.filter((r) => /\b(err|e|error)\s*(as\s+Error\s*\)?\s*)?\??\.message\b/.test(r))
      expect(crudas).toEqual([])
    })
  }
})
