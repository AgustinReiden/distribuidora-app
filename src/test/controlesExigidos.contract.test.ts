/**
 * «Gates y ensayos de SQL» y «Deno» son controles exigidos en `main`: tienen que correr en todos los
 * PR, terminar enseguida si no hay nada que mirar y no contar nunca un salto por error como verde.
 * GitHub cuenta un job salteado (por su `if` o su `needs`) como aprobado, y uno filtrado por carpetas
 * ni aparece y traba el PR. Los pasos «Resultado» se corren acá de verdad, con bash.
 */
import { test, vi } from 'vitest'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
// Sin las GIT_* del pre-commit: con ellas, el `git init` de estos repos de juguete reinicializa el de verdad
// (le puso `core.bare = true` a la configuración que comparten todas las copias).
const ENTORNO = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')))
const BASH = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash'

// Cada caso lanza varios procesos (git y bash).
vi.setConfig({ testTimeout: 60_000 })

const yml = readFileSync(join(RAIZ, '.github/workflows/sql-local.yml'), 'utf8').replace(/\r/g, '')
const enPR = yml.slice(yml.indexOf('\non:'), yml.indexOf('\npermissions:')).split('\n  push:')[0]
test('Q1 · corre en todos los PR, no sólo en los que tocan SQL', () => {
  assert.match(enPR, /pull_request:/)
  assert.ok(!/paths/.test(enPR), 'el PR sigue filtrado por carpetas: sin SQL el control no aparece y traba el PR')
})
test('Q2 · el trabajo no se saltea entero: GitHub cuenta un trabajo salteado como aprobado', () => {
  const cabeza = yml.slice(yml.indexOf('\n  sql-local:'), yml.indexOf('\n    steps:'))
  assert.match(cabeza, /name: Gates y ensayos de SQL/)
  assert.ok(!/\n {4}(if|needs):/.test(cabeza))
  assert.match(yml, /toca-sql\.sh/)
})
// Contrato: bash scripts/ci/toca-sql.sh <base> <cabeza> escribe sql=true o sql=false, y sale con error si no puede comparar.
function repo(cambios: (d: string) => void) {
  const d = mkdtempSync(join(tmpdir(), 'tocasql-'))
  const g = (...a: string[]) => { const r = spawnSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x.invalid', '-c', 'core.autocrlf=false', '-c', 'core.hooksPath=/dev/null', ...a], { cwd: d, encoding: 'utf8', env: ENTORNO }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim() }
  g('init', '-q')
  for (const f of ['src/a.ts', 'migrations/001_x.sql', 'scripts/x.mjs']) { mkdirSync(join(d, f, '..'), { recursive: true }); writeFileSync(join(d, f), 'uno') }
  g('add', '.'); g('commit', '-qm', 'base'); const base = g('rev-parse', 'HEAD')
  cambios(d); g('add', '-A'); g('commit', '-qm', 'pr', '--allow-empty')
  return { d, base, cabeza: g('rev-parse', 'HEAD') }
}
const toca = (d: string, ...a: string[]) => { const r = spawnSync(BASH, [join(RAIZ, 'scripts/ci/toca-sql.sh').replace(/\\/g, '/'), ...a], { cwd: d, encoding: 'utf8', env: { ...ENTORNO, GITHUB_OUTPUT: '' } }); return { codigo: r.status, sql: r.stdout.match(/^sql=(.*)$/m)?.[1] } }
const CASOS: [string, (d: string) => void, string][] = [
  ['Q3 · un PR sólo de pantalla: no hay SQL', d => writeFileSync(join(d, 'src/a.ts'), 'dos'), 'false'],
  ['Q4 · una migración nueva: sí', d => writeFileSync(join(d, 'migrations/NNN_y.sql'), 'dos'), 'true'],
  ['Q5 · borrar una migración: sí', d => rmSync(join(d, 'migrations/001_x.sql')), 'true'],
  ['Q6 · mover un script afuera de su carpeta: sí', d => { rmSync(join(d, 'scripts/x.mjs')); writeFileSync(join(d, 'src/x.mjs'), 'uno') }, 'true'],
  ['Q7b · cambiar sólo una tabla espejo, que leen los gates: sí', d => { mkdirSync(join(d, 'src/utils'), { recursive: true }); writeFileSync(join(d, 'src/utils/x.espejo.json'), '{}') }, 'true'],
  ['Q7 · tocar el propio control: sí', d => { mkdirSync(join(d, '.github/workflows'), { recursive: true }); writeFileSync(join(d, '.github/workflows/sql-local.yml'), 'x') }, 'true'],
]
for (const [nombre, cambio, espera] of CASOS) test(nombre, () => {
  const { d, base, cabeza } = repo(cambio)
  try { assert.deepEqual(toca(d, base, cabeza), { codigo: 0, sql: espera }) } finally { rmSync(d, { recursive: true, force: true }) }
})
test('Q8 · si no puede comparar, corta en rojo y no dice que no hay SQL', () => {
  assert.ok(existsSync(join(RAIZ, 'scripts/ci/toca-sql.sh')), 'no existe scripts/ci/toca-sql.sh')
  const { d, cabeza } = repo(() => {})
  try { for (const a of [['0'.repeat(40), cabeza], ['', cabeza], []]) { const r = toca(d, ...a); assert.notEqual(r.codigo, 0); assert.equal(r.sql, undefined) } } finally { rmSync(d, { recursive: true, force: true }) }
})
// Contrato: el último paso, «Resultado», corre siempre y recibe por env TOCA, MIGRACIONES, GATES, MUERDEN y ENSAYOS.
test('Q9 · verde sólo si no había SQL, o si corrió todo y pasó', () => {
  const paso = yml.split(/\n {6}- name: /).find(p => p.startsWith('Resultado\n'))
  assert.ok(paso, 'no hay un paso final «Resultado»')
  assert.match(paso, /if: always\(\)/)
  const script = paso.slice(paso.indexOf('run: |') + 6).split('\n').map(l => l.replace(/^ {10}/, '')).join('\n')
  const da = (...v: string[]) => spawnSync(BASH, ['-e', '-c', script], { env: { ...ENTORNO, ...Object.fromEntries(['TOCA', 'MIGRACIONES', 'GATES', 'MUERDEN', 'ENSAYOS'].map((k, i) => [k, v[i]])) } }).status === 0
  const ok = 'success', no = 'skipped', mal = 'failure'
  assert.equal(da('false', no, no, no, no), true)
  assert.equal(da('true', ok, ok, ok, ok), true)
  for (const v of [['', no, no, no, no], ['true', no, no, no, no], ['true', ok, mal, ok, ok], ['true', ok, ok, mal, ok], ['true', ok, ok, ok, mal], ['true', ok, ok, ok, no], ['nada', ok, ok, ok, ok]]) assert.equal(da(...v), false, v.join())
})
test('Q10 · (cuidar) sin la foto del esquema, o con una de más de 48 horas, sigue en rojo', () => {
  assert.match(yml, /172800/); assert.match(yml, /::error::No hay foto del esquema/)
})
// Contrato: el trabajo «Deno» corre siempre y su primer paso, «Resultado de la detección», recibe por env DETECCION (needs.deno-changes.result) y CAMBIOS (su salida).
test('Q11 · el control «Deno» queda en rojo si no se pudo saber qué cambió', () => {
  const ci = readFileSync(join(RAIZ, '.github/workflows/ci.yml'), 'utf8').replace(/\r\n/g, '\n')
  const deno = ci.split(/\n(?= {2}[\w-]+:\n)/).find(t => t.startsWith('  deno:\n'))
  assert.ok(deno, 'no está el trabajo deno')
  assert.match(deno, /\n {4}if: .*(always\(\)|!cancelled\(\))/, 'si falla la detección, el trabajo se saltea y cuenta como aprobado')
  const paso = deno.split(/\n {6}- name: /).find(p => p.startsWith('Resultado de la detección\n'))
  assert.ok(paso, 'no hay un paso «Resultado de la detección»')
  const script = paso.slice(paso.indexOf('run: |') + 6).split('\n').map(l => l.replace(/^ {10}/, '')).join('\n')
  const da = (DETECCION: string, CAMBIOS: string) => spawnSync(BASH, ['-e', '-c', script], { env: { ...ENTORNO, DETECCION, CAMBIOS } }).status === 0
  assert.equal(da('success', 'true'), true); assert.equal(da('success', 'false'), true)
  for (const v of [['failure', ''], ['cancelled', ''], ['skipped', ''], ['success', '']] as [string, string][]) assert.equal(da(...v), false, v.join())
})
