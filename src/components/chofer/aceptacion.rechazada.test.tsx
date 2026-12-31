/**
 * Pruebas de aceptación: la parada que el sistema no aceptó (pedido del dueño del 31/12/2026), en el teléfono del chofer.
 *
 * El teléfono le cuenta a la oficina cuál no entró, qué había cargado y por qué. Cuando un administrador la da por resuelta,
 * el teléfono lo dice con el motivo: ni se borra callada ni se vuelve a mandar. Son el pedido: no se cambian para que pasen.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import { FOGON, ROSA, ServidorDelReparto } from '../../test/servidorDelReparto'
import { abrirRuta, apagarYPrender, enLaLista, parada, plata, prepararTelefono, telefono, terminarEnEfectivo, texto, tocar } from '../../test/telefonoDelChofer'

vi.mock('../../lib/supabase', () => ({
  supabase: {
    rpc: (fn: string, args?: Record<string, unknown>) => telefono().servidor.rpc(fn, args),
    from: (tabla: string) => telefono().servidor.from(tabla),
    auth: { getSession: () => Promise.resolve({ data: { session: null } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }) },
    channel: () => ({ on: () => ({ subscribe: () => ({}) }), subscribe: () => ({}) }), removeChannel: () => {},
  },
  setSucursalHeader: () => {}, getSucursalHeader: () => telefono().sucursal, MARCA_DE_BUILD: 'distribuidora/prueba',
}))
vi.mock('../../contexts/AuthDataContext', async () => {
  const { useSyncExternalStore } = await import('react')
  const avisar = (f: () => void): (() => void) => {
    window.addEventListener('online', f); window.addEventListener('offline', f)
    return () => { window.removeEventListener('online', f); window.removeEventListener('offline', f) }
  }
  return {
    useAuthData: () => {
      const isOnline = useSyncExternalStore(avisar, () => navigator.onLine)
      return { isOnline, user: { id: telefono().usuario }, perfil: { id: telefono().usuario, nombre: 'Raúl', rol: 'transportista' }, isAdmin: false, isEncargado: false, isPreventista: false, isTransportista: true, isDeposito: false, rolesEfectivos: ['transportista'], currentSucursalId: telefono().sucursal }
    },
  }
})
vi.mock('../../contexts/SucursalContext', () => ({
  useSucursal: () => ({ userId: telefono().usuario, currentSucursalId: telefono().sucursal, currentSucursalNombre: 'Centro', currentSucursalRol: 'transportista', currentSucursalRolesExtra: [], sucursales: [], loading: false }),
}))
vi.mock('../../contexts/NotificationContext', () => ({ useNotification: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }) }))
// Lo que la pantalla de hoy usa del teléfono y acá no hay: mapa, GPS y voz.
vi.mock('../rutaActiva/MapaRutaGoogle', () => ({ default: () => <div>Mapa de la pantalla de hoy</div> }))
vi.mock('../../hooks/useWatchPosition', () => ({ useWatchPosition: () => ({ posicion: null, error: null, soportado: true }) }))
vi.mock('../../hooks/useNavegacionVoz', () => ({ useNavegacionVoz: () => ({ prime: () => {}, decir: () => {}, callar: () => {}, soportada: true }) }))
vi.mock('../../hooks/useWakeLock', () => ({ useWakeLock: () => ({ solicitar: () => {}, liberar: () => {}, soportado: true }) }))

// La primera carga de la pantalla tarda más que cualquier prueba.
beforeAll(async () => { await import('../vistas/VistaPedidos') }, 300_000)

interface NoEntro { clave: string; envio: { pedido_id: number; resultado: string; cobro: { tipo: string; metodos?: unknown[] } }; error: string }
/** El servidor de siempre, más lo que hace con las que no aceptó: las anota, las da por resueltas y no las deja entrar después. */
class Servidor extends ServidorDelReparto {
  noEntraron = new Map<string, NoEntro & { resuelta?: string }>()
  darPorResuelta(pedidoId: number, motivo: string): void {
    const x = [...this.noEntraron.values()].find(n => n.envio.pedido_id === pedidoId)
    if (!x) throw new Error('la oficina no tiene ninguna parada rechazada de ese pedido')
    x.resuelta = motivo
  }
  override async atender(fn: string, args: Record<string, unknown> = {}, sucursal: string | null = null) {
    const suya = this.noEntraron.get(String(args.p_client_request_id))
    if (fn === 'terminar_parada' && this.senal && suya?.resuelta) {
      this.llamadas.push({ fn, args, sucursal })
      return { data: null, error: { code: 'P0001', message: `La oficina ya dio por resuelta esta parada: ${suya.resuelta}`, details: '', hint: 'parada_resuelta' } }
    }
    const r = await super.atender(fn, args, sucursal)
    if (fn !== 'reparto_contacto' || r.error) return r
    const avisa = (args.p_rechazadas ?? []) as NoEntro[]
    for (const x of avisa) if (!this.noEntraron.has(x.clave)) this.noEntraron.set(x.clave, structuredClone(x))
    const resueltas = avisa.flatMap(x => { const n = this.noEntraron.get(x.clave)!; return n.resuelta ? [{ clave: x.clave, motivo: n.resuelta }] : [] })
    return { data: { success: true, resueltas }, error: null }
  }
}

let s: Servidor
beforeEach(async () => {
  s = new Servidor()
  s.encendidos.add('chofer-1')
  await prepararTelefono(s)
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

const NO_ES_TUYA = { code: '42501', message: 'El pedido #401 no está en tu reparto', details: '', hint: '' }
/** Termina la de Kiosco Rosa cobrando $ 54.000 y el sistema no la acepta. Queda en la siguiente. */
async function noEntra(): Promise<void> {
  s.pedidos = structuredClone([ROSA, FOGON])
  s.rechazarParada.set(401, Array.from({ length: 20 }, () => NO_ES_TUYA))
  await abrirRuta()
  await tocar('Preparar salida')
  await tocar('Ir a la primera parada')
  await terminarEnEfectivo()
  await parada('Rotisería El Fogón')
  await waitFor(() => expect(s.envios()).toHaveLength(1))
}
const laOficinaSabe = (): Promise<void> => waitFor(() => expect(s.noEntraron.size).toBe(1))
const sinMandar = (): number | undefined => s.contactos[s.contactos.length - 1]

describe('6 · La que el sistema no aceptó', () => {
  it('6.22 el teléfono le cuenta a la oficina cuál no entró, qué había cargado y por qué', async () => {
    await noEntra()
    await laOficinaSabe()
    const [x] = [...s.noEntraron.values()]
    expect(x).toMatchObject({
      clave: s.envios()[0].args.p_client_request_id, error: 'El pedido #401 no está en tu reparto',
      envio: { pedido_id: 401, resultado: 'entregado', cobro: { tipo: 'pago', metodos: [{ forma_pago: 'efectivo', monto: 54000 }] } },
    })
    await waitFor(() => expect(sinMandar()).toBe(1))
  })

  it('6.23 cuando la oficina la da por resuelta, el teléfono dice por qué, deja de contarla y la sigue mostrando', async () => {
    await noEntra()
    await laOficinaSabe()
    s.darPorResuelta(401, 'La cargué a mano')
    await apagarYPrender()
    await parada('Rotisería El Fogón')
    await waitFor(() => expect(sinMandar()).toBe(0))
    await tocar(/Ver todas/)
    const renglon = await enLaLista('Kiosco Rosa')
    await waitFor(() => expect(renglon).toHaveTextContent(/resolvió la oficina/))
    expect(renglon).not.toHaveTextContent(/No entró/)
    await tocar(/Kiosco Rosa/)
    await waitFor(() => expect(texto()).toMatch(/La cargué a mano/))
    expect(texto()).toMatch(plata(54000))
    expect(screen.queryByRole('button', { name: /Probar de nuevo/ })).toBeNull()
    expect(s.envios()).toHaveLength(1)
  })

  it('6.24 si toca «Probar de nuevo» y la oficina ya la había resuelto, no entra y dice por qué', async () => {
    await noEntra()
    await laOficinaSabe()
    s.darPorResuelta(401, 'La cargué a mano')
    s.rechazarParada.delete(401)
    await tocar(/Ver todas/)
    await tocar(/Kiosco Rosa/)
    await tocar(/Probar de nuevo/)
    await waitFor(() => expect(texto()).toMatch(/La cargué a mano/))
    expect(s.parada(401)).toBeUndefined()
    expect(s.cobradoDe(1)).toBe(0)
    await waitFor(() => expect(screen.queryByRole('button', { name: /Probar de nuevo/ })).toBeNull())
    await waitFor(() => expect(sinMandar()).toBe(0))
  })

  it('6.25 al terminar la ruta, la que ya resolvieron no figura como que no entró', async () => {
    await noEntra()
    await laOficinaSabe()
    await terminarEnEfectivo()
    await screen.findByRole('heading', { name: 'Ruta terminada' })
    await waitFor(() => expect(texto()).toMatch(/1 parada no entró/))
    s.darPorResuelta(401, 'La cargué a mano')
    await apagarYPrender()
    await screen.findByRole('heading', { name: 'Ruta terminada' })
    await waitFor(() => expect(texto()).toMatch(/Todo enviado/))
    expect(texto()).not.toMatch(/no entró/)
  })
})
