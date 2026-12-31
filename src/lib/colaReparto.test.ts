/** La cola del reparto: lo que se terminó no se pierde, no sale dos veces y no se marca como rechazado por una falla de red. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EnvioParada } from '../utils/paradaReparto'

type Respuesta = { data: unknown; error: { code: string; message: string } | null }
const servidor = vi.hoisted(() => ({
  llamadas: [] as Array<{ fn: string; args: Record<string, unknown>; sucursal: string | null }>,
  contesta: (() => ({ data: null, error: null })) as (fn: string, args: Record<string, unknown>) => unknown,
  renovar: () => Promise.resolve({ data: { session: null }, error: null }) as Promise<unknown>,
}))
vi.mock('./supabase', () => ({
  supabase: {
    rpc: (fn: string, args: Record<string, unknown>) => {
      let sucursal: string | null = null
      const b = {
        abortSignal: () => b,
        setHeader: (_: string, v: string) => { sucursal = v; return b },
        then: (ok: (r: unknown) => unknown, mal: (e: unknown) => unknown) => {
          servidor.llamadas.push({ fn, args, sucursal })
          return Promise.resolve(servidor.contesta(fn, args)).then(ok, mal)
        },
      }
      return b
    },
    auth: { refreshSession: () => servidor.renovar() },
  },
  MARCA_DE_BUILD: 'prueba',
}))

const { agregar, borrar, leerCola } = await import('./colaReparto')
const { arrancar, enviarPendientes, fotoDelEnvio, guardarYMandar } = await import('./envioReparto')

const envio = (pedido: number): EnvioParada => ({
  pedido_id: pedido, recorrido_id: 7, terminada_at: '2027-01-04T13:00:00.000Z', resultado: 'entregado', motivo: null, nota: null, no_entregado: [],
  cobro: { tipo: 'en_hoja' }, visto: { boletas: [], pagos: [] },
})
const parada = (pedido: number, sucursal = 1): Promise<unknown> => agregar({
  clave: `clave-${pedido}`, usuario: 'u1', sucursal, tipo: 'parada', pedido_id: pedido, envio: envio(pedido), parada: {} as never,
})
const bien = (fn: string, args: Record<string, unknown>): Respuesta =>
  ({ data: fn === 'terminar_parada' ? { parada_id: Number((args.p_parada as EnvioParada).pedido_id) + 9000, cobro: { estado: 'en_hoja' } } : { success: true }, error: null })
const mal = (code: string, message: string): Respuesta => ({ data: null, error: { code, message } })
const estados = async (): Promise<string[]> => (await leerCola('u1')).map(x => `${x.pedido_id} ${x.estado}`)
const mandadas = (): number[] => servidor.llamadas.filter(l => l.fn === 'terminar_parada').map(l => (l.args.p_parada as EnvioParada).pedido_id)

let parar: () => void
beforeEach(async () => {
  await borrar((await leerCola('u1')).map(x => x.id))
  servidor.llamadas = []
  servidor.contesta = () => mal('', 'TypeError: Failed to fetch')
  servidor.renovar = () => Promise.resolve({ data: { session: null }, error: null })
  parar = arrancar('u1')
  await enviarPendientes()
})
afterEach(() => { parar() })

describe('la cola del reparto', () => {
  it('sin señal deja todo pendiente, y cuando vuelve lo manda en orden', async () => {
    await parada(1)
    await parada(2)
    await enviarPendientes()
    expect(mandadas()).toEqual([1])
    expect(await estados()).toEqual(['1 pendiente', '2 pendiente'])
    expect(fotoDelEnvio().fallaRed).toBe(true)
    servidor.llamadas = []
    servidor.contesta = bien
    await enviarPendientes()
    expect(mandadas()).toEqual([1, 2])
    expect(await estados()).toEqual(['1 enviada', '2 enviada'])
    expect(fotoDelEnvio().fallaRed).toBe(false)
  })

  it('lo que la oficina no acepta queda con su motivo, y las demás salen', async () => {
    servidor.contesta = (fn, args) => ((args.p_parada as EnvioParada | undefined)?.pedido_id === 1 ? mal('42501', 'El pedido #1 no está en tu reparto') : bien(fn, args))
    await parada(1)
    await parada(2)
    await enviarPendientes()
    expect(await estados()).toEqual(['1 rechazada', '2 enviada'])
    expect((await leerCola('u1'))[0].error).toBe('El pedido #1 no está en tu reparto')
  })

  it.each([
    ['el servidor tardó demasiado', '57014', 'canceling statement due to statement timeout'],
    ['el servidor se está actualizando', 'PGRST202', 'Could not find the function public.terminar_parada'],
    ['no contestó la app sino el proxy', 'HTTP_403', 'Error del servidor (HTTP 403)'],
    ['la sesión se cayó', '42501', 'permission denied for function terminar_parada'],
    ['la sesión venció', 'PGRST301', 'JWT expired'],
    ['no reconoce la sucursal por la sesión', 'P0001', 'No se pudo determinar la sucursal activa'],
  ])('%s: no es un rechazo, se vuelve a mandar', async (_, code, message) => {
    await parada(1)
    servidor.contesta = () => mal(code, message)
    await enviarPendientes()
    expect(await estados()).toEqual(['1 pendiente'])
    servidor.contesta = bien
    await enviarPendientes()
    expect(await estados()).toEqual(['1 enviada'])
  })

  it('si la sesión se pudo renovar, la manda en el momento', async () => {
    let vencida = true
    servidor.renovar = () => { vencida = false; return Promise.resolve({ data: { session: {} }, error: null }) }
    servidor.contesta = (fn, args) => (vencida ? mal('PGRST301', 'JWT expired') : bien(fn, args))
    await parada(1)
    await enviarPendientes()
    expect(await estados()).toEqual(['1 enviada'])
  })

  it('una contestación sin el número de la parada no se toma como enviada', async () => {
    servidor.contesta = () => ({ data: null, error: null })
    await parada(1)
    await enviarPendientes()
    expect(await estados()).toEqual(['1 pendiente'])
  })

  it('la corrección espera a su parada y sale con el número que le dieron', async () => {
    await parada(1)
    await agregar({ clave: 'c1', usuario: 'u1', sucursal: 1, tipo: 'correccion', pedido_id: 1, de: 'clave-1', envio: { parada_id: null, motivo: 'no_era_esta', nota: null, propuesta: null }, parada: {} as never })
    servidor.contesta = (fn, args) => (fn === 'terminar_parada' ? mal('40001', 'La caja se está cerrando') : bien(fn, args))
    await enviarPendientes()
    expect(servidor.llamadas.some(l => l.fn === 'pedir_correccion_parada')).toBe(false)
    servidor.contesta = (fn, args) => (fn === 'pedir_correccion_parada' ? { data: { correccion_id: 5 }, error: null } : bien(fn, args))
    await enviarPendientes()
    expect(servidor.llamadas.find(l => l.fn === 'pedir_correccion_parada')?.args).toMatchObject({ p_parada_id: 9001, p_motivo: 'no_era_esta', p_client_request_id: 'c1' })
  })

  it('una corrección pedida mientras su parada está viajando también sale, y una guardada en ese momento no se pierde de vista', async () => {
    let contestar = (): void => {}
    servidor.contesta = (fn, args) => (fn === 'terminar_parada' ? new Promise<Respuesta>(r => { contestar = () => { r(bien(fn, args)) } }) : bien(fn, args))
    await parada(1)
    const enviando = enviarPendientes()
    await vi.waitFor(() => { expect(mandadas()).toEqual([1]) })
    await guardarYMandar({ clave: 'c1', usuario: 'u1', sucursal: 1, tipo: 'correccion', pedido_id: 1, de: 'clave-1', envio: { parada_id: null, motivo: 'no_era_esta', nota: null, propuesta: null }, parada: {} as never })
    expect(fotoDelEnvio().cola.map(x => x.clave)).toEqual(['clave-1', 'c1'])
    contestar()
    await enviando
    expect(servidor.llamadas.filter(l => l.fn === 'pedir_correccion_parada').map(l => l.args.p_parada_id)).toEqual([9001])
  })

  it('cada una viaja con su sucursal, y le dice a cada una cuántas le quedan', async () => {
    await parada(1, 1)
    await parada(2, 2)
    servidor.contesta = (fn, args) => ((args.p_parada as EnvioParada | undefined)?.pedido_id === 2 ? mal('42501', 'no está en tu reparto') : bien(fn, args))
    await enviarPendientes()
    expect(servidor.llamadas.filter(l => l.fn === 'terminar_parada').map(l => l.sucursal)).toEqual(['1', '2'])
    expect(servidor.llamadas.filter(l => l.fn === 'reparto_contacto').map(l => [l.sucursal, l.args.p_sin_mandar])).toEqual([['1', 0], ['2', 1]])
  })

  it('al cerrar la app con un envío viajando, lo que sigue sale con la app de nuevo abierta y una sola vez', async () => {
    let contestar = (): void => {}
    servidor.contesta = (fn, args) => ((args.p_parada as EnvioParada | undefined)?.pedido_id === 1 ? new Promise<Respuesta>(r => { contestar = () => { r(bien(fn, args)) } }) : bien(fn, args))
    await parada(1)
    const dos = await agregar({ clave: 'clave-2', usuario: 'u1', sucursal: 1, tipo: 'parada', pedido_id: 2, envio: envio(2), parada: {} as never })
    const enviando = enviarPendientes()
    await vi.waitFor(() => { expect(mandadas()).toEqual([1]) })
    parar()
    // Con la app cerrada se borró: la pasada de antes la tiene en su lista y no la puede mandar.
    await borrar([dos.id])
    parar = arrancar('u1')
    contestar()
    await enviando
    expect(mandadas()).toEqual([1])
    expect(await estados()).toEqual(['1 enviada'])
  })

  it('lo de otro usuario ni se lee ni se manda', async () => {
    await parada(1)
    parar()
    servidor.llamadas = []
    servidor.contesta = bien
    parar = arrancar('u2')
    await enviarPendientes()
    expect(servidor.llamadas).toEqual([])
    expect(fotoDelEnvio().cola).toEqual([])
    expect(await estados()).toEqual(['1 pendiente'])
  })
})
