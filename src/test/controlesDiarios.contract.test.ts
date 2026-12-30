/**
 * Lo que corre GitHub todos los días (cierre de recorridos y tamaño de la base) y lo que se publica
 * (robots.txt y la versión). Los scripts corren de verdad, contra un servidor de juguete en esta máquina.
 */
import { test, vi } from 'vitest'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

// Cada caso lanza uno o más procesos de node.
vi.setConfig({ testTimeout: 60_000 })

async function correrScript(script: string, respuestas: Record<string, [number, unknown]>) {
  const llamadas: string[] = []
  const s = createServer((req, res) => {
    const f = (req.url ?? '').split('/rpc/')[1]?.split('?')[0] ?? ''
    llamadas.push(f)
    const [estado, cuerpo] = respuestas[f] ?? [404, { message: 'no existe ' + f }]
    res.writeHead(estado, { 'content-type': 'application/json' }).end(JSON.stringify(cuerpo))
  })
  await new Promise<void>(r => s.listen(0, '127.0.0.1', r))
  const p = spawn(process.execPath, [join(RAIZ, script)], { env: { ...process.env, SUPABASE_URL: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, SUPABASE_SERVICE_ROLE_KEY: 'prueba' } })
  let salida = ''
  p.stdout.on('data', d => { salida += d }); p.stderr.on('data', d => { salida += d })
  const codigo = await new Promise(r => p.on('close', r))
  s.close(); s.closeAllConnections()
  return { codigo, salida, llamadas }
}

// ---- el control diario de recorridos
const cierre = (n: number): [number, unknown] => [200, [{ cerrados: 2, con_pendientes: n }]]
test('G1 · una ruta abierta ya no deja en rojo el control de recorridos: avisa la app, y él queda de respaldo', async () => {
  const r = await correrScript('scripts/cerrar-recorridos.mjs', { cerrar_recorridos_vencidos: cierre(1), avisar_rutas_abiertas: [200, 1], revisar_telefonos_callados: [200, 0] })
  assert.deepEqual([r.codigo, r.llamadas], [0, ['cerrar_recorridos_vencidos', 'avisar_rutas_abiertas', 'revisar_telefonos_callados']])
})
test('G2 · si el aviso no se pudo mandar, queda en rojo', async () => {
  const r = await correrScript('scripts/cerrar-recorridos.mjs', { cerrar_recorridos_vencidos: cierre(0), avisar_rutas_abiertas: [500, {}], revisar_telefonos_callados: [200, 0] })
  assert.equal(r.codigo, 2)
})
test('G4 · si no se pudieron revisar los teléfonos callados, queda en rojo', async () => {
  const r = await correrScript('scripts/cerrar-recorridos.mjs', { cerrar_recorridos_vencidos: cierre(0), avisar_rutas_abiertas: [200, 0], revisar_telefonos_callados: [500, {}] })
  assert.equal(r.codigo, 2)
})
test('G5 · que falle uno no deja a los otros sin correr', async () => {
  const r = await correrScript('scripts/cerrar-recorridos.mjs', { cerrar_recorridos_vencidos: [500, {}], avisar_rutas_abiertas: [500, {}], revisar_telefonos_callados: [200, 1] })
  assert.deepEqual([r.codigo, r.llamadas], [2, ['cerrar_recorridos_vencidos', 'avisar_rutas_abiertas', 'revisar_telefonos_callados']])
})
test('G3 · (cuidar) si el cierre no pudo correr, queda en rojo', async () => {
  const r = await correrScript('scripts/cerrar-recorridos.mjs', { cerrar_recorridos_vencidos: [500, {}] })
  assert.equal(r.codigo, 2)
})

// ---- el tamaño de la base (contrato: RPC tamano_de_la_base() → bytes; 70 MB apartados para la otra base)
const T = 'scripts/check-tamano-base.mjs'
test('M1 · con 329 MB está bien y dice cuánto hay', async () => {
  const r = await correrScript(T, { tamano_de_la_base: [200, 329_000_000] })
  assert.equal(r.codigo, 0); assert.match(r.salida, /329 MB.*70 MB.*399 MB de 500 MB/s)
})
test('M2 · con 330 MB (400 sumando la otra base) queda en rojo, con el motivo', async () => {
  const r = await correrScript(T, { tamano_de_la_base: [200, 330_000_000] })
  assert.equal(r.codigo, 1)
  assert.match(r.salida, /::error.*La base ocupa 330 MB y para la otra del mismo plan se cuentan 70 MB: 400 MB de 500 MB\. Al pasar los 500, Supabase puede cortar el servicio\./s)
})
test('M3 · si no se pudo medir queda en rojo, no en verde', async () => {
  for (const mala of [[500, {}], [200, null], [200, 'x'], [200, 0]] as [number, unknown][]) {
    const r = await correrScript(T, { tamano_de_la_base: mala })
    assert.equal(r.codigo, 2, JSON.stringify(mala))
  }
})
test('M4 · el control diario lo corre aunque otro haya fallado', () => {
  const y = readFileSync(join(RAIZ, '.github/workflows/integridad.yml'), 'utf8').replace(/\r/g, '')
  assert.match(y, /if: always\(\)[^\n]*\n(?:(?!\n\s*- name)[\s\S])*check-tamano-base\.mjs/)
})

// ---- buscadores y versión
test('S1 · robots.txt existe de verdad y les dice a los buscadores que no entren', () => {
  const f = join(RAIZ, 'public/robots.txt')
  assert.ok(existsSync(f), 'no existe public/robots.txt')
  assert.equal(readFileSync(f, 'utf8').replace(/\r/g, '').trim(), 'User-agent: *\nDisallow: /')
})
test('S2 · la versión sale del commit que publica Coolify (SOURCE_COMMIT)', () => {
  const env: Record<string, string | undefined> = { ...process.env, SOURCE_COMMIT: 'abcdef0123456789abcdef0123456789abcdef01' }
  for (const k of ['VITE_BUILD_ID', 'GITHUB_SHA', 'VERCEL_GIT_COMMIT_SHA', 'CF_PAGES_COMMIT_SHA']) delete env[k]
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import { loadConfigFromFile } from 'vite'
    const c = await loadConfigFromFile({ command: 'build', mode: 'production' }, 'vite.config.js'); console.log('ID=' + c.config.define.__APP_BUILD_ID__)`], { cwd: RAIZ, env, encoding: 'utf8' })
  assert.match(r.stdout, /ID="abcdef012345"/, r.stdout + r.stderr.slice(-600))
})
test('S3 · si Coolify no da el commit, la versión no queda fija: cada publicación tiene la suya', () => {
  const env: Record<string, string | undefined> = { ...process.env, SOURCE_COMMIT: 'unknown' }
  for (const k of ['VITE_BUILD_ID', 'GITHUB_SHA', 'VERCEL_GIT_COMMIT_SHA', 'CF_PAGES_COMMIT_SHA']) delete env[k]
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import { loadConfigFromFile } from 'vite'
    const c = await loadConfigFromFile({ command: 'build', mode: 'production' }, 'vite.config.js'); console.log('ID=' + c.config.define.__APP_BUILD_ID__)`], { cwd: RAIZ, env, encoding: 'utf8' })
  assert.match(r.stdout, /ID="[0-9a-z]+"/, r.stdout + r.stderr.slice(-600))
  assert.doesNotMatch(r.stdout, /unknown/)
})
