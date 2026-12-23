/**
 * Corre vitest y, si falla, repite UNA vez solos los archivos que no terminaron bien, de a dos.
 * Si en la repetición pasan todos, sigue; si uno vuelve a fallar, corta con error.
 *
 *   node scripts/tests-con-repeticion.mjs related --run <archivos…>
 *
 * Lo usa el pre-commit (`tests-del-commit.sh`), decisión del dueño del 23/12/2026: con otras
 * corridas en la misma máquina, en cada commit se caía por tiempo un archivo distinto, o Windows
 * no llegaba a arrancar su proceso, y había que empezar de cero. Lo que se pierde: un test que
 * falla de a ratos por un error real puede pasar en la repetición. Por eso cada repetición queda
 * anotada en `<carpeta común de git>/tests-repetidos.log`, y el CI no repite: corre la suite entera.
 */
import { spawnSync, execFileSync } from 'node:child_process'
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { queRepetir, sinResolver, sinTerminarBien } from './lib/repetirTests.mjs'

const AQUI = path.dirname(fileURLToPath(import.meta.url))
const RAIZ = path.resolve(AQUI, '..')
const VITEST = path.join(RAIZ, 'node_modules', 'vitest', 'vitest.mjs')
const REPORTER = path.join(AQUI, 'lib', 'reporterArchivos.mjs')
const carpeta = mkdtempSync(path.join(tmpdir(), 'tests-commit-'))

function correr(args, nombre, env = {}) {
  const informe = path.join(carpeta, `${nombre}.json`)
  const r = spawnSync(process.execPath, [VITEST, ...args, '--reporter=default', `--reporter=${REPORTER}`], {
    cwd: RAIZ, stdio: 'inherit', env: { ...process.env, ...env, INFORME_TESTS: informe },
  })
  let leido = null
  try { leido = JSON.parse(readFileSync(informe, 'utf8')) } catch { /* se cortó antes de escribirlo */ }
  return { codigo: r.status ?? 1, informe: leido }
}

const corto = (archivo) => path.relative(RAIZ, archivo).replaceAll('\\', '/')
const lista = (archivos) => archivos.map((a) => `  - ${corto(a)}`).join('\n')

function anotar(archivos, resultado) {
  try {
    const git = (...a) => execFileSync('git', a, { cwd: RAIZ, encoding: 'utf8' }).trim()
    const comun = path.resolve(RAIZ, git('rev-parse', '--git-common-dir'))
    const rama = git('rev-parse', '--abbrev-ref', 'HEAD')
    appendFileSync(path.join(comun, 'tests-repetidos.log'),
      archivos.map((a) => `${new Date().toISOString()}\t${rama}\t${resultado}\t${corto(a)}\n`).join(''))
  } catch { /* el registro es para mirar después: si no se puede escribir, no cambia el resultado */ }
}

function principal() {
  const primera = correr(process.argv.slice(2), 'primera')
  if (primera.codigo === 0) return 0

  const { repetir, freno } = queRepetir(primera.informe)
  if (freno) {
    console.error(`\nTests del commit: no se repite nada, ${freno}.`)
    return 1
  }

  console.log(`\nTests del commit: ${repetir.length} archivo(s) no terminaron bien. Se repiten solos, una vez:\n${lista(repetir)}\n`)
  // Por la variable y no por `--maxWorkers`: si está puesta, vitest le hace caso a ella.
  const segunda = correr(['run', ...repetir.map(corto)], 'segunda', { VITEST_MAX_WORKERS: '2' })
  const quedan = sinResolver(repetir, segunda.informe)
  if (segunda.codigo === 0 && quedan.length === 0) {
    anotar(repetir, 'paso-al-repetir')
    console.log(`\nTests del commit: pasaron al repetirlos solos (${repetir.length}). El CI los vuelve a correr con la suite entera.`)
    return 0
  }
  // El filtro de vitest es por pedazo de la ruta: `X.test.ts` corre también `X.test.tsx`. Si el que se cayó
  // es ése, se nombra a ése.
  const rojos = segunda.informe ? sinTerminarBien(segunda.informe) : quedan
  if (rojos.length > 0) {
    anotar(rojos, 'fallo-al-repetir')
    console.error(`\nTests del commit: fallaron en la repetición:\n${lista(rojos)}`)
  } else {
    console.error('\nTests del commit: la repetición salió con error sin ningún archivo en rojo (mirá los errores de arriba).')
  }
  return 1
}

let codigo = 1
try { codigo = principal() } finally { rmSync(carpeta, { recursive: true, force: true }) }
process.exit(codigo)
