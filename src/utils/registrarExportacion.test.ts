import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect, vi, beforeEach } from 'vitest'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const rpc = vi.hoisted(() => vi.fn())
const captureException = vi.hoisted(() => vi.fn())

vi.mock('../lib/supabase', () => ({ supabase: { rpc } }))
vi.mock('../lib/sentry', () => ({ captureException }))

import {
  RECURSO_EXPORTACION,
  TOPE_IDS,
  filasParaAuditoria,
  filtrosParaAuditoria,
  idsParaAuditoria,
  registrarExportacion,
} from './registrarExportacion'

beforeEach(() => {
  rpc.mockReset()
  captureException.mockReset()
})

describe('registrarExportacion (#1802)', () => {
  it('llama a registrar_exportacion con el recurso, los filtros con el formato y las filas', async () => {
    rpc.mockResolvedValue({ data: 'uuid', error: null })
    await registrarExportacion({
      recurso: 'reporte.ventas_clientes',
      formato: 'xlsx',
      filas: 42,
      filtros: { desde: '2026-12-01', hasta: '2026-12-17', cliente: undefined },
    })
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(rpc).toHaveBeenCalledWith('registrar_exportacion', {
      p_recurso: 'reporte.ventas_clientes',
      p_filtros: { desde: '2026-12-01', hasta: '2026-12-17', archivo: 'xlsx' },
      p_filas: 42,
    })
    expect(captureException).not.toHaveBeenCalled()
  })

  it('si la RPC devuelve un error, no se rechaza: lo manda a Sentry', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'function does not exist', code: '42883' } })
    await expect(registrarExportacion({ recurso: 'pedidos.hoja_ruta', formato: 'pdf', filas: 3 })).resolves.toBeUndefined()
    expect(captureException).toHaveBeenCalledTimes(1)
    const [error, contexto] = captureException.mock.calls[0]
    expect((error as Error).message).toContain('function does not exist')
    expect((error as { code?: string }).code).toBe('42883')
    expect(contexto).toEqual({ tags: { area: 'exportacion', recurso: 'pedidos.hoja_ruta' } })
  })

  it('si la llamada tira (sin red), no se rechaza: lo manda a Sentry', async () => {
    rpc.mockRejectedValue(new TypeError('Failed to fetch'))
    await expect(registrarExportacion({ recurso: 'backup.json', formato: 'json', filas: 10 })).resolves.toBeUndefined()
    expect(captureException).toHaveBeenCalledWith(expect.any(TypeError), { tags: { area: 'exportacion', recurso: 'backup.json' } })
  })

  it('un recurso con una forma que el server rechazaría no se manda: va a Sentry', async () => {
    await registrarExportacion({ recurso: 'Reporte Ventas', formato: 'xlsx', filas: 1 })
    expect(rpc).not.toHaveBeenCalled()
    expect(captureException).toHaveBeenCalledTimes(1)
  })

  it('quien exporta no la espera: el archivo sale aunque la RPC no conteste nunca', async () => {
    rpc.mockReturnValue(new Promise(() => {}))
    const exportar = vi.fn()
    void registrarExportacion({ recurso: 'reporte.mermas', formato: 'xlsx', filas: 1 })
    exportar()
    expect(exportar).toHaveBeenCalled()
  })
})

describe('filtrosParaAuditoria', () => {
  it('pasa las fechas a texto, saca lo indefinido y suma el formato del archivo', () => {
    const f = filtrosParaAuditoria({ desde: new Date('2026-12-01T03:00:00Z'), zona: undefined, ids: [1, 2] }, 'pdf')
    expect(f).toEqual({ desde: '2026-12-01T03:00:00.000Z', ids: [1, 2], archivo: 'pdf' })
  })

  it('sin filtros, sólo el formato', () => {
    expect(filtrosParaAuditoria(undefined, 'json')).toEqual({ archivo: 'json' })
  })

  it('unos filtros que pasan el tope quedan marcados como truncados (el server rechaza más de 4 KB)', () => {
    expect(filtrosParaAuditoria({ texto: 'a'.repeat(5000) }, 'xlsx')).toEqual({ archivo: 'xlsx', filtros_truncados: true })
  })

  it('unos filtros que no se pueden pasar a JSON no rompen nada', () => {
    const circular: Record<string, unknown> = {}
    circular.yo = circular
    expect(filtrosParaAuditoria(circular, 'xlsx')).toEqual({ filtros_ilegibles: true, archivo: 'xlsx' })
  })
})

describe('filasParaAuditoria e idsParaAuditoria', () => {
  it('las filas son un integer no negativo', () => {
    expect(filasParaAuditoria(12.7)).toBe(12)
    expect(filasParaAuditoria(-3)).toBe(0)
    expect(filasParaAuditoria(Number.NaN)).toBe(0)
    expect(filasParaAuditoria(1e12)).toBe(2_147_483_647)
  })

  it('anota hasta TOPE_IDS ids y cuántos eran', () => {
    const ids = Array.from({ length: 250 }, (_, i) => i + 1)
    const r = idsParaAuditoria(ids)
    expect(r.ids).toHaveLength(TOPE_IDS)
    expect(r.cantidad).toBe(250)
  })
})

describe('RECURSO_EXPORTACION', () => {
  it('es la misma forma que valida registrar_exportacion en el server', () => {
    expect(RECURSO_EXPORTACION.test('reporte.ventas_clientes')).toBe(true)
    expect(RECURSO_EXPORTACION.test('pedidos.hoja_ruta-y-manifiesto')).toBe(true)
    expect(RECURSO_EXPORTACION.test('Reporte')).toBe(false)
    expect(RECURSO_EXPORTACION.test('.oculto')).toBe(false)
    expect(RECURSO_EXPORTACION.test('a'.repeat(81))).toBe(false)
  })

  it('la regex es la de la migración (si cambia una, cambia la otra)', () => {
    const dir = path.join(__dirname, '..', '..', 'migrations')
    const migracion = fs.readdirSync(dir)
      .filter(f => f.endsWith('.sql'))
      .map(f => fs.readFileSync(path.join(dir, f), 'utf8'))
      .find(sql => sql.includes('CREATE FUNCTION public.registrar_exportacion('))
    expect(migracion, 'la migración que crea registrar_exportacion').toBeDefined()
    expect(migracion).toContain(`v_recurso !~ '${RECURSO_EXPORTACION.source}'`)
  })
})
