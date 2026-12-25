/**
 * Tests de `requestIdPersistente` (#1410): la clave de un cobro sobrevive a
 * cerrar el modal y a recargar la app, es de cada usuario, y deja de valer
 * cuando el cobro sale bien o vence.
 *
 * Cada test importa el módulo de cero (`vi.resetModules`): así "recargar la
 * app" es volver a importarlo con el mismo `localStorage`, y lo que quedó en
 * memoria de un test no tapa al siguiente.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

type Modulo = typeof import('./requestIdPersistente')

/** Importa el módulo de cero, con la sesión de `usuario` (como hace `useAuth`). */
async function cargar(usuario: string | null = 'u-ana'): Promise<Modulo> {
  vi.resetModules()
  const m = await import('./requestIdPersistente')
  m.fijarUsuarioRequestIds(usuario)
  return m
}

const T0 = Date.parse('2026-11-04T15:00:00Z')
const HUELLA = 'simple|303|4625|2026-11-04||5000|efectivo|'

beforeEach(() => {
  localStorage.clear()
})

describe('requestIdPersistente', () => {
  it('cerrar y reabrir con la misma huella da el mismo id', async () => {
    const m = await cargar()
    const primero = m.requestIdPersistente(HUELLA, T0)
    expect(m.requestIdPersistente(HUELLA, T0 + 30_000)).toBe(primero)
  })

  it('sobrevive a una recarga de la app', async () => {
    const primero = (await cargar()).requestIdPersistente(HUELLA, T0)
    const trasRecargar = await cargar()
    expect(trasRecargar.requestIdPersistente(HUELLA, T0 + 60_000)).toBe(primero)
  })

  it('una huella distinta da un id nuevo', async () => {
    const m = await cargar()
    const de5000 = m.requestIdPersistente(HUELLA, T0)
    expect(m.requestIdPersistente(HUELLA.replace('5000', '4000'), T0)).not.toBe(de5000)
  })

  it('vencido, da un id nuevo', async () => {
    const m = await cargar()
    const primero = m.requestIdPersistente(HUELLA, T0)
    expect(m.requestIdPersistente(HUELLA, T0 + m.VIGENCIA_REQUEST_ID_MS)).not.toBe(primero)
  })

  it('el plazo corre desde el último intento, no desde el primero', async () => {
    const m = await cargar()
    const v = m.VIGENCIA_REQUEST_ID_MS
    const primero = m.requestIdPersistente(HUELLA, T0)
    m.requestIdPersistente(HUELLA, T0 + v - 1)
    expect(m.requestIdPersistente(HUELLA, T0 + 2 * v - 2)).toBe(primero)
  })

  it('la clave que ya tiene el modal manda sobre lo guardado, y se vuelve a guardar', async () => {
    const m = await cargar()
    const delModal = m.requestIdPersistente(HUELLA, T0)
    // Otra pestaña pisó el mapa (o venció, o el tope la sacó).
    localStorage.clear()
    expect(m.requestIdPersistente(HUELLA, T0 + 1000, delModal)).toBe(delModal)
    expect((await cargar()).requestIdPersistente(HUELLA, T0 + 2000)).toBe(delModal)
  })

  it('después de un cobro que salió bien, el id no se reusa', async () => {
    const m = await cargar()
    const cobrado = m.requestIdPersistente(HUELLA, T0)
    m.olvidarRequestIds([HUELLA], T0)
    expect((await cargar()).requestIdPersistente(HUELLA, T0 + 1000)).not.toBe(cobrado)
  })

  it('olvidar un cobro no toca las huellas de otro', async () => {
    const m = await cargar()
    const otro = m.requestIdPersistente('fifo|303|general', T0)
    m.requestIdPersistente(HUELLA, T0)
    m.olvidarRequestIds([HUELLA], T0)
    expect(m.requestIdPersistente('fifo|303|general', T0)).toBe(otro)
  })

  it('si localStorage tira, cerrar y reabrir sigue dando el mismo id', async () => {
    const getItem = vi.spyOn(localStorage, 'getItem').mockImplementation(() => { throw new Error('SecurityError') })
    const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('QuotaExceededError') })
    try {
      const m = await cargar()
      const primero = m.requestIdPersistente(HUELLA, T0)
      expect(m.requestIdPersistente(HUELLA, T0 + 1000)).toBe(primero)
      m.olvidarRequestIds([HUELLA], T0 + 2000)
      expect(m.requestIdPersistente(HUELLA, T0 + 3000)).not.toBe(primero)
    } finally {
      getItem.mockRestore()
      setItem.mockRestore()
    }
  })

  it('si localStorage trae basura, arranca de cero sin romper', async () => {
    localStorage.setItem('distribuidora:cobro-request-ids:u-ana', '{no es json')
    const m = await cargar()
    expect(m.requestIdPersistente(HUELLA, T0)).toMatch(/^[0-9a-f-]{36}$/)
  })
})

describe('requestIdPersistente — es de cada usuario', () => {
  it('la misma huella con otro usuario en el equipo lleva otra clave', async () => {
    const deAna = (await cargar('u-ana')).requestIdPersistente(HUELLA, T0)
    const deBeto = (await cargar('u-beto')).requestIdPersistente(HUELLA, T0 + 1000)
    expect(deBeto).not.toBe(deAna)
  })

  it('el cobro sin confirmar de un usuario no se le propone a otro', async () => {
    ;(await cargar('u-ana')).guardarCobroSinConfirmar(cobro, T0)
    expect((await cargar('u-beto')).leerCobroSinConfirmar('4625', T0 + 1000)).toBeNull()
    expect((await cargar('u-ana')).leerCobroSinConfirmar('4625', T0 + 1000)).not.toBeNull()
  })

  it('el logout borra lo del que sale y no lo de los demás', async () => {
    const ana = await cargar('u-ana')
    ana.requestIdPersistente(HUELLA, T0)
    ana.guardarCobroSinConfirmar(cobro, T0)
    const deBeto = (await cargar('u-beto')).requestIdPersistente(HUELLA, T0)

    ana.olvidarRequestIdsDe('u-ana')

    const anaOtraVez = await cargar('u-ana')
    expect(anaOtraVez.leerCobroSinConfirmar('4625', T0)).toBeNull()
    expect(localStorage.getItem('distribuidora:cobro-request-ids:u-ana')).toBeNull()
    expect((await cargar('u-beto')).requestIdPersistente(HUELLA, T0)).toBe(deBeto)
  })

  it('sin sesión no guarda nada en el dispositivo', async () => {
    const m = await cargar(null)
    m.requestIdPersistente(HUELLA, T0)
    expect(localStorage.length).toBe(0)
  })
})

const cobro = {
  pedidoId: '4625',
  fechaPago: '2026-11-04',
  observaciones: 'Pago al crear el pedido',
  pagos: [{ formaPago: 'efectivo', monto: 5000 }],
  clientRequestId: '11111111-1111-4111-8111-111111111111',
  pagadoAntes: 1000,
}

describe('cobro sin confirmar', () => {
  it('se lee después de recargar, con su clave', async () => {
    ;(await cargar()).guardarCobroSinConfirmar(cobro, T0)
    expect((await cargar()).leerCobroSinConfirmar('4625', T0 + 60_000)).toEqual(cobro)
  })

  it('vence con el mismo plazo', async () => {
    const m = await cargar()
    m.guardarCobroSinConfirmar(cobro, T0)
    expect(m.leerCobroSinConfirmar('4625', T0 + m.VIGENCIA_REQUEST_ID_MS)).toBeNull()
  })

  it('guarda el monto al centavo, como lo lee el modal', async () => {
    const m = await cargar()
    m.guardarCobroSinConfirmar({ ...cobro, pagos: [{ formaPago: 'efectivo', monto: 1234.505000001 }] }, T0)
    expect(m.leerCobroSinConfirmar('4625', T0)?.pagos[0].monto).toBe(1234.51)
  })

  it('una entrada vieja, sin lo pagado antes, no se propone', async () => {
    const { pagadoAntes: _, ...sinPagado } = cobro
    localStorage.setItem('distribuidora:cobros-sin-confirmar:u-ana', JSON.stringify({
      4625: { id: cobro.clientRequestId, t: T0, cobro: sinPagado },
    }))
    expect((await cargar()).leerCobroSinConfirmar('4625', T0)).toBeNull()
  })

  it('estado: igual que antes no entró; más el cobro entró; otra cosa cambió por otro camino', async () => {
    const m = await cargar()
    expect(m.estadoCobroSinConfirmar(cobro, 1000)).toBe('no_entro')
    expect(m.estadoCobroSinConfirmar(cobro, 6000)).toBe('entro')
    expect(m.estadoCobroSinConfirmar(cobro, 3000)).toBe('cambio')
  })

  it('la huella del cobro sin confirmar es la que arma el modal con esos datos', async () => {
    const m = await cargar()
    expect(m.huellaCobroPedido({ ...cobro, observaciones: '  Pago al crear el pedido ' }))
      .toBe(m.huellaCobroPedido(cobro))
    expect(m.huellaCobroPedido({ ...cobro, pagos: [{ formaPago: 'efectivo', monto: 4999 }] }))
      .not.toBe(m.huellaCobroPedido(cobro))
  })

  it('quién cobró es parte del cobro; «Yo» deja la huella de siempre (las claves ya guardadas valen)', async () => {
    const m = await cargar()
    expect(m.huellaCobroPedido({ ...cobro, cobradoPor: null })).toBe(m.huellaCobroPedido(cobro))
    expect(m.huellaCobroPedido({ ...cobro, cobradoPor: 'raul' })).not.toBe(m.huellaCobroPedido(cobro))
    expect(m.huellaCobroPedido({ ...cobro, cobradoPor: 'raul' })).not.toBe(m.huellaCobroPedido({ ...cobro, cobradoPor: 'beto' }))
  })
})

describe('cobrarRecordandoSinConfirmar', () => {
  const { clientRequestId, ...resto } = cobro
  const intento = { ...resto, clientRequestIds: [clientRequestId, 'otra'] }

  it('sin respuesta del server: queda guardado con la primera clave', async () => {
    const m = await cargar()
    const { ErrorDeSupabase } = await import('./errorDeSupabase')
    const sinRespuesta = new ErrorDeSupabase('Sin conexión: no se pudo confirmar el pago.', {}, true)

    await expect(m.cobrarRecordandoSinConfirmar(intento, () => Promise.reject(sinRespuesta))).rejects.toBe(sinRespuesta)

    expect(m.leerCobroSinConfirmar('4625')?.clientRequestId).toBe(clientRequestId)
  })

  it('un 5xx del gateway también: el server pudo haber seguido', async () => {
    const m = await cargar()
    const { ErrorDeSupabase } = await import('./errorDeSupabase')
    const gateway = new ErrorDeSupabase('Error del servidor (HTTP 502)', { code: 'HTTP_502' }, false)

    await expect(m.cobrarRecordandoSinConfirmar(intento, () => Promise.reject(gateway))).rejects.toBe(gateway)

    expect(m.leerCobroSinConfirmar('4625')).not.toBeNull()
  })

  it('un rechazo del server no se guarda: no entró y no hay nada que reintentar igual', async () => {
    const m = await cargar()
    const { ErrorDeSupabase } = await import('./errorDeSupabase')
    const rechazo = new ErrorDeSupabase('El monto supera lo que falta cobrar', { code: 'P0001' }, false)

    await expect(m.cobrarRecordandoSinConfirmar(intento, () => Promise.reject(rechazo))).rejects.toBe(rechazo)

    expect(m.leerCobroSinConfirmar('4625')).toBeNull()
  })

  // T4 (#1710): de qué caja era es parte de la solicitud. Sin guardarlo, el reintento iba sin
  // p_cobrado_por: el server lo rechazaba (22023, otro contenido) o lo cobraba en otra caja.
  it('guarda de qué caja era el cobro (quién cobró), también «yo» (null)', async () => {
    const m = await cargar()
    const { ErrorDeSupabase } = await import('./errorDeSupabase')
    const sinRespuesta = new ErrorDeSupabase('Sin conexión: no se pudo confirmar el pago.', {}, true)

    await expect(m.cobrarRecordandoSinConfirmar({ ...intento, cobradoPor: 'chofer-a' }, () => Promise.reject(sinRespuesta)))
      .rejects.toBe(sinRespuesta)
    expect(m.leerCobroSinConfirmar('4625')?.cobradoPor).toBe('chofer-a')

    await expect(m.cobrarRecordandoSinConfirmar({ ...intento, cobradoPor: null }, () => Promise.reject(sinRespuesta)))
      .rejects.toBe(sinRespuesta)
    expect(m.leerCobroSinConfirmar('4625')?.cobradoPor).toBeNull()
  })

  it('si sale bien, borra el que había', async () => {
    const m = await cargar()
    m.guardarCobroSinConfirmar(cobro)
    await m.cobrarRecordandoSinConfirmar({ ...resto, clientRequestIds: [clientRequestId] }, () => Promise.resolve('ok'))
    expect(m.leerCobroSinConfirmar('4625')).toBeNull()
  })
})

/**
 * INF-6 (#1563): la clave del alta de un pedido que quedó en duda sobrevive a una
 * recarga, como la del cobro. Sólo mientras está en duda, y por usuario.
 */
describe('la clave del alta en duda', () => {
  const EN_DUDA = { id: 'clave-alta-1', huella: '["pedido",9]', enDuda: true }

  it('sobrevive a una recarga', async () => {
    ;(await cargar()).guardarClaveDeAlta(EN_DUDA, T0)
    const trasRecargar = await cargar()
    expect(trasRecargar.leerClaveDeAlta(T0 + 60_000)).toEqual(EN_DUDA)
  })

  it('una que no está en duda no protege nada: se borra', async () => {
    const m = await cargar()
    m.guardarClaveDeAlta(EN_DUDA, T0)
    m.guardarClaveDeAlta({ ...EN_DUDA, enDuda: false }, T0)
    expect((await cargar()).leerClaveDeAlta(T0)).toBeNull()
    m.guardarClaveDeAlta(EN_DUDA, T0)
    m.guardarClaveDeAlta(null, T0)
    expect((await cargar()).leerClaveDeAlta(T0)).toBeNull()
  })

  it('guarda una por cliente, con su cliente, y cada una conserva su hora (L2, #1603)', async () => {
    const deA = { id: 'clave-A', huella: 'hA', enDuda: true, clienteId: 'A' }
    const deB = { id: 'clave-B', huella: 'hB', enDuda: true, clienteId: 'B' }
    const m = await cargar()
    m.guardarClavesDeAlta([deA], T0)
    m.guardarClavesDeAlta([deB, deA], T0 + 60_000)
    const trasRecargar = await cargar()
    expect(trasRecargar.leerClavesDeAlta(T0 + 60_000)).toEqual([deB, deA])
    // La de A venció a las 24 h de quedar en duda, aunque se volvió a guardar después.
    expect(trasRecargar.leerClavesDeAlta(T0 + m.VIGENCIA_ALTA_EN_DUDA_MS)).toEqual([deB])
  })

  it('lee la clave guardada con el formato de antes (una sola, sin cliente)', async () => {
    localStorage.setItem('distribuidora:alta-en-duda:u-ana', JSON.stringify({ alta: { id: 'vieja', t: T0, huella: 'h' } }))
    expect((await cargar('u-ana')).leerClavesDeAlta(T0)).toEqual([{ id: 'vieja', huella: 'h', enDuda: true }])
  })

  // Punto que dejó la ola 1 (L2 de #1603): una clave vieja sin cliente hacía esperar
  // a las altas de TODOS los clientes hasta vencer (24 h). Su huella dice de quién es.
  it('una clave vieja sin cliente toma el cliente de su huella', async () => {
    const { huellaDeAlta } = await import('./idempotencia')
    const huella = huellaDeAlta({ clienteId: '77', items: [], notas: '' }, [{ productoId: 'p1', cantidad: 2, precioUnitario: 10 }])
    localStorage.setItem('distribuidora:alta-en-duda:u-ana', JSON.stringify({ alta: { id: 'vieja', t: T0, huella } }))

    const [vieja] = (await cargar('u-ana')).leerClavesDeAlta(T0)

    expect(vieja).toEqual({ id: 'vieja', huella, enDuda: true, clienteId: '77' })
    // …y con eso un alta de otro cliente ya no la espera.
    const { pasoDeAlta } = await import('./idempotencia')
    expect(pasoDeAlta(null, 'otra-huella', '78', [vieja]).paso).toBe('enviar')
    expect(pasoDeAlta(null, 'otra-huella', '77', [vieja]).paso).toBe('verificar')
  })

  it('guarda cuándo fue el último intento, y sobrevive a una recarga (M5)', async () => {
    const conIntento = { ...EN_DUDA, clienteId: '9', intentoEn: T0 - 5_000 }
    ;(await cargar()).guardarClaveDeAlta(conIntento, T0)
    expect((await cargar()).leerClaveDeAlta(T0 + 1_000)).toEqual(conIntento)
  })

  it('es del usuario: otro no la ve, y el logout la borra', async () => {
    ;(await cargar('u-ana')).guardarClaveDeAlta(EN_DUDA, T0)
    expect((await cargar('u-beto')).leerClaveDeAlta(T0)).toBeNull()

    const ana = await cargar('u-ana')
    expect(ana.leerClaveDeAlta(T0)).toEqual(EN_DUDA)
    ana.olvidarRequestIdsDe('u-ana')
    expect((await cargar('u-ana')).leerClaveDeAlta(T0)).toBeNull()
  })

  it('vence a las 24 horas', async () => {
    const m = await cargar()
    m.guardarClaveDeAlta(EN_DUDA, T0)
    expect(m.leerClaveDeAlta(T0 + m.VIGENCIA_ALTA_EN_DUDA_MS - 1)).toEqual(EN_DUDA)
    expect(m.leerClaveDeAlta(T0 + m.VIGENCIA_ALTA_EN_DUDA_MS)).toBeNull()
  })
})
