/**
 * Pruebas de aceptación de la pantalla del chofer (paso 2): sin señal.
 *
 * La regla: lo que se termina no se pierde ni se manda dos veces, y se ve qué falta enviar.
 * En la prueba con un chofer, sin señal se marca la entrega y el cobro va en la hoja (decisión 4 del 29/12).
 * Son el pedido: no se cambian para que pasen.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, screen, waitFor } from '@testing-library/react'
import { CANJE, CLUB, FOGON, NORA, NORTE, PABLO, ROSA, ServidorDelReparto, type PedidoFalso } from '../../test/servidorDelReparto'
import {
  abrirRuta, apagarYPrender, cortarSenal, enLaLista, escribir, parada, plata, prepararTelefono, senalMala, telefono, terminarConHoja,
  terminarEnEfectivo, texto, tocar, volverSenal,
} from '../../test/telefonoDelChofer'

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

async function salir(...pedidos: PedidoFalso[]): Promise<void> {
  s.pedidos = structuredClone(pedidos)
  await abrirRuta()
  await tocar('Preparar salida')
  await tocar('Ir a la primera parada')
}
const claves = (): string[] => s.envios().map(l => String(l.args.p_client_request_id))

describe('6 · Sin señal', () => {
  it('6.01 no ofrece cobrar: se marca la entrega y el cobro se anota en la hoja', async () => {
    await salir(ROSA, FOGON)
    await cortarSenal()
    expect(await screen.findByRole('button', { name: /anoto en la hoja/ })).toBeVisible()
    expect(screen.queryByRole('button', { name: /me pagó|transfirió|Pagó distinto/ })).toBeNull()
    await tocar(/anoto en la hoja/)
    expect(texto()).toMatch(/Anotalo en la hoja/)
    expect(texto()).toMatch(plata(54000))
    await tocar('Terminar parada')
    await parada('Rotisería El Fogón')
    expect(texto()).toMatch(/Guardado acá, falta enviar/)
    expect(texto()).not.toMatch(/La oficina ya lo tiene/)
  })

  it('6.02 se ve cuántas faltan enviar, y en la lista cuáles', async () => {
    await salir(ROSA, FOGON, NORA)
    await terminarEnEfectivo()
    await parada('Rotisería El Fogón')
    await waitFor(() => expect(s.envios()).toHaveLength(1))
    await cortarSenal()
    await terminarConHoja()
    await parada('Almacén Nora')
    expect(texto()).toMatch(/Sin señal, 1 por enviar/)
    await tocar(/Ver todas/)
    expect(await enLaLista('Rotisería El Fogón')).toHaveTextContent(/Falta enviar/)
    expect(await enLaLista('Kiosco Rosa')).not.toHaveTextContent(/Falta enviar/)
  })

  it('6.03 «No se pudo entregar» también se marca sin señal', async () => {
    await salir(ROSA, FOGON)
    await cortarSenal()
    await tocar('No se pudo entregar')
    await tocar('No había nadie')
    await tocar('Terminar parada')
    await parada('Rotisería El Fogón')
    await volverSenal()
    await waitFor(() => expect(s.parada(401)).toMatchObject({ resultado: 'no_entregado', motivo: 'ausente' }))
  })

  it('6.04 si se apaga el teléfono sin señal, al prenderlo está todo lo que había terminado', async () => {
    await salir(ROSA, FOGON, NORA)
    await cortarSenal()
    await terminarConHoja()
    await parada('Rotisería El Fogón')
    await terminarConHoja()
    await parada('Almacén Nora')
    await apagarYPrender()
    await parada('Almacén Nora')
    expect(texto()).toMatch(/2 por enviar/)
    await volverSenal()
    await waitFor(() => expect(s.terminadas).toHaveLength(2))
    expect(s.parada(401)!.cobro.tipo).toBe('en_hoja')
    expect(s.parada(402)!.cobro.tipo).toBe('en_hoja')
  })

  it('6.05 cuando vuelve la señal sale solo, una vez cada una, en orden y con la hora en que se terminó', async () => {
    await salir(ROSA, FOGON, NORA)
    await cortarSenal()
    await terminarConHoja()
    await parada('Rotisería El Fogón')
    vi.advanceTimersByTime(20 * 60_000)
    await terminarConHoja()
    await parada('Almacén Nora')
    vi.advanceTimersByTime(90 * 60_000)
    await volverSenal()
    await waitFor(() => expect(texto()).not.toMatch(/por enviar/))
    expect(s.envios().map(l => (l.args.p_parada as { pedido_id: number }).pedido_id)).toEqual([401, 402])
    expect(new Set(claves()).size).toBe(2)
    const hora = (id: number): number => Date.parse(s.parada(id)!.terminada_at)
    expect(hora(402) - hora(401)).toBeGreaterThanOrEqual(20 * 60_000)
    expect(hora(402) - hora(401)).toBeLessThan(25 * 60_000)
  })

  it('6.06 si la parada entró pero la respuesta se perdió, la vuelve a mandar con la misma clave y no se cobra dos veces', async () => {
    await salir(ROSA, FOGON)
    s.perderRespuestas = 1
    await terminarEnEfectivo()
    await parada('Rotisería El Fogón')
    await cortarSenal()
    await volverSenal()
    await waitFor(() => expect(texto()).not.toMatch(/falta enviar/i))
    expect(s.envios().length).toBeGreaterThan(1)
    expect(new Set(claves()).size).toBe(1)
    expect(s.terminadas).toHaveLength(1)
    expect(s.cobradoDe(1)).toBe(54000)
  })

  it('6.07 si la señal se corta justo al mandar un cobro, el cobro queda guardado y después entra una sola vez', async () => {
    await salir(ROSA, FOGON)
    await tocar(/me pagó/)
    senalMala()
    await tocar('Terminar parada')
    await parada('Rotisería El Fogón')
    await waitFor(() => expect(texto()).toMatch(/Guardado acá, falta enviar/))
    expect(s.cobradoDe(1)).toBe(0)
    await cortarSenal()
    await apagarYPrender()
    await parada('Rotisería El Fogón')
    await volverSenal()
    await waitFor(() => expect(s.cobradoDe(1)).toBe(54000))
    expect(s.terminadas).toHaveLength(1)
    expect(s.parada(401)!.cobro).toMatchObject({ tipo: 'pago', metodos: [{ forma_pago: 'efectivo', monto: 54000 }] })
  })

  it('6.08 guarda antes de mandar: si se apaga mientras está mandando, no se pierde', async () => {
    await salir(ROSA, FOGON)
    await tocar(/me pagó/)
    s.colgado = true
    await tocar('Terminar parada')
    await parada('Rotisería El Fogón')
    s.colgado = false
    vi.advanceTimersByTime(3 * 60_000)
    await apagarYPrender()
    await waitFor(() => expect(s.cobradoDe(1)).toBe(54000))
    expect(s.terminadas).toHaveLength(1)
  })

  it('6.09 la app abierta dos veces no carga la misma parada dos veces', async () => {
    await salir(ROSA, FOGON)
    await cortarSenal()
    await terminarConHoja()
    await parada('Rotisería El Fogón')
    // La segunda ventana, con la primera todavía abierta.
    vi.resetModules()
    await abrirRuta()
    await volverSenal()
    await waitFor(() => expect(s.terminadas).toHaveLength(1))
    await waitFor(() => expect(texto()).not.toMatch(/por enviar/))
    expect(new Set(claves()).size).toBe(1)
    expect(s.terminadas).toHaveLength(1)
  })

  it('6.10 si el teléfono no la puede guardar y no hay señal, no dice «listo»: avisa y la deja en pantalla', async () => {
    await salir(ROSA, FOGON)
    await cortarSenal()
    await tocar(/anoto en la hoja/)
    const guardarDeVerdad = vi.mocked(localStorage.setItem).getMockImplementation()!
    const lleno = (): never => { throw new DOMException('lleno', 'QuotaExceededError') }
    vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(lleno)
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(lleno)
    vi.mocked(localStorage.setItem).mockImplementation(lleno)
    try {
      await tocar('Terminar parada')
      expect(await screen.findByText(/No se pudo guardar en este teléfono/)).toBeVisible()
      expect(screen.getByRole('button', { name: 'Terminar parada' })).toBeVisible()
      expect(texto()).not.toMatch(/Kiosco Rosa: listo/)
    } finally {
      vi.mocked(localStorage.setItem).mockImplementation(guardarDeVerdad)
    }
  })

  it('6.11 si la oficina no la acepta, se ve cuál y por qué, y las demás salen igual', async () => {
    await salir(ROSA, FOGON, NORA)
    await cortarSenal()
    await terminarConHoja()
    await parada('Rotisería El Fogón')
    await terminarConHoja()
    await parada('Almacén Nora')
    s.rechazarParada.set(401, Array.from({ length: 20 }, () => ({ code: '42501', message: 'El pedido #401 no está en tu reparto', details: '', hint: '' })))
    await volverSenal()
    await waitFor(() => expect(s.parada(402)).toBeDefined())
    await tocar(/Ver todas/)
    expect(await enLaLista('Kiosco Rosa')).toHaveTextContent(/No entró/)
    await tocar(/Kiosco Rosa/)
    await waitFor(() => expect(texto()).toMatch(/no está en tu reparto/))
    expect(texto()).toMatch(/hoja/)
    expect(screen.queryByRole('button', { name: /Eliminar|Borrar|Descartar/ })).toBeNull()
    expect(await screen.findByRole('button', { name: /Probar de nuevo/ })).toBeVisible()
  })

  it('6.12 si el servidor está ocupado, vuelve a probar solo, sin que se corte la señal', async () => {
    await salir(ROSA, FOGON)
    s.rechazarParada.set(401, [{ code: '40001', message: 'La caja se está cerrando: volvé a intentar en unos segundos', details: '', hint: '' }])
    await terminarEnEfectivo()
    await parada('Rotisería El Fogón')
    await waitFor(() => expect(s.parada(401)).toBeDefined(), { timeout: 15_000 })
    expect(texto()).not.toMatch(/No entró/)
    expect(s.envios()).toHaveLength(2)
    expect(new Set(claves()).size).toBe(1)
    expect(s.cobradoDe(1)).toBe(54000)
  })

  it('6.13 le avisa a la oficina cuántas le quedan sin mandar, y cero cuando ya mandó todo', async () => {
    const ultimo = (): number => s.contactos[s.contactos.length - 1]
    await salir(ROSA, FOGON)
    await waitFor(() => expect(s.contactos.length).toBeGreaterThan(0))
    await cortarSenal()
    await terminarConHoja()
    await parada('Rotisería El Fogón')
    s.rechazarParada.set(401, Array.from({ length: 20 }, () => ({ code: '42501', message: 'El pedido #401 no está en tu reparto', details: '', hint: '' })))
    await volverSenal()
    await waitFor(() => expect(ultimo()).toBe(1))
    s.rechazarParada.delete(401)
    const antes = s.contactos.length
    await tocar(/Ver todas/)
    await tocar(/Kiosco Rosa/)
    await tocar(/Probar de nuevo/)
    await waitFor(() => expect(s.parada(401)).toBeDefined())
    await waitFor(() => expect(s.contactos.length).toBeGreaterThan(antes))
    await waitFor(() => expect(ultimo()).toBe(0))
  })

  it('6.14 lo que quedó de ayer sale al abrir la app hoy, con la hora de ayer', async () => {
    await salir(ROSA, FOGON)
    await cortarSenal()
    await terminarConHoja()
    await parada('Rotisería El Fogón')
    cleanup()
    vi.setSystemTime(new Date('2027-01-05T09:00:00-03:00'))
    s.fecha = '2027-01-05'
    await apagarYPrender()
    await volverSenal()
    await waitFor(() => expect(s.parada(401)).toBeDefined())
    expect(Date.parse(s.parada(401)!.terminada_at)).toBeLessThan(Date.parse('2027-01-05T00:00:00-03:00'))
  })

  it('6.15 otro usuario en el mismo teléfono no manda ni ve lo del primero, y no se le borra', async () => {
    await salir(ROSA, FOGON)
    await cortarSenal()
    await terminarConHoja()
    await parada('Rotisería El Fogón')
    cleanup()
    // Cierra sesión: se borra lo que la app borra al salir.
    await (await import('../../lib/limpiezaLocal')).limpiarDatosSensiblesLocales('chofer-1')
    telefono().usuario = 'chofer-2'
    s.chofer = 'chofer-2'
    s.encendidos.add('chofer-2')
    await volverSenal()
    await apagarYPrender()
    await screen.findByRole('button', { name: /Preparar salida|Ver todas|Entregu/ })
    await new Promise(r => setTimeout(r, 500))
    expect(s.envios()).toHaveLength(0)
    expect(texto()).not.toMatch(/por enviar/)
    cleanup()
    telefono().usuario = 'chofer-1'
    s.chofer = 'chofer-1'
    await apagarYPrender()
    await waitFor(() => expect(s.parada(401)).toBeDefined())
  })

  it('6.16 una parada de una sucursal no se manda como si fuera de otra', async () => {
    await salir(ROSA, FOGON)
    await cortarSenal()
    await terminarConHoja()
    await parada('Rotisería El Fogón')
    telefono().sucursal = 2
    s.llamadas = []
    await apagarYPrender()
    await volverSenal()
    await waitFor(() => expect(s.llamadas.some(l => l.fn === 'mi_reparto')).toBe(true))
    await new Promise(r => setTimeout(r, 500))
    // O viaja con su sucursal (la 1), o espera a que vuelva a ella; nunca con la de ahora.
    for (const l of s.envios()) expect(l.sucursal).toBe('1')
    telefono().sucursal = 1
    await apagarYPrender()
    await waitFor(() => expect(s.parada(401)).toBeDefined())
    expect(s.terminadas).toHaveLength(1)
  })

  it('6.17 si la oficina apaga la pantalla nueva con paradas sin mandar, igual salen', async () => {
    await salir(ROSA, FOGON)
    await cortarSenal()
    await terminarConHoja()
    await parada('Rotisería El Fogón')
    s.encendidos.clear()
    await apagarYPrender()
    await volverSenal()
    await waitFor(() => expect(s.parada(401)).toBeDefined())
  })

  it('6.18 un cobro que la oficina ya había cargado queda «en revisión», y el teléfono lo dice', async () => {
    await salir(ROSA, FOGON)
    s.pagos.push({ id: 7001, pedidoId: 401, clienteId: 1, forma: 'efectivo', monto: 54000, deLaOficina: true })
    await terminarEnEfectivo()
    await parada('Rotisería El Fogón')
    await tocar(/Ver todas/)
    await waitFor(async () => expect(await enLaLista('Kiosco Rosa')).toHaveTextContent(/En revisión/))
    await tocar(/Kiosco Rosa/)
    await waitFor(() => expect(texto()).toMatch(/no se pierde y no se cuenta dos veces/))
    expect(s.cobradoDe(1)).toBe(0)
  })

  it('6.19 la ruta terminada dice cuántas quedan sin enviar y qué cobros están en la hoja', async () => {
    await salir(ROSA, PABLO)
    await cortarSenal()
    await terminarConHoja()
    await parada('Kiosco Pablo')
    await terminarConHoja()
    await screen.findByRole('heading', { name: 'Ruta terminada' })
    expect(texto()).toMatch(/Quedan 2 sin enviar/)
    expect(texto()).toMatch(/2 cobros están en la hoja/)
    await volverSenal()
    await waitFor(() => expect(texto()).toMatch(/Todo enviado/))
    expect(texto()).toMatch(/2 cobros están en la hoja/)
  })

  it('6.22 cuando la oficina resuelve un cobro que estaba en revisión, el teléfono dice cómo quedó', async () => {
    await salir(ROSA, FOGON, NORA)
    for (const id of [401, 402]) s.pagos.push({ id: 7000 + id, pedidoId: id, clienteId: id - 400, forma: 'efectivo', monto: 1000, deLaOficina: true })
    await terminarEnEfectivo()
    await parada('Rotisería El Fogón')
    await terminarEnEfectivo()
    await parada('Almacén Nora')
    await waitFor(() => expect(s.terminadas).toHaveLength(2))
    s.resolverCobro(401, 'descartar', 'La había cargado yo')
    s.resolverCobro(402, 'aceptar', 'Pagó dos veces')
    await apagarYPrender()
    await tocar(/Ver todas/)
    await tocar(/Kiosco Rosa/)
    await waitFor(() => expect(texto()).toMatch(/La oficina ya lo resolvió: es la misma plata/))
    await tocar('Volver')
    await tocar(/Rotisería El Fogón/)
    await waitFor(() => expect(texto()).toMatch(/La oficina ya lo resolvió: es otra plata/))
  })

  it('6.23 sin señal, el vale blanco y la que ya estaba paga se entregan sin anotar ningún cobro en la hoja', async () => {
    await salir(CLUB, NORTE, ROSA)
    await cortarSenal()
    for (const siguiente of ['Autoservicio Norte', 'Kiosco Rosa']) {
      expect(screen.queryByText(/anoto en la hoja/)).toBeNull()
      await tocar(/Entregué todo/)
      expect(texto()).not.toMatch(/Anotalo en la hoja/)
      await tocar('Terminar parada')
      await parada(siguiente)
    }
    await volverSenal()
    await waitFor(() => expect(s.terminadas).toHaveLength(2))
    expect(s.parada(406)!.cobro.tipo).toBe('nada')
    expect(s.parada(407)!.cobro.tipo).toBe('nada')
  })

  it('6.24 sin señal y rechazó algo: lo que hay que anotar en la hoja es el total ya rebajado', async () => {
    await salir(NORA, ROSA)
    await cortarSenal()
    await tocar('Rechazó o faltó algo')
    await tocar(/Rechazó: uno más de Naranja/)
    await tocar(/anoto en la hoja/)
    expect(texto()).toMatch(/Anotalo en la hoja/)
    expect(texto()).toMatch(plata(48000))
    expect(texto()).not.toMatch(plata(57000))
    await tocar('Terminar parada')
    await parada('Kiosco Rosa')
    await volverSenal()
    await waitFor(() => expect(s.parada(403)).toMatchObject({ no_entregado: [{ pedido_item_id: 4031, cantidad: 1, motivo: 'rechazo' }], cobro: { tipo: 'en_hoja' } }))
  })

  it('6.25 un cambio de mercadería sin señal no se da por hecho: lo dice, y se puede seguir con la próxima', async () => {
    await salir(CANJE, ROSA)
    await cortarSenal()
    expect(texto()).toMatch(/Para marcar el cambio hace falta señal/)
    expect(screen.queryByRole('button', { name: 'Cambio hecho' })).toBeNull()
    await tocar('No se pudo entregar')
    await tocar(/Paso más tarde/)
    await parada('Kiosco Rosa')
    await volverSenal()
    await new Promise(r => setTimeout(r, 300))
    expect(s.envios('completar_cambio_de_parada')).toHaveLength(0)
  })
})

describe('7 · «Me equivoqué»', () => {
  /** Termina la primera en efectivo y entra a verla. */
  async function terminarYVer(cliente = 'Kiosco Rosa'): Promise<void> {
    await terminarEnEfectivo()
    await waitFor(() => expect(texto()).toMatch(/La oficina ya lo tiene/))
    await tocar('Ver o corregir')
    await parada(cliente)
  }
  const pedida = (): Record<string, unknown> => s.envios('pedir_correccion_parada')[0].args

  it('7.01 una parada terminada no se deshace desde el teléfono: sólo se le pide a la oficina', async () => {
    await salir(ROSA, FOGON)
    await terminarYVer()
    expect(screen.queryByRole('button', { name: /Deshacer|Anular|Borrar|Terminar parada/ })).toBeNull()
    await tocar('Me equivoqué')
    expect(texto()).toMatch(/Hasta que lo acepte, no cambia nada/)
    expect(s.envios('pedir_correccion_parada')).toHaveLength(0)
  })

  it('7.02 «Puse mal la plata»: carga cómo fue, le llega a la oficina y la parada queda como estaba', async () => {
    await salir(ROSA, FOGON)
    await terminarYVer()
    await tocar('Me equivoqué')
    await tocar('Puse mal la plata')
    await tocar('Pagó distinto o debe')
    await escribir('En efectivo', '50000')
    await tocar('Queda debiendo')
    await tocar('Seguir')
    await screen.findByRole('heading', { name: 'Cómo fue de verdad' })
    await tocar('Mandar a la oficina')
    await waitFor(() => expect(texto()).toMatch(/Pediste una corrección/))
    expect(pedida()).toMatchObject({
      p_motivo: 'plata', p_parada_id: s.terminadas[0].id,
      p_propuesta: { pedido_id: 401, resultado: 'entregado', cobro: { tipo: 'pago', metodos: [{ forma_pago: 'efectivo', monto: 50000 }] } },
    })
    expect(texto()).toMatch(plata(54000))
    expect(s.cobradoDe(1)).toBe(54000)
  })

  it('7.03 corregir sólo la plata no olvida lo que había rechazado', async () => {
    await salir(NORA, ROSA)
    await tocar('Rechazó o faltó algo')
    await tocar(/Rechazó: uno más de Naranja/)
    await tocar(/me pagó/)
    await tocar('Terminar parada')
    await waitFor(() => expect(texto()).toMatch(/La oficina ya lo tiene/))
    await tocar('Ver o corregir')
    await tocar('Me equivoqué')
    await tocar('Puse mal la plata')
    await tocar(/Me transfirió/)
    expect(texto()).toMatch(plata(48000))
    await tocar('Mandar a la oficina')
    await waitFor(() => expect(s.envios('pedir_correccion_parada')).toHaveLength(1))
    expect(pedida()).toMatchObject({ p_motivo: 'plata', p_propuesta: {
      no_entregado: [{ pedido_item_id: 4031, cantidad: 1, motivo: 'rechazo' }], cobro: { tipo: 'pago', metodos: [{ forma_pago: 'transferencia', monto: 48000 }] },
    } })
  })

  it('7.04 «Puse mal lo que rechazó o faltó» y «No se entregó» mandan cada uno lo suyo', async () => {
    await salir(NORA, ROSA, FOGON)
    await terminarYVer('Almacén Nora')
    await tocar('Me equivoqué')
    await tocar('Puse mal lo que rechazó o faltó')
    await tocar(/Rechazó: uno más de Agua/)
    await tocar(/me pagó/)
    await tocar('Mandar a la oficina')
    await waitFor(() => expect(s.envios('pedir_correccion_parada')).toHaveLength(1))
    expect(pedida()).toMatchObject({ p_motivo: 'mercaderia', p_propuesta: { no_entregado: [{ pedido_item_id: 4032, cantidad: 1, motivo: 'rechazo' }], cobro: { metodos: [{ forma_pago: 'efectivo', monto: 51000 }] } } })
    await tocar('Volver')
    await parada('Kiosco Rosa')
    await terminarYVer()
    await tocar('Me equivoqué')
    await tocar('No se entregó')
    await tocar('Estaba cerrado')
    await tocar('Mandar a la oficina')
    await waitFor(() => expect(s.envios('pedir_correccion_parada')).toHaveLength(2))
    expect(s.envios('pedir_correccion_parada')[1].args).toMatchObject({ p_motivo: 'no_se_entrego', p_propuesta: { pedido_id: 401, resultado: 'no_entregado', motivo: 'cerrado', cobro: { tipo: 'nada' } } })
  })

  it('7.05 «No era esta parada» y «Otra cosa»', async () => {
    await salir(ROSA, FOGON, NORA)
    await terminarYVer()
    await tocar('Me equivoqué')
    await tocar('No era esta parada')
    await waitFor(() => expect(s.envios('pedir_correccion_parada')).toHaveLength(1))
    expect(pedida()).toMatchObject({ p_motivo: 'no_era_esta', p_propuesta: null })
    await tocar('Volver')
    await terminarYVer('Rotisería El Fogón')
    await tocar('Me equivoqué')
    await tocar('Otra cosa')
    await escribir(/Contáselo a la oficina/, 'El vuelto lo di de menos')
    await tocar('Mandar a la oficina')
    await waitFor(() => expect(s.envios('pedir_correccion_parada')).toHaveLength(2))
    expect(s.envios('pedir_correccion_parada')[1].args).toMatchObject({ p_motivo: 'otra', p_nota: 'El vuelto lo di de menos' })
  })

  it('7.06 el teléfono dice si la oficina la aceptó o no, y por qué', async () => {
    await salir(ROSA, FOGON)
    await terminarYVer()
    await tocar('Me equivoqué')
    await tocar('No era esta parada')
    await waitFor(() => expect(texto()).toMatch(/Pediste una corrección/))
    s.terminadas[0].correccion = { ...s.terminadas[0].correccion, estado: 'rechazada', resuelto_motivo: 'El cliente dice que sí' }
    await apagarYPrender()
    await tocar(/Ver todas/)
    await tocar(/Kiosco Rosa/)
    await waitFor(() => expect(texto()).toMatch(/La oficina no aceptó tu corrección/))
    expect(texto()).toMatch(/El cliente dice que sí/)
  })

  it('7.08 después de «No era esta parada», cuando llega de verdad la puede cargar, aunque pague lo mismo que había puesto', async () => {
    await salir(ROSA, FOGON)
    await terminarYVer()
    await tocar('Me equivoqué')
    await tocar('No era esta parada')
    await waitFor(() => expect(s.envios('pedir_correccion_parada')).toHaveLength(1))
    await tocar(/Ahora sí estoy acá/)
    await tocar(/me pagó/)
    await tocar('Mandar a la oficina')
    await waitFor(() => expect(s.envios('pedir_correccion_parada')).toHaveLength(2))
    await waitFor(() => expect(s.terminadas[0].correccion).toMatchObject({ estado: 'pendiente', propuesta: { pedido_id: 401, resultado: 'entregado', cobro: { metodos: [{ forma_pago: 'efectivo', monto: 54000 }] } } }))
    expect(texto()).not.toMatch(/es igual a lo que ya está cargado/)
  })

  it('7.09 si la oficina acepta que no era esa parada, vuelve a estar por hacer y se puede terminar', async () => {
    await salir(ROSA, FOGON)
    await terminarYVer()
    await tocar('Me equivoqué')
    await tocar('No era esta parada')
    await waitFor(() => expect(s.envios('pedir_correccion_parada')).toHaveLength(1))
    s.resolverCorreccion(401, true)
    expect(s.cobradoDe(1)).toBe(0)
    await apagarYPrender()
    await tocar(/Ver todas/)
    await tocar(/Kiosco Rosa/)
    await terminarEnEfectivo()
    await waitFor(() => expect(s.cobradoDe(1)).toBe(54000))
    expect(new Set(claves()).size).toBe(2)
  })

  it('7.10 si la oficina acepta la corrección, el teléfono muestra lo corregido', async () => {
    await salir(ROSA, FOGON)
    await terminarYVer()
    await tocar('Me equivoqué')
    await tocar('Puse mal la plata')
    await tocar(/Me transfirió/)
    await tocar('Mandar a la oficina')
    await waitFor(() => expect(s.envios('pedir_correccion_parada')).toHaveLength(1))
    s.resolverCorreccion(401, true)
    await apagarYPrender()
    await tocar(/Ver todas/)
    await tocar(/Kiosco Rosa/)
    await waitFor(() => expect(texto()).toMatch(/La oficina aceptó tu corrección/))
    expect(texto()).toMatch(/transfirió/i)
    expect(texto()).not.toMatch(/en efectivo/i)
  })

  it('7.07 sin señal también se puede pedir: sale después de la parada, una sola vez', async () => {
    await salir(ROSA, FOGON)
    await cortarSenal()
    await terminarConHoja()
    await tocar('Ver o corregir')
    expect(texto()).toMatch(/Guardado en este teléfono, falta enviar/)
    await tocar('Me equivoqué')
    await tocar('No se entregó')
    await tocar('No había nadie')
    await tocar('Mandar a la oficina')
    expect(texto()).toMatch(/Falta enviar/i)
    await apagarYPrender()
    await volverSenal()
    await waitFor(() => expect(s.envios('pedir_correccion_parada')).toHaveLength(1))
    const orden = s.llamadas.map(l => l.fn).filter(f => f === 'terminar_parada' || f === 'pedir_correccion_parada')
    expect(orden).toEqual(['terminar_parada', 'pedir_correccion_parada'])
    expect(pedida()).toMatchObject({ p_parada_id: s.terminadas[0].id, p_motivo: 'no_se_entrego' })
  })
})
