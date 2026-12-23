/**
 * Qué archivos de test repite el pre-commit cuando la primera corrida falla
 * (`scripts/tests-con-repeticion.mjs`). Puro, para poder probarlo.
 *
 * El informe lo escribe `reporterArchivos.mjs`:
 *   { motivo, archivos: [ruta], estados: { ruta: 'passed'|'failed'|… }, erroresSueltos: [{ archivo, mensaje }] }
 * `archivos` son todos los que la corrida TENÍA que correr. Un archivo cuyo proceso no llegó a
 * arrancar está ahí y no tiene estado: se repite igual que uno en rojo. Mirar sólo los fallados lo
 * daría por bueno sin haberlo corrido.
 */

/** Con más que esto en rojo no es la carga de la máquina: es el cambio. */
export const MAX_ARCHIVOS_A_REPETIR = 40

const TERMINO_BIEN = new Set(['passed', 'skipped'])
const TERMINO = new Set(['passed', 'skipped', 'failed'])

/** Los que la corrida tenía que correr y no terminaron bien (en rojo, a medias o sin arrancar). */
export function sinTerminarBien(informe) {
  return informe.archivos.filter((a) => !TERMINO_BIEN.has(informe.estados[a]))
}

/** `{ repetir, freno }`: con `freno` (el motivo) el commit se corta sin repetir nada. */
export function queRepetir(informe, maximo = MAX_ARCHIVOS_A_REPETIR) {
  if (!informe) return { repetir: [], freno: 'la corrida se cortó antes de dejar su informe' }
  if (informe.motivo === 'interrupted') return { repetir: [], freno: 'la corrida se interrumpió' }

  const repetir = new Set(sinTerminarBien(informe))
  let procesosCaidos = 0
  for (const e of informe.erroresSueltos) {
    // Un error fuera de un test (una promesa sin catch) deja sus tests en verde: se repite su archivo.
    if (e.archivo) repetir.add(e.archivo)
    else if (e.mensaje.startsWith('[vitest-pool')) procesosCaidos++
    else return { repetir: [], freno: `hubo un error que no es de ningún archivo de test: ${e.mensaje}` }
  }
  // Un proceso que no arranca o se cae a mitad deja su archivo sin terminar, y ése ya se repite. Si hay más
  // caídas que archivos así, uno se cayó DESPUÉS de pasar sus tests, y el error no dice cuál.
  if (procesosCaidos > informe.archivos.filter((a) => !TERMINO.has(informe.estados[a])).length) {
    return { repetir: [], freno: 'se cayó el proceso de un archivo que ya había pasado y no se sabe cuál' }
  }
  if (repetir.size === 0) return { repetir: [], freno: 'la corrida falló sin ningún archivo en rojo' }
  if (repetir.size > maximo) {
    return { repetir: [], freno: `son ${repetir.size} archivos en rojo: con más de ${maximo} no se repite` }
  }
  return { repetir: [...repetir], freno: null }
}

/** Los que la repetición no dejó en verde. Vacío = el commit puede seguir. */
export function sinResolver(repetidos, informe) {
  if (!informe) return repetidos
  const enRojo = repetidos.filter((a) => !TERMINO_BIEN.has(informe.estados[a]))
  if (enRojo.length > 0) return enRojo
  return informe.motivo === 'passed' && informe.erroresSueltos.length === 0 ? [] : repetidos
}
