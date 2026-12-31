/**
 * La pantalla del chofer cuando la oficina cambia la ruta en la calle: la base saca de la hoja el pedido que se cancela, que
 * vuelve a pendiente o que pasa a otra ruta. (Las de aceptación son otras: acá está lo que encontró la revisión.)
 */
import { act, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEUDA_DE_PABLO, FOGON, LUNA, PABLO, ROSA, ServidorDelReparto, type PedidoFalso } from '../../test/servidorDelReparto'
import { abrirRuta, cortarSenal, enLaLista, parada, prepararTelefono, telefono, terminarConHoja, terminarEnEfectivo, texto, tocar, volverSenal } from '../../test/telefonoDelChofer'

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

let s: ServidorDelReparto
beforeEach(async () => {
  s = new ServidorDelReparto()
  s.encendidos.add('chofer-1')
  await prepararTelefono(s)
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

/** Abre la ruta con esas paradas y entra a la primera. */
async function salir(...pedidos: PedidoFalso[]): Promise<void> {
  s.pedidos = structuredClone(pedidos)
  await abrirRuta()
  await tocar('Preparar salida')
  await tocar('Ir a la primera parada')
}

/** La oficina la saca de la hoja: como la base, `mi_reparto` deja de traerla salvo que el chofer la haya terminado. */
function sacarDeLaHoja(pedido: PedidoFalso, hoja: { fecha?: string } = {}): void {
  s.pedidos.find(p => p.id === pedido.id)!.estado = 'cancelado'
  const atender = s.atender.bind(s)
  vi.spyOn(s, 'atender').mockImplementation(async (fn, args, sucursal) => {
    const r = await atender(fn, args, sucursal)
    if (fn !== 'mi_reparto' || !r.data) return r
    const datos = r.data as { paradas: Array<{ pedido_id: number; parada_id: number | null }> }
    return { ...r, data: { ...datos, ...hoja, paradas: datos.paradas.filter(p => p.pedido_id !== pedido.id || p.parada_id != null) } }
  })
}
/** Vuelve a la app (de Maps, del teléfono): se vuelve a pedir la hoja. */
async function volverALaApp(): Promise<void> {
  const antes = s.llamadas.filter(l => l.fn === 'mi_reparto').length
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  await waitFor(() => { expect(s.llamadas.filter(l => l.fn === 'mi_reparto').length).toBeGreaterThan(antes) })
  await act(async () => { await new Promise(r => setTimeout(r, 50)) })
}

describe('la oficina saca una parada de la ruta en la calle', () => {
  it('si ya la estaba cargando, le avisa, la puede terminar igual y no se pierde el cobro', async () => {
    await salir(ROSA, FOGON)
    await parada('Kiosco Rosa')
    await tocar(/en efectivo, justo/)
    sacarDeLaHoja(ROSA)
    await volverALaApp()
    expect(await screen.findByText(/La oficina la sacó de tu ruta mientras la cargabas/)).toBeVisible()
    await tocar('Terminar parada')
    await waitFor(() => { expect(s.terminadas).toHaveLength(1) })
    expect(s.terminadas[0].envio.cobro).toEqual({ tipo: 'pago', metodos: [{ forma_pago: 'efectivo', monto: 54000 }] })
    await parada('Rotisería El Fogón')
    await tocar(/Ver todas/)
    await waitFor(async () => { expect(await enLaLista('Kiosco Rosa')).toHaveTextContent(/La tiene que revisar la oficina/) })
  })

  it('si no la había empezado, pasa a la que sigue y dice por qué; queda en la lista y vuelve al depósito', async () => {
    await salir(ROSA, FOGON, LUNA)
    await parada('Kiosco Rosa')
    sacarDeLaHoja(ROSA)
    await volverALaApp()
    await parada('Rotisería El Fogón')
    expect(texto()).toMatch(/Kiosco Rosa.*La oficina la sacó de tu ruta/)
    await tocar(/Ver todas/)
    expect(await enLaLista('Kiosco Rosa')).toHaveTextContent(/La oficina la sacó de tu ruta/)
    await tocar(/Kiosco Rosa/)
    expect(texto()).toMatch(/No la entregues: la mercadería vuelve al depósito/)
  })

  it('aunque la hoja que llegue sea ya la del día siguiente, lo que estaba cargando se termina', async () => {
    await salir(ROSA, FOGON)
    await tocar(/en efectivo, justo/)
    sacarDeLaHoja(ROSA, { fecha: '2027-01-05' })
    await volverALaApp()
    await tocar('Terminar parada')
    await waitFor(() => { expect(s.terminadas).toHaveLength(1) })
  })
})

it('una parada de otra ruta que sale mientras la corrige: lo dice, no hace como que la mandó', async () => {
  await salir(ROSA, FOGON)
  await cortarSenal()
  await terminarConHoja()
  await parada('Rotisería El Fogón')
  // Mañana, sin haber mandado la de ayer.
  s.pedidos = structuredClone([LUNA, ROSA])
  sacarDeLaHoja(ROSA, { fecha: '2027-01-05' })
  s.senal = true
  const terminar = vi.mocked(s.atender).getMockImplementation()!
  let retenida = true
  vi.mocked(s.atender).mockImplementation((fn, args, sucursal) => (fn === 'terminar_parada' && retenida ? Promise.resolve({ data: null, error: { code: '', message: 'TypeError: Failed to fetch' } as never }) : terminar(fn, args, sucursal)))
  await volverSenal()
  await waitFor(() => { expect(s.llamadas.filter(l => l.fn === 'mi_reparto').length).toBeGreaterThan(1) })
  await tocar(/Ruta de hoy|Parada|Antes de salir/)
  await tocar(/Kiosco Rosa/)
  await tocar('Me equivoqué')
  await tocar('No se entregó')
  await tocar('Estaba cerrado')
  retenida = false
  await volverALaApp()
  await waitFor(() => { expect(s.terminadas).toHaveLength(1) })
  await act(async () => { await new Promise(r => setTimeout(r, 100)) })
  await tocar('Mandar a la oficina')
  expect(await screen.findByText(/ya salió para la oficina mientras la corregías/)).toBeVisible()
  expect(s.envios('pedir_correccion_parada')).toHaveLength(0)
})

it('con la boleta paga, no promete que lo de más va a la deuda vieja: ahí no hay dónde cargarlo', async () => {
  s.viejas = [DEUDA_DE_PABLO]
  await salir({ ...PABLO, pagado: 1_000_000 }, ROSA)
  await parada('Kiosco Pablo')
  expect(texto()).toMatch(/de antes\. Si te paga algo de eso, anotalo en la hoja/)
  expect(texto()).not.toMatch(/Si paga de más/)
})

it('si la oficina anuló el cobro, la parada lo dice: no sigue como que ya lo tiene', async () => {
  await salir(ROSA, FOGON)
  await tocar(/en efectivo, justo/)
  await tocar('Terminar parada')
  await waitFor(() => { expect(s.terminadas).toHaveLength(1) })
  await parada('Rotisería El Fogón')
  // La base deja de decir que está cobrado cuando ya no queda ningún pago de ese cobro.
  const atender = s.atender.bind(s)
  vi.spyOn(s, 'atender').mockImplementation(async (fn, args, sucursal) => {
    const r = await atender(fn, args, sucursal)
    if (fn !== 'mi_reparto' || !r.data) return r
    const datos = r.data as { paradas: Array<{ pedido_id: number; cobro: Record<string, unknown> | null }> }
    return { ...r, data: { ...datos, paradas: datos.paradas.map(p => (p.pedido_id === ROSA.id ? { ...p, cobro: { ...p.cobro, estado: 'sin_pagos' } } : p)) } }
  })
  await volverALaApp()
  await tocar(/Ver todas/)
  await tocar(/Kiosco Rosa/)
  expect(await screen.findByText(/La oficina anuló este cobro/)).toBeVisible()
  expect(texto()).not.toMatch(/La oficina ya lo tiene/)
})

it('si el teléfono no la puede guardar y se perdió la respuesta de la oficina, no asegura que no quedó; al tocar de nuevo es la misma', async () => {
  await salir(ROSA, FOGON)
  await tocar(/en efectivo, justo/)
  const lleno = (): never => { throw new DOMException('lleno', 'QuotaExceededError') }
  vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(lleno)
  vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(lleno)
  s.perderRespuestas = 1
  await tocar('Terminar parada')
  expect(await screen.findByText(/no sabemos si le llegó a la oficina/)).toBeVisible()
  expect(texto()).not.toMatch(/Todavía no quedó anotada/)
  await waitFor(() => { expect(texto()).toMatch(/Con señal/) }, { timeout: 20_000 })
  await tocar('Terminar parada')
  await parada('Rotisería El Fogón')
  expect(s.terminadas).toHaveLength(1)
  expect(new Set(s.envios().map(x => x.args.p_client_request_id)).size).toBe(1)
}, 30_000)

it('si no entró, el cartel de recién no dice «listo»', async () => {
  s.rechazarParada.set(ROSA.id, [{ code: '42501', message: 'El pedido #401 no está en tu reparto', details: '', hint: '' }])
  await salir(ROSA, FOGON)
  await terminarEnEfectivo()
  await parada('Rotisería El Fogón')
  expect(await screen.findByText(/No entró\. Tocá para ver por qué/)).toBeVisible()
  expect(texto()).not.toMatch(/Kiosco Rosa: listo/)
})

it('si la oficina la da por resuelta mientras la corrige, se lo dice: no guarda una corrección que no va a salir', async () => {
  await salir(ROSA, FOGON)
  await cortarSenal()
  await terminarConHoja()
  await parada('Rotisería El Fogón')
  await tocar('Ver o corregir')
  await tocar('Me equivoqué')
  await tocar('No se entregó')
  await tocar('Estaba cerrado')
  // Vuelve la señal: no entra, y cuando el teléfono avisa la oficina ya se ocupó.
  s.rechazarParada.set(ROSA.id, [{ code: '42501', message: 'El pedido #401 no está en tu reparto', details: '', hint: '' }])
  const atender = s.atender.bind(s)
  vi.spyOn(s, 'atender').mockImplementation(async (fn, args, sucursal) => {
    const r = await atender(fn, args, sucursal)
    const avisadas = (args?.p_rechazadas ?? []) as Array<{ clave: string }>
    return fn === 'reparto_contacto' && !r.error ? { data: { success: true, resueltas: avisadas.map(x => ({ clave: x.clave, motivo: 'La cargué a mano' })) }, error: null } : r
  })
  await volverSenal()
  await waitFor(() => { expect(s.contactos[s.contactos.length - 1]).toBe(0) })
  await act(async () => { await new Promise(r => setTimeout(r, 100)) })
  await tocar('Mandar a la oficina')
  expect(await screen.findByText(/ya resolvió esta parada mientras la corregías\. Dijeron: La cargué a mano/)).toBeVisible()
  expect(s.envios('pedir_correccion_parada')).toHaveLength(0)
})
