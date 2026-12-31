/**
 * Pruebas de aceptación de la pantalla del chofer (paso 2): la parada, con señal.
 *
 * Son el pedido: las escribió la sesión antes de programar, el dueño las miró y no se cambian para que pasen.
 * El diseño es el dibujo aprobado el 29/12/2026. El servidor es el de mentira de `servidorDelReparto`.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { CANJE, CLUB, DEUDA_DE_PABLO, ESQUINA, FOGON, LUNA, NORA, NORTE, PABLO, ROSA, ServidorDelReparto, type PedidoFalso } from '../../test/servidorDelReparto'
import { abrirRuta, apagarYPrender, cortarSenal, enLaLista, escribir, parada, plata, prepararTelefono, telefono, terminarEnEfectivo, texto, tocar } from '../../test/telefonoDelChofer'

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

describe('0 · A quién le aparece', () => {
  it('0.01 el chofer al que se la encendieron ve la pantalla nueva', async () => {
    s.pedidos = [ROSA]
    await abrirRuta()
    expect(await screen.findByRole('button', { name: 'Preparar salida' })).toBeVisible()
    expect(screen.queryByText('Mapa de la pantalla de hoy')).toBeNull()
  })

  it('0.02 los demás choferes siguen con la pantalla de hoy', async () => {
    s.encendidos.clear()
    s.pedidos = [ROSA]
    await abrirRuta()
    expect(await screen.findByText('Mapa de la pantalla de hoy')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Preparar salida' })).toBeNull()
  })
})

describe('1 · Antes de salir', () => {
  it('1.01 «Preparar salida» guarda la ruta en el teléfono y lo dice, con la hora y cuántas paradas', async () => {
    s.pedidos = [ROSA, FOGON]
    await abrirRuta()
    await tocar('Preparar salida')
    expect(await screen.findByText(/Ruta lista en este teléfono/)).toBeVisible()
    expect(texto()).toMatch(/10:4\d/)
    expect(texto()).toMatch(/2 paradas/)
  })

  it('1.02 con la ruta preparada, abre sin señal y muestra las paradas enteras', async () => {
    await salir(ROSA, FOGON)
    await cortarSenal()
    await apagarYPrender()
    await parada('Kiosco Rosa')
    expect(texto()).toMatch(/Portón verde, tocar timbre/)
    expect(texto()).toMatch(/Cola 2,25 L/)
  })

  it('1.03 sin señal no se puede preparar: lo dice, y no dice «Ruta lista»', async () => {
    s.pedidos = [ROSA]
    await abrirRuta()
    await screen.findByRole('button', { name: 'Preparar salida' })
    await cortarSenal()
    await tocar('Preparar salida')
    expect(await screen.findByText(/Para preparar la salida hace falta señal/)).toBeVisible()
    await new Promise(r => setTimeout(r, 300))
    expect(texto()).not.toMatch(/Ruta lista/)
    expect(screen.queryByRole('button', { name: 'Ir a la primera parada' })).toBeNull()
  })
})

describe('2 · La parada', () => {
  it('2.01 muestra lo que hace falta en la puerta: dónde, a qué hora, qué se baja y cuánto es', async () => {
    await salir(ROSA, FOGON)
    await parada('Kiosco Rosa')
    for (const t of [/Mitre 732/, /Portón verde, tocar timbre/, /8 a 13 y 17 a 21/, /Cola 2,25 L/, /Agua 1,5 L/, plata(54000), /1 de 2/]) expect(texto()).toMatch(t)
    expect(screen.getByRole('link', { name: 'Cómo llego' })).toHaveAttribute('href', expect.stringMatching(/maps/))
    expect(screen.getByRole('link', { name: 'Llamar' })).toHaveAttribute('href', 'tel:3815550100')
  })

  it('2.02 muestra la nota del pedido, el regalo y lo que debe de antes', async () => {
    s.viejas = [DEUDA_DE_PABLO]
    await salir(NORA, LUNA, PABLO)
    expect(texto()).toMatch(/Entrar por el pasillo del costado/)
    await terminarEnEfectivo()
    await parada('Mercadito Luna')
    expect(texto()).toMatch(/de regalo/)
    await terminarEnEfectivo()
    await parada('Kiosco Pablo')
    expect(texto()).toMatch(/Debe/)
    expect(texto()).toMatch(plata(12000))
  })

  it('2.03 pagó justo en efectivo: dos toques, un solo envío con todo, y pasa sola a la que sigue', async () => {
    await salir(ROSA, FOGON)
    await tocar(/me pagó/)
    await tocar('Terminar parada')
    await parada('Rotisería El Fogón')
    expect(texto()).toMatch(/Kiosco Rosa: listo/)
    await waitFor(() => expect(texto()).toMatch(/La oficina ya lo tiene/))
    expect(s.envios()).toHaveLength(1)
    const e = s.parada(401)!
    expect(e.resultado).toBe('entregado')
    expect(e.no_entregado ?? []).toEqual([])
    expect(e.cobro).toMatchObject({ tipo: 'pago', metodos: [{ forma_pago: 'efectivo', monto: 54000 }] })
    expect(s.cobradoDe(1)).toBe(54000)
  })

  it('2.04 antes de terminar dice «Vas a anotar» y nunca «Cobrado», y todavía no mandó nada', async () => {
    await salir(ROSA, FOGON)
    await tocar(/me pagó/)
    expect(await screen.findByRole('heading', { name: 'Vas a anotar' })).toBeVisible()
    expect(texto()).toMatch(plata(54000))
    expect(texto()).not.toMatch(/cobrado/i)
    expect(s.envios()).toHaveLength(0)
  })

  it('2.05 el dedo que toca dos veces seguidas no termina la parada', async () => {
    await salir(ROSA, FOGON)
    await tocar(/me pagó/)
    // El segundo toque cae en el mismo instante, sobre el botón que apareció en ese lugar.
    await userEvent.click(await screen.findByRole('button', { name: 'Terminar parada' }))
    expect(screen.getByRole('heading', { name: 'Vas a anotar' })).toBeVisible()
    expect(s.envios()).toHaveLength(0)
    await tocar('Terminar parada')
    await parada('Rotisería El Fogón')
    expect(s.envios()).toHaveLength(1)
  })

  it('2.06 «Cambiar algo» vuelve atrás sin mandar nada', async () => {
    await salir(ROSA, FOGON)
    await tocar(/me pagó/)
    await tocar('Cambiar algo')
    await parada('Kiosco Rosa')
    expect(await screen.findByRole('button', { name: /me pagó/ })).toBeVisible()
    expect(s.envios()).toHaveLength(0)
  })

  it('2.07 transfirió: dos toques, y dice «Dice que transfirió» porque nadie vio la plata', async () => {
    await salir(FOGON, NORA)
    await tocar(/Me transfirió/)
    await screen.findByRole('heading', { name: 'Vas a anotar' })
    expect(texto()).toMatch(/Dice que transfirió/)
    await tocar('Terminar parada')
    await parada('Almacén Nora')
    expect(s.parada(402)!.cobro).toMatchObject({ tipo: 'pago', metodos: [{ forma_pago: 'transferencia', monto: 55000 }] })
  })

  it('2.08 rechazó un fardo: el total baja solo y se cobra lo que quedó', async () => {
    await salir(NORA, ROSA)
    await tocar('Rechazó o faltó algo')
    await tocar(/Rechazó: uno más de Naranja/)
    expect(texto()).toMatch(plata(48000))
    await tocar(/me pagó/)
    expect(texto()).toMatch(/Rechazó, vuelve al depósito/)
    await tocar('Terminar parada')
    await parada('Kiosco Rosa')
    const e = s.parada(403)!
    expect(e.no_entregado).toEqual([{ pedido_item_id: 4031, cantidad: 1, motivo: 'rechazo' }])
    expect(e.cobro).toMatchObject({ tipo: 'pago', metodos: [{ forma_pago: 'efectivo', monto: 48000 }] })
  })

  it('2.09 lo que faltó en el camión y lo que estaba roto se anotan distinto de lo que rechazó', async () => {
    await salir(NORA, ROSA)
    await tocar('Rechazó o faltó algo')
    await tocar(/Faltó: uno más de Agua/)
    await tocar(/Rechazó: uno más de Naranja/)
    await tocar('Está roto')
    await tocar(/me pagó/)
    expect(texto()).toMatch(/Faltó en el camión/)
    await tocar('Terminar parada')
    await parada('Kiosco Rosa')
    expect([...(s.parada(403)!.no_entregado ?? [])].sort((a, b) => a.pedido_item_id - b.pedido_item_id)).toEqual([
      { pedido_item_id: 4031, cantidad: 1, motivo: 'roto' }, { pedido_item_id: 4032, cantidad: 1, motivo: 'falto' },
    ])
  })

  it('2.10 no deja anotar más de lo que llevaba', async () => {
    await salir(NORA, ROSA)
    await tocar('Rechazó o faltó algo')
    for (let i = 0; i < 3; i++) await tocar(/Rechazó: uno más de Agua/)
    await tocar(/Faltó: uno más de Agua/)
    expect(texto()).toMatch(/Llevaba 2, quedan 0/)
    await tocar(/me pagó/)
    await tocar('Terminar parada')
    await waitFor(() => expect(s.envios()).toHaveLength(1))
    expect(s.parada(403)!.no_entregado).toEqual([{ pedido_item_id: 4032, cantidad: 2, motivo: 'rechazo' }])
  })

  it('2.11 si pierde el regalo lo dice, y el total queda como estimado hasta que lo confirme la oficina', async () => {
    await salir(LUNA, ROSA)
    await tocar('Rechazó o faltó algo')
    await tocar('Rechazó: uno más de Cola 2,25 L')
    expect(texto()).toMatch(/Se pierde el regalo/)
    expect(texto()).toMatch(/Total estimado/)
    expect(texto()).toMatch(plata(81000))
    expect(texto()).toMatch(/lo confirma la oficina/)
    await tocar(/me pagó/)
    await tocar('Terminar parada')
    await parada('Kiosco Rosa')
    expect(s.parada(405)!.cobro.metodos).toEqual([{ forma_pago: 'efectivo', monto: 81000 }])
    expect(s.parada(405)!.no_entregado).toContainEqual({ pedido_item_id: 4051, cantidad: 1, motivo: 'rechazo' })
  })

  it('2.12 si rechazó todo, no se puede anotar como entregada: lleva a «No se pudo entregar»', async () => {
    await salir(FOGON, ROSA)
    await tocar('Rechazó o faltó algo')
    for (const b of await screen.findAllByRole('button', { name: /Rechazó todo/ })) { vi.advanceTimersByTime(700); await userEvent.click(b) }
    expect(texto()).toMatch(/No dejaste nada/)
    expect(screen.queryByRole('button', { name: /me pagó/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'No se pudo entregar' })).toBeVisible()
  })
})

describe('3 · Pagó distinto', () => {
  it('3.01 pagó una parte: hay que decir qué pasa con el resto, y queda debiendo', async () => {
    await salir(PABLO, ROSA)
    await tocar('Pagó distinto o debe')
    await escribir('En efectivo', '20000')
    expect(texto()).toMatch(/Faltan/)
    expect(texto()).toMatch(plata(12000))
    expect(screen.getByRole('button', { name: 'Seguir' })).toBeDisabled()
    await tocar('Queda debiendo')
    await tocar('Seguir')
    await screen.findByRole('heading', { name: 'Vas a anotar' })
    expect(texto()).toMatch(/Queda debiendo/)
    await tocar('Terminar parada')
    await parada('Kiosco Rosa')
    expect(s.parada(404)!.cobro).toMatchObject({ tipo: 'pago', metodos: [{ forma_pago: 'efectivo', monto: 20000 }] })
  })

  it('3.02 una parte en efectivo y el resto por transferencia', async () => {
    await salir(PABLO, ROSA)
    await tocar('Pagó distinto o debe')
    await escribir('En efectivo', '20000')
    await tocar('Transferencia')
    await tocar('Seguir')
    await tocar('Terminar parada')
    await parada('Kiosco Rosa')
    const m = [...s.parada(404)!.cobro.metodos!].sort((a, b) => a.forma_pago.localeCompare(b.forma_pago))
    expect(m).toEqual([{ forma_pago: 'efectivo', monto: 20000 }, { forma_pago: 'transferencia', monto: 12000 }])
  })

  it('3.03 no pagó nada: se anota que queda debiendo, no como un cobro de cero', async () => {
    await salir(PABLO, ROSA)
    await tocar('Pagó distinto o debe')
    await tocar('Queda debiendo')
    await tocar('Seguir')
    await tocar('Terminar parada')
    await parada('Kiosco Rosa')
    expect(s.parada(404)!.cobro).toMatchObject({ tipo: 'queda_debiendo' })
    expect(s.parada(404)!.cobro.metodos ?? []).toEqual([])
  })

  it('3.04 pagó de más y debía de antes: avisa cuánto va a lo viejo', async () => {
    s.viejas = [DEUDA_DE_PABLO]
    await salir(PABLO, ROSA)
    await tocar('Pagó distinto o debe')
    await escribir('En efectivo', '40000')
    expect(texto()).toMatch(plata(8000))
    expect(texto()).toMatch(/debía de antes/)
    await tocar('Seguir')
    await tocar('Terminar parada')
    await parada('Kiosco Rosa')
    expect(s.parada(404)!.cobro.metodos).toEqual([{ forma_pago: 'efectivo', monto: 40000 }])
  })

  it('3.05 pagó más de lo que debe en total: dice cuánto le queda a favor', async () => {
    s.viejas = [DEUDA_DE_PABLO]
    await salir(PABLO, ROSA)
    await tocar('Pagó distinto o debe')
    await escribir('En efectivo', '50000')
    expect(texto()).toMatch(plata(6000))
    expect(texto()).toMatch(/a favor/)
  })

  it('3.06 una diferencia chica en efectivo va como redondeo, no como deuda', async () => {
    await salir(PABLO, ROSA)
    await tocar('Pagó distinto o debe')
    await escribir('En efectivo', '31950')
    expect(texto()).toMatch(plata(50))
    expect(texto()).toMatch(/redondeo/)
    await tocar('Seguir')
    await tocar('Terminar parada')
    await parada('Kiosco Rosa')
    expect(s.parada(404)!.cobro.metodos).toEqual([{ forma_pago: 'efectivo', monto: 31950 }])
  })

  it('3.10 hasta cuánto se redondea lo dice la sucursal: con cero, los $ 50 quedan debiendo', async () => {
    s.margen = 0
    await salir(PABLO, ROSA)
    await tocar('Pagó distinto o debe')
    await escribir('En efectivo', '31950')
    expect(texto()).not.toMatch(/redondeo/)
    expect(screen.getByRole('button', { name: 'Seguir' })).toBeDisabled()
    await tocar('Queda debiendo')
    await tocar('Seguir')
    await screen.findByRole('heading', { name: 'Vas a anotar' })
    expect(texto()).toMatch(/Queda debiendo/)
    expect(texto()).toMatch(plata(50))
  })

  it('3.07 si la boleta ya tenía una parte pagada, cobra sólo lo que falta', async () => {
    await salir(ESQUINA, ROSA)
    expect(await screen.findByRole('button', { name: /me pagó/ })).toHaveTextContent(plata(26000))
    await terminarEnEfectivo()
    await parada('Kiosco Rosa')
    expect(s.parada(408)!.cobro.metodos).toEqual([{ forma_pago: 'efectivo', monto: 26000 }])
  })

  it('3.08 el vale blanco no se cobra y no ofrece formas de pago; si falta la ubicación, lo avisa', async () => {
    await salir(CLUB, ROSA)
    await parada('Club San Juan')
    expect(texto()).toMatch(/Vale blanco/)
    expect(texto()).toMatch(/No tiene la ubicación guardada/)
    expect(screen.queryByRole('link', { name: 'Cómo llego' })).toBeNull()
    expect(screen.queryByRole('button', { name: /me pagó|transfirió|Pagó distinto/ })).toBeNull()
    await tocar(/Entregué todo/)
    await tocar('Terminar parada')
    await parada('Kiosco Rosa')
    expect(s.parada(406)!.cobro).toMatchObject({ tipo: 'nada' })
  })

  it('3.09 la boleta que ya estaba paga no se cobra otra vez', async () => {
    await salir(NORTE, ROSA)
    await parada('Autoservicio Norte')
    expect(texto()).toMatch(/Ya está paga/)
    expect(screen.queryByRole('button', { name: /me pagó|transfirió|Pagó distinto/ })).toBeNull()
    await tocar(/Entregué todo/)
    await tocar('Terminar parada')
    await parada('Kiosco Rosa')
    expect(s.parada(407)!.cobro).toMatchObject({ tipo: 'nada' })
    expect(s.cobradoDe(7)).toBe(0)
  })
})

describe('4 · No se pudo', () => {
  it('4.01 estaba cerrado: tres toques, queda el motivo y pasa a la que sigue', async () => {
    await salir(ROSA, FOGON)
    await tocar('No se pudo entregar')
    await tocar('Estaba cerrado')
    expect(texto()).toMatch(/Va de nuevo mañana/)
    await tocar('Terminar parada')
    await parada('Rotisería El Fogón')
    expect(texto()).toMatch(/Kiosco Rosa: no se entregó/)
    expect(s.parada(401)).toMatchObject({ resultado: 'no_entregado', motivo: 'cerrado', cobro: { tipo: 'nada' } })
  })

  it('4.02 «Otro» pide contar qué pasó', async () => {
    await salir(ROSA, FOGON)
    await tocar('No se pudo entregar')
    await tocar('Otro')
    await tocar('Seguir')
    expect(texto()).toMatch(/Escribí qué pasó/)
    await escribir(/Contalo en pocas palabras/, 'Se mudó a la vuelta')
    await tocar('Seguir')
    await tocar('Terminar parada')
    await parada('Rotisería El Fogón')
    expect(s.parada(401)).toMatchObject({ resultado: 'no_entregado', motivo: 'otro', nota: 'Se mudó a la vuelta' })
  })

  it('4.03 «Paso más tarde» la deja pendiente, no manda nada y la vuelve a mostrar al final', async () => {
    await salir(ROSA, FOGON)
    await tocar('No se pudo entregar')
    await tocar(/Paso más tarde/)
    await parada('Rotisería El Fogón')
    expect(s.envios()).toHaveLength(0)
    await terminarEnEfectivo()
    await parada('Kiosco Rosa')
  })
})

describe('5 · La ruta entera', () => {
  it('5.01 «Todas las paradas» dice cómo quedó cada una y deja entrar a cualquiera', async () => {
    await salir(ROSA, FOGON, NORA)
    await terminarEnEfectivo()
    await parada('Rotisería El Fogón')
    await tocar(/Ver todas/)
    const rosa = await enLaLista('Kiosco Rosa')
    expect(rosa).toHaveTextContent(plata(54000))
    expect(rosa).toHaveTextContent(/en efectivo/)
    await tocar(/Almacén Nora/)
    await parada('Almacén Nora')
  })

  it('5.02 al terminar la ruta dice cuántas entregó, qué vuelve al depósito y que la plata se cuenta en la oficina', async () => {
    await salir(ROSA, FOGON)
    await tocar('Rechazó o faltó algo')
    await tocar(/Rechazó: uno más de Agua/)
    await tocar(/me pagó/)
    await tocar('Terminar parada')
    await parada('Rotisería El Fogón')
    await tocar('No se pudo entregar')
    await tocar('Estaba cerrado')
    await tocar('Terminar parada')
    await screen.findByRole('heading', { name: 'Ruta terminada' })
    expect(texto()).toMatch(/1 entregada/)
    expect(texto()).toMatch(/1 sin entregar/)
    await waitFor(() => expect(texto()).toMatch(/Todo enviado/))
    const lista = screen.getByRole('list', { name: /Vuelve al depósito/ })
    expect(within(lista).getAllByRole('listitem').map(l => l.textContent)).toEqual(expect.arrayContaining([
      expect.stringMatching(/1.*Agua 1,5 L/), expect.stringMatching(/5.*Cola 2,25 L/), expect.stringMatching(/2.*Soda 2 L/),
    ]))
    expect(texto()).toMatch(/Llevá la plata a la oficina: ahí se cuenta/)
  })

  it('5.03 en ningún momento muestra el total que tiene que entregar', async () => {
    await salir(ROSA, FOGON)
    await terminarEnEfectivo()
    await parada('Rotisería El Fogón')
    expect(texto()).not.toMatch(/por cobrar|rendís|tenés que entregar/i)
    await terminarEnEfectivo()
    await screen.findByRole('heading', { name: 'Ruta terminada' })
    // 54.000 + 55.000
    expect(texto()).not.toMatch(plata(109000))
  })

  it('5.04 un cambio de mercadería se completa desde la misma pantalla', async () => {
    await salir(CANJE, ROSA)
    await parada('Maxikiosco Centro')
    expect(texto()).toMatch(/Retirá/)
    expect(texto()).toMatch(/Dejá/)
    expect(screen.queryByRole('button', { name: /me pagó|transfirió|Pagó distinto/ })).toBeNull()
    await tocar('Cambio hecho')
    await tocar('Terminar parada')
    await parada('Kiosco Rosa')
    expect(s.envios('completar_cambio_de_parada')).toHaveLength(1)
    expect(s.envios('completar_cambio_de_parada')[0].args).toMatchObject({ p_pedido_id: 409, p_transportista_id: 'chofer-1', p_fecha: '2027-01-04' })
    expect(s.envios()).toHaveLength(0)
  })

  it('5.05 una parada que la oficina canceló no se puede entregar: lo dice', async () => {
    await salir({ ...ROSA, estado: 'cancelado' }, FOGON)
    await parada('Rotisería El Fogón')
    await tocar(/Ver todas/)
    expect(await enLaLista('Kiosco Rosa')).toHaveTextContent(/La oficina la canceló/)
  })

  it('5.06 si la canceló cuando ya había salido, la termina igual y el teléfono dice que la oficina la tiene que revisar', async () => {
    await salir(ROSA, FOGON)
    s.pedidos[0].estado = 'cancelado'
    await terminarEnEfectivo()
    await parada('Rotisería El Fogón')
    await tocar(/Ver todas/)
    await waitFor(async () => expect(await enLaLista('Kiosco Rosa')).toHaveTextContent(/La tiene que revisar la oficina/))
  })
})

