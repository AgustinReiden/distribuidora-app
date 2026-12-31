/** La hoja del chofer en su teléfono: cuándo se vuelve a pedir y qué se saca de lo guardado. */
import 'fake-indexeddb/auto'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Respuesta = { data: unknown; error: { code: string; message: string } | null }
const servidor = vi.hoisted(() => ({ llamadas: [] as Array<{ fn: string; args: Record<string, unknown> }>, contesta: (_fn: string, _args: Record<string, unknown>): unknown => null }))
vi.mock('../lib/supabase', () => ({
  supabase: {
    rpc: (fn: string, args: Record<string, unknown> = {}) => {
      const b = { setHeader: () => b, abortSignal: () => b, then: (ok: (v: unknown) => unknown, mal: (e: unknown) => unknown) => { servidor.llamadas.push({ fn, args }); return Promise.resolve(servidor.contesta(fn, args)).then(ok, mal) } }
      return b
    },
    auth: { refreshSession: () => Promise.resolve({ data: { session: null }, error: null }) },
  },
  MARCA_DE_BUILD: 'prueba',
}))
const avisos = vi.hoisted(() => ({ warning: vi.fn(), info: vi.fn() }))
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => avisos }))
const { useReparto } = await import('./useReparto')
const { agregar, borrar, cambiar, leerCola } = await import('../lib/colaReparto')

const SIN_RED: Respuesta = { data: null, error: { code: '', message: 'TypeError: Failed to fetch' } }
const parada = (id: number, recorrido = 7) => ({ cliente_nombre: 'Kiosco Rosa', pedido_id: id, recorrido_id: recorrido, orden: 1, estado: 'asignado', estado_entrega: 'pendiente', cobrables: [], visto: { boletas: [], pagos: [] }, detalle: { renglones: [] }, parada_id: null })
let hayRed = true
const pedidas = (): number => servidor.llamadas.filter(l => l.fn === 'mi_reparto').length
const deCorreccion = (clave: string, recorrido: number, envio: { parada_id: number | null }, de?: string) =>
  ({ clave, usuario: 'u1', sucursal: 1, tipo: 'correccion' as const, pedido_id: 1, de, envio: { motivo: 'no_era_esta' as const, nota: null, propuesta: null, ...envio }, parada: parada(1, recorrido) as never })

beforeEach(async () => {
  localStorage.clear()
  hayRed = true
  servidor.llamadas = []
  servidor.contesta = fn => (!hayRed ? SIN_RED : { data: fn === 'mi_reparto' ? { fecha: '2027-01-04', pantalla_nueva: true, margen_redondeo: 70, paradas: [parada(1)] } : { success: true }, error: null })
  await borrar((await leerCola('u1')).map(x => x.id))
})
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('la hoja del chofer', () => {
  it('si se cortó con el teléfono creyendo que hay señal, vuelve a probar enseguida y no a los cinco minutos', async () => {
    const { result } = renderHook(() => useReparto('u1', 1))
    await waitFor(() => { expect(result.current.pantallaNueva).toBe(true) })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    hayRed = false
    await act(async () => { await result.current.pedir() })
    expect(result.current.conSenal).toBe(false)
    hayRed = true
    const antes = pedidas()
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })
    await vi.waitFor(() => { expect(result.current.conSenal).toBe(true) })
    expect(pedidas()).toBeGreaterThan(antes)
  })

  it('saca lo que la oficina ya tiene y las correcciones no aceptadas de otros días; lo que falta mandar no se toca', async () => {
    const { result } = renderHook(() => useReparto('u1', 1))
    await waitFor(() => { expect(result.current.ruta).not.toBeNull() })
    const entro = await agregar(deCorreccion('entro', 7, { parada_id: 5 }))
    const deAyer = await agregar(deCorreccion('de-ayer', 6, { parada_id: 5 }))
    const deHoy = await agregar(deCorreccion('de-hoy', 7, { parada_id: 5 }))
    await cambiar(entro.id, { estado: 'enviada' })
    await cambiar(deAyer.id, { estado: 'rechazada', error: 'Tu caja ya cerró' })
    await cambiar(deHoy.id, { estado: 'rechazada', error: 'x' })
    await agregar(deCorreccion('falta', 6, { parada_id: null }, 'no-esta'))
    await act(async () => { await result.current.pedir() })
    expect((await leerCola('u1')).map(x => x.clave)).toEqual(['de-hoy', 'falta'])
    // La que no entró no se ve más en ningún lado: se lo dice antes de sacarla.
    expect(avisos.warning).toHaveBeenCalledExactlyOnceWith('No entró tu corrección de Kiosco Rosa: Tu caja ya cerró', { persist: true })
  })

  it('la que resolvió la oficina se ve mientras dure esa ruta, aunque la hayan sacado de la hoja; la de ayer se va diciendo qué pasó', async () => {
    const { result } = renderHook(() => useReparto('u1', 1))
    await waitFor(() => { expect(result.current.ruta).not.toBeNull() })
    await act(async () => { await result.current.preparar() })
    const deHoy = await agregar({ ...deCorreccion('de-hoy', 7, { parada_id: null }), tipo: 'parada', envio: { terminada_at: '2027-01-04T13:00:00Z' } } as never)
    const deAyer = await agregar({ ...deCorreccion('de-ayer', 6, { parada_id: null }), tipo: 'parada', envio: { terminada_at: '2027-01-03T13:00:00Z' } } as never)
    const suCorreccion = await agregar(deCorreccion('su-correccion', 6, { parada_id: null }, 'de-ayer'))
    for (const x of [deHoy, deAyer, suCorreccion]) await cambiar(x.id, { estado: 'resuelta', resolucion: 'La cargué a mano' })
    servidor.contesta = fn => ({ data: fn === 'mi_reparto' ? { fecha: '2027-01-04', pantalla_nueva: true, margen_redondeo: 70, paradas: [parada(2)] } : { success: true }, error: null })
    await act(async () => { await result.current.pedir() })
    expect((await leerCola('u1')).map(x => x.clave)).toEqual(['de-hoy'])
    expect(avisos.info).toHaveBeenCalledExactlyOnceWith('La oficina resolvió tu parada de Kiosco Rosa: La cargué a mano', { persist: true })
  })

  it('no saca la parada que espera su corrección, ni lo de otra sucursal', async () => {
    const { result } = renderHook(() => useReparto('u1', 1))
    await waitFor(() => { expect(result.current.ruta).not.toBeNull() })
    const terminada = await agregar({ ...deCorreccion('la-parada', 7, { parada_id: null }), tipo: 'parada', envio: { terminada_at: '2027-01-04T13:00:00Z' } } as never)
    const otraSucursal = await agregar({ ...deCorreccion('de-la-otra', 7, { parada_id: 5 }), sucursal: 2 })
    await agregar(deCorreccion('su-correccion', 7, { parada_id: null }, 'la-parada'))
    await cambiar(terminada.id, { estado: 'enviada' })
    await cambiar(otraSucursal.id, { estado: 'enviada' })
    await act(async () => { await result.current.pedir() })
    expect((await leerCola('u1')).map(x => x.clave)).toEqual(['la-parada', 'de-la-otra', 'su-correccion'])
  })

  it('las que saca la oficina quedan en su lugar, marcadas; si las vuelve a poner, vuelven; y antes de salir no quedan', async () => {
    let hoja = [parada(1), parada(2), parada(3)]
    servidor.contesta = fn => ({ data: fn === 'mi_reparto' ? { fecha: '2027-01-04', pantalla_nueva: true, margen_redondeo: 70, paradas: hoja } : { success: true }, error: null })
    const { result } = renderHook(() => useReparto('u1', 1))
    const ids = (): string[] => result.current.ruta!.paradas.map(p => `${p.pedido_id}${p.sacada ? ' sacada' : ''}`)
    await waitFor(() => { expect(result.current.ruta).not.toBeNull() })
    hoja = [parada(1), parada(3), parada(4)]
    await act(async () => { await result.current.preparar() })
    expect(ids()).toEqual(['1', '3', '4'])
    hoja = [parada(4)]
    await act(async () => { await result.current.pedir() })
    expect(ids()).toEqual(['1 sacada', '3 sacada', '4'])
    hoja = [parada(4), parada(3)]
    await act(async () => { await result.current.pedir() })
    expect(ids()).toEqual(['1 sacada', '4', '3'])
  })

  it('no muestra la hoja sin saber qué terminó ya en este teléfono', async () => {
    localStorage.setItem('reparto-pantalla:1:u9', 'nueva')
    const vistas: Array<[boolean | null, string | null]> = []
    renderHook(() => { const r = useReparto('u9', 1); vistas.push([r.pantallaNueva, r.envio.lista ? r.envio.usuario : null]) })
    await waitFor(() => { expect(vistas[vistas.length - 1]).toEqual([true, 'u9']) })
    expect(vistas[0][0]).toBeNull()
    expect(vistas.filter(([nueva]) => nueva).every(([, de]) => de === 'u9')).toBe(true)
  })
})
