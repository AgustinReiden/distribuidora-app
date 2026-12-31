/**
 * Pruebas de aceptación de la pantalla del chofer (paso 2): lo que ve la oficina en Rendiciones.
 *
 * Dos cosas: «Para revisar» (cobros que no coinciden, correcciones, entregas que no se pudieron marcar, cobros en la
 * hoja y teléfonos) y el cierre de la caja. Todo cierre manda qué correcciones de plata se vieron, aunque no haya ninguna.
 * Son el pedido: no se cambian para que pasen. La ventana de cierre es la de verdad; el servidor, de mentira, rechaza
 * con los mismos códigos que `confirmar_rendicion` de `NNN_chofer_5`.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { cwd } from 'node:process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { rpcMock, avisos, quien } = vi.hoisted(() => ({
  rpcMock: vi.fn(),
  avisos: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
  quien: { isAdmin: true, isEncargado: false, isPreventista: false, isTransportista: false, user: { id: 'u-ana' } },
}))
const conBuilder = vi.hoisted(() => (fn: string, args?: unknown) => {
  const p = rpcMock(fn, args) as Promise<unknown>
  const b: Record<string, unknown> = { then: p.then.bind(p), catch: p.catch.bind(p), finally: p.finally.bind(p) }
  b.abortSignal = () => b
  b.setHeader = () => b
  return b
})
vi.mock('../../../lib/supabase', () => ({ supabase: { rpc: conBuilder }, setSucursalHeader: vi.fn(), getSucursalHeader: () => null }))
vi.mock('../../../hooks/supabase/base', () => ({
  supabase: { rpc: conBuilder, from: () => ({ select: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }) },
  setErrorNotifier: vi.fn(), notifyError: vi.fn(), handleSupabaseError: vi.fn(),
}))
vi.mock('../../../hooks/queries/usePoliticasComercialesQuery', async (original) => ({
  ...await original<Record<string, unknown>>(),
  usePoliticasComercialesQuery: () => ({ politicas: { cierraCajasDesde: null, contarAntesDeVer: false }, isLoading: false, isError: false, refetch: vi.fn() }),
}))
vi.mock('../../../contexts/NotificationContext', () => ({ useNotification: () => avisos }))
vi.mock('../../../contexts/AuthDataContext', () => ({ useAuthData: () => quien }))
vi.mock('../../../hooks/queries', async (original) => ({
  ...await original<Record<string, unknown>>(),
  useTransportistasQuery: () => ({ data: [{ id: 'tr-1', nombre: 'Raúl' }] }),
  useUsuariosQuery: () => ({ data: [] }),
  useClienteQuery: () => ({ data: undefined }),
}))
vi.mock('../../../contexts/SucursalContext', () => ({ useSucursal: () => ({ currentSucursalId: 1, userId: 'u-ana' }) }))
vi.mock('../../../hooks/queries/usePersonalQuery', async (original) => ({ ...await original<Record<string, unknown>>(), useEmpleadosParaElegirQuery: () => ({ data: [] }) }))
vi.mock('../../../hooks/usePropsModalGasto', () => ({
  usePropsModalGasto: () => ({
    rubros: [], vehiculos: [], sucursalActual: { id: 1, nombre: 'Centro' }, sucursalesUsuario: [], sucursalesActivas: [],
    esAdmin: true, usuarioId: 'u-ana', tieneTodasLasSucursales: false, onCrearRubro: undefined,
  }),
}))

import VistaRendiciones from '../VistaRendiciones'
import '../../modals/ModalCerrarRendicion'
import '../../modals/ModalReabrirControl'
import { olvidarFiltrosRecordados } from '../../../hooks/useFiltrosRecordados'

const HOY = '2027-01-04'
const fila = (extra: Record<string, unknown> = {}) => ({
  fecha: HOY, transportista_id: 'tr-1', transportista_nombre: 'Raúl', total_efectivo: 10000, total_transferencia: 0,
  total_cheque: 0, total_cuenta_corriente: 0, total_tarjeta: 0, total_otros: 0, total_adelanto_sueldo: 0, total_general: 10000,
  total_entregas: 10000, total_ctascte: 0, cantidad_pedidos: 1, total_entregado: 10000, total_gastos: 0, cantidad_gastos: 0,
  total_pagos_personal: 0, total_faltantes_empleados: 0, estado: 'pendiente', observaciones: null, controlada: false, controlada_at: null,
  controlada_por_nombre: null, resuelta_at: null, resuelta_por_nombre: null, ...extra,
})
/** Lo que manda el aviso del cierre en DETAIL: los textos ya vienen armados, y el cliente sólo está en el mensaje. */
interface Correccion { id: number; parada_id: number; pedido_id: number; cobro: string; pide: string; cambia_entrega: boolean }
const CLIENTE_DE: Record<number, string> = { 401: 'Kiosco Rosa', 402: 'Rotisería El Fogón' }
const correccion = (id: number, pedido: number): Correccion => ({ id, parada_id: id + 500, pedido_id: pedido, cobro: '$ 54.000,00 en efectivo', pide: '$ 50.000,00 en efectivo', cambia_entrega: false })
const VACIO = { fecha: HOY, cobros_para_revisar: [], entregas_sin_aplicar: [], cobros_en_hoja: [], correcciones: [], telefonos: [] }
const COBRO = {
  id: 61, parada_id: 561, cobrado_por: 'tr-1', cobrado_por_nombre: 'Raúl', cliente_id: 1, cliente_nombre: 'Despensa La Esquina', pedido_ids: [402],
  monto: 36000, metodos: [{ forma_pago: 'transferencia', monto: 36000 }], referencia: null, fecha: HOY, motivos: ['ya_cobrado'], ya_cargado: 36000, diferencia_caja: null, huella: 'h-61',
}
const CORRECCION = {
  id: 31, parada_id: 531, pedido_id: 401, chofer_id: 'tr-1', chofer_nombre: 'Raúl', cliente_id: 1, cliente_nombre: 'Kiosco Rosa', fecha: HOY, pedida_at: '2027-01-04T14:00:00Z',
  motivo: 'plata', nota: null, antes: { resultado: 'entregado', motivo: null, no_entregado: [], cobro: { tipo: 'pago', metodos: [{ forma_pago: 'efectivo', monto: 54000 }] } },
  despues: { resultado: 'entregado', motivo: null, no_entregado: [], cobro: { tipo: 'pago', metodos: [{ forma_pago: 'efectivo', monto: 50000 }] } },
  efectivo_antes: 54000, efectivo_despues: 50000, mueve_plata: true, cobro_como: 'intacto', cargado_despues: 0, huella: 'h-31',
}

let filas: Array<Record<string, unknown>>
let pendientes: Record<string, unknown> | null
/** Qué le falta del reparto a la caja, como lo dice el servidor. */
let falta: string | null
let correcciones: Correccion[]
let alResolver: { code: string; message: string; details: string; hint: string } | null

const llamadas = (fn: string): Array<Record<string, never>> => rpcMock.mock.calls.filter(c => c[0] === fn).map(c => c[1])
const cierres = (): Array<{ vistas: unknown; motivo: unknown; estado: string }> => llamadas('confirmar_rendicion').map((a: Record<string, Record<string, unknown>>) => ({
  vistas: a.p_gastos_rendicion.correcciones_vistas, motivo: a.p_gastos_rendicion.motivo_incompleta, estado: a.p_estado as unknown as string,
}))
const mal = (message: string, hint = '', details = '') => ({ data: null, error: { code: '22023', message, details, hint } })

function confirmar(args: { p_estado: string; p_gastos_rendicion: Record<string, unknown> }): unknown {
  const g = args.p_gastos_rendicion
  if (filas[0].estado === 'pendiente') {
    if (falta && !String(g.motivo_incompleta ?? '').trim()) return mal(`A esta caja le falta: ${falta}. Resolvelo, o escribí por qué la cerrás igual. Si no ves dónde escribirlo, actualizá la app.`)
    const vistas = (g.correcciones_vistas ?? []) as number[]
    if (correcciones.some(c => !vistas.includes(c.id))) {
      const cuales = correcciones.map(c => `en la boleta #${c.pedido_id} de ${CLIENTE_DE[c.pedido_id]} cobró ${c.cobro} y el chofer pide corregirlo a ${c.pide}`).join('; ')
      const cuantas = correcciones.length === 1 ? 'una corrección de plata sin resolver' : `${correcciones.length} correcciones de plata sin resolver`
      return mal(`Esta caja tiene ${cuantas}: ${cuales}. Resolvelo antes de cerrarla, o confirmá que la cerrás igual: para aceptarlo después hay que reabrir la caja. Si no ves dónde confirmarlo, actualizá la app.`, 'correcciones_pendientes', JSON.stringify(correcciones))
    }
  }
  filas = [{ ...filas[0], estado: args.p_estado, controlada: true, controlada_at: '2027-01-04T22:00:00Z', controlada_por_nombre: 'Ana', controlada_por: 'u-ana', efectivo_contado: g.efectivo_contado }]
  return { data: null, error: null }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2027-01-04T19:00:00-03:00'))
  olvidarFiltrosRecordados()
  Object.assign(quien, { isAdmin: true, isEncargado: false, isTransportista: false })
  Object.values(avisos).forEach(f => f.mockReset())
  filas = [fila()]
  pendientes = VACIO
  falta = null
  correcciones = []
  alResolver = null
  rpcMock.mockReset().mockImplementation((fn: string, args: never) => {
    if (fn === 'obtener_resumen_rendiciones') return Promise.resolve({ data: filas, error: null })
    if (fn === 'confirmar_rendicion') return Promise.resolve(confirmar(args))
    if (fn === 'desmarcar_rendicion_controlada') { filas = [fila()]; return Promise.resolve({ data: null, error: null }) }
    if (fn === 'vuelta_del_reparto_pendientes') {
      return Promise.resolve(pendientes ? { data: pendientes, error: null } : { data: null, error: { code: 'PGRST202', message: 'Could not find the function', details: '', hint: '' } })
    }
    if (/^resolver_(cobro_para_revisar|correccion_parada|parada_pendiente)$/.test(fn)) {
      if (alResolver) return Promise.resolve({ data: null, error: alResolver })
      pendientes = VACIO
      return Promise.resolve({ data: { estado: 'ok' }, error: null })
    }
    return Promise.resolve({ data: /^(obtener_|conteos_|cajas_)/.test(fn) ? [] : null, error: null })
  })
})
afterEach(() => { vi.useRealTimers() })

async function abrir(): Promise<void> {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><VistaRendiciones /></QueryClientProvider>)
  await screen.findAllByText('Raúl', { selector: 'span' })
}
const user = userEvent.setup()
const tarjeta = (): HTMLElement => document.querySelector('[data-tarjeta-rendicion]') as HTMLElement
const texto = (): string => document.body.textContent ?? ''
async function abrirCierre(boton = /Cerrar rendición/): Promise<HTMLElement> {
  await user.click(await within(tarjeta()).findByRole('button', { name: boton }))
  return screen.findByRole('dialog')
}
async function contar(monto: string): Promise<void> {
  const c = await screen.findByLabelText(/Efectivo contado/)
  await user.clear(c)
  await user.type(c, monto)
  await user.tab()
}
const boton = (nombre: string | RegExp): Promise<HTMLElement> => screen.findByRole('button', { name: nombre })

describe('8 · Todo cierre manda las correcciones que se vieron', () => {
  it('8.01 cerrar una caja que cuadra', async () => {
    await abrir()
    await abrirCierre()
    await contar('10000')
    await user.click(await boton('Confirmar rendición'))
    await waitFor(() => expect(cierres()).toHaveLength(1))
    expect(cierres()[0]).toMatchObject({ estado: 'confirmada', vistas: [] })
  })

  it('8.02 cerrar con diferencia', async () => {
    await abrir()
    await abrirCierre()
    await contar('9000')
    await user.type(await screen.findByPlaceholderText(/Describí qué hay que revisar/), 'faltan mil')
    await user.click(await boton('Marcar disconformidad'))
    await waitFor(() => expect(cierres()).toHaveLength(1))
    expect(cierres()[0]).toMatchObject({ estado: 'disconformidad', vistas: [] })
  })

  it('8.03 cerrar sin noticias del teléfono: dice qué falta, pide el motivo y recién ahí cierra', async () => {
    falta = '2 paradas sin marcar, 1 parada sin mandar desde el teléfono'
    await abrir()
    const ventana = await abrirCierre()
    await contar('10000')
    await user.click(await boton('Confirmar rendición'))
    await waitFor(() => expect(ventana).toHaveTextContent(/2 paradas sin marcar/))
    expect(ventana).toHaveTextContent(/1 parada sin mandar desde el teléfono/)
    const motivo = await within(ventana).findByLabelText(/Por qué la cerrás igual/)
    expect(await boton('Cerrar igual')).toBeDisabled()
    await user.type(motivo, 'Se le rompió el teléfono')
    await user.click(await boton('Cerrar igual'))
    await waitFor(() => expect(cierres()).toHaveLength(2))
    expect(cierres()[1]).toMatchObject({ estado: 'confirmada', motivo: 'Se le rompió el teléfono', vistas: [] })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('8.04 volver a cerrar una caja que se reabrió', async () => {
    filas = [fila({ estado: 'confirmada', controlada: true, controlada_at: '2027-01-04T21:00:00Z', controlada_por_nombre: 'Ana', controlada_por: 'u-ana', efectivo_contado: 10000 })]
    await abrir()
    await user.click(await within(tarjeta()).findByRole('button', { name: /Reabrir control/ }))
    await user.type(await screen.findByLabelText(/Motivo|Por qué/), 'faltaba un cobro')
    await user.click(await boton('Reabrir'))
    await waitFor(() => expect(llamadas('desmarcar_rendicion_controlada')).toHaveLength(1))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await abrirCierre()
    await contar('10000')
    await user.click(await boton('Confirmar rendición'))
    await waitFor(() => expect(cierres()).toHaveLength(1))
    expect(cierres()[0].vistas).toEqual([])
  })

  it('8.05 corregir lo contado de una disconformidad', async () => {
    filas = [fila({ estado: 'disconformidad', controlada: true, controlada_at: '2027-01-04T21:00:00Z', controlada_por_nombre: 'Ana', observaciones: 'faltan mil', efectivo_contado: 9000 })]
    await abrir()
    await abrirCierre(/Editar cierre/)
    await contar('9500')
    await user.type(await screen.findByLabelText(/Motivo del cambio de lo contado/), 'había 500 más')
    await user.click(await boton('Guardar la corrección'))
    await waitFor(() => expect(cierres()).toHaveLength(1))
    expect(cierres()[0].vistas).toEqual([])
  })

  it('8.06 en toda la app hay un solo lugar que cierra cajas', () => {
    const raiz = join(cwd(), 'src')
    const leer = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(f =>
      f.isDirectory() ? leer(join(dir, f.name)) : /\.tsx?$/.test(f.name) && !/\.test\./.test(f.name) && !dir.endsWith(join('src', 'test')) ? [join(dir, f.name)] : [])
    const quienes = leer(raiz).filter(f => /rpc\(\s*['"`]confirmar_rendicion['"`]/.test(readFileSync(f, 'utf8')))
    expect(quienes).toHaveLength(1)
    expect(readFileSync(quienes[0], 'utf8')).toMatch(/correcciones_vistas/)
  })
})

describe('9 · El aviso de correcciones de plata sin resolver', () => {
  it('9.01 el aviso queda en la ventana, dice de quién es y qué pide, y se puede cerrar igual', async () => {
    correcciones = [correccion(31, 401)]
    await abrir()
    const ventana = await abrirCierre()
    await contar('10000')
    await user.click(await boton('Confirmar rendición'))
    await waitFor(() => expect(ventana).toHaveTextContent(/corrección de plata sin resolver/))
    expect(ventana).toHaveTextContent(/Kiosco Rosa/)
    expect(ventana).toHaveTextContent(/50\.000/)
    expect(filas[0].estado).toBe('pendiente')
    await user.click(await boton('Cerrar igual'))
    await waitFor(() => expect(cierres()).toHaveLength(2))
    expect(cierres()[1].vistas).toEqual([31])
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('9.02 si mientras tanto llega otra, vuelve a avisar', async () => {
    correcciones = [correccion(31, 401)]
    await abrir()
    const ventana = await abrirCierre()
    await contar('10000')
    await user.click(await boton('Confirmar rendición'))
    await waitFor(() => expect(ventana).toHaveTextContent(/Kiosco Rosa/))
    correcciones = [correccion(31, 401), correccion(32, 402)]
    await user.click(await boton('Cerrar igual'))
    await waitFor(() => expect(ventana).toHaveTextContent(/Rotisería El Fogón/))
    expect(filas[0].estado).toBe('pendiente')
    await user.click(await boton('Cerrar igual'))
    await waitFor(() => expect(cierres()).toHaveLength(3))
    expect([...(cierres()[2].vistas as number[])].sort()).toEqual([31, 32])
    await waitFor(() => expect(filas[0].estado).toBe('confirmada'))
  })

  it('9.03 si decide no cerrar, no se cierra nada y lo que contó sigue ahí', async () => {
    correcciones = [correccion(31, 401)]
    await abrir()
    await abrirCierre()
    await contar('10000')
    await user.click(await boton('Confirmar rendición'))
    await user.click(await boton('No cerrar todavía'))
    expect(cierres()).toHaveLength(1)
    expect(filas[0].estado).toBe('pendiente')
    expect(await screen.findByLabelText(/Efectivo contado/)).toHaveValue('10.000')
  })

  it('9.04 si además le falta algo a la caja, pide las dos cosas y manda las dos', async () => {
    falta = '1 cobro en la hoja sin cargar'
    correcciones = [correccion(31, 401)]
    await abrir()
    const ventana = await abrirCierre()
    await contar('10000')
    await user.click(await boton('Confirmar rendición'))
    await user.type(await within(ventana).findByLabelText(/Por qué la cerrás igual/), 'La hoja llega mañana')
    await user.click(await boton('Cerrar igual'))
    await waitFor(() => expect(ventana).toHaveTextContent(/corrección de plata sin resolver/))
    await user.click(await boton('Cerrar igual'))
    await waitFor(() => expect(filas[0].estado).toBe('confirmada'))
    expect(cierres().slice(-1)[0]).toMatchObject({ vistas: [31], motivo: 'La hoja llega mañana' })
  })
})

describe('10 · «Para revisar»', () => {
  const bloque = (): Promise<HTMLElement> => screen.findByRole('region', { name: /Para revisar/ })

  it('10.01 dos cargas de lo mismo: el administrador dice «Es la misma plata», con su porqué', async () => {
    pendientes = { ...VACIO, cobros_para_revisar: [COBRO] }
    await abrir()
    const b = await bloque()
    expect(b).toHaveTextContent(/Despensa La Esquina/)
    expect(b).toHaveTextContent(/36\.000/)
    await user.click(await within(b).findByRole('button', { name: 'Es la misma plata' }))
    expect(llamadas('resolver_cobro_para_revisar')).toHaveLength(0)
    await user.type(await screen.findByLabelText(/Por qué/), 'La cargué yo de la hoja')
    await user.click(await boton('Confirmar'))
    await waitFor(() => expect(llamadas('resolver_cobro_para_revisar')).toEqual([{ p_id: 61, p_decision: 'descartar', p_motivo: 'La cargué yo de la hoja', p_huella: 'h-61' }]))
  })

  it('10.02 «Es otra plata» la hace entrar', async () => {
    pendientes = { ...VACIO, cobros_para_revisar: [COBRO] }
    await abrir()
    await user.click(await within(await bloque()).findByRole('button', { name: 'Es otra plata' }))
    await user.type(await screen.findByLabelText(/Por qué/), 'Pagó dos boletas')
    await user.click(await boton('Confirmar'))
    await waitFor(() => expect(llamadas('resolver_cobro_para_revisar')).toEqual([{ p_id: 61, p_decision: 'aceptar', p_motivo: 'Pagó dos boletas', p_huella: 'h-61' }]))
  })

  it('10.03 el encargado lo ve, pero la plata la decide un administrador', async () => {
    Object.assign(quien, { isAdmin: false, isEncargado: true })
    pendientes = { ...VACIO, cobros_para_revisar: [COBRO], correcciones: [CORRECCION] }
    await abrir()
    const b = await bloque()
    expect(b).toHaveTextContent(/Despensa La Esquina/)
    expect(b).toHaveTextContent(/administrador/)
    expect(within(b).queryByRole('button', { name: /misma plata|otra plata|^Aceptar$/ })).toBeNull()
  })

  it('10.04 una corrección muestra qué había anotado y qué dice que fue, y avisa si baja el efectivo', async () => {
    pendientes = { ...VACIO, correcciones: [CORRECCION] }
    await abrir()
    const b = await bloque()
    expect(b).toHaveTextContent(/54\.000/)
    expect(b).toHaveTextContent(/50\.000/)
    expect(b).toHaveTextContent(/Baja el efectivo: llamá al cliente antes de aceptar/)
    await user.click(await within(b).findByRole('button', { name: 'Aceptar' }))
    await user.click(await boton('Confirmar'))
    await waitFor(() => expect(llamadas('resolver_correccion_parada')).toHaveLength(1))
    expect(llamadas('resolver_correccion_parada')[0]).toMatchObject({ p_correccion_id: 31, p_aceptar: true, p_huella: 'h-31' })
  })

  it('10.05 para no aceptarla hay que escribir por qué: el chofer lo va a leer', async () => {
    pendientes = { ...VACIO, correcciones: [CORRECCION] }
    await abrir()
    await user.click(await within(await bloque()).findByRole('button', { name: 'No aceptar' }))
    expect(await boton('Confirmar')).toBeDisabled()
    await user.type(await screen.findByLabelText(/Por qué/), 'El cliente dice que pagó todo')
    await user.click(await boton('Confirmar'))
    await waitFor(() => expect(llamadas('resolver_correccion_parada')[0]).toMatchObject({ p_correccion_id: 31, p_aceptar: false, p_motivo: 'El cliente dice que pagó todo' }))
  })

  it('10.06 una corrección que no mueve plata también la acepta el encargado', async () => {
    Object.assign(quien, { isAdmin: false, isEncargado: true })
    pendientes = { ...VACIO, correcciones: [{ ...CORRECCION, motivo: 'otra', nota: 'Era en la otra cuadra', despues: CORRECCION.antes, efectivo_despues: 54000, mueve_plata: false }] }
    await abrir()
    const b = await bloque()
    expect(b).toHaveTextContent(/Era en la otra cuadra/)
    expect(b).not.toHaveTextContent(/Baja el efectivo/)
    expect(await within(b).findByRole('button', { name: 'Aceptar' })).toBeEnabled()
  })

  it('10.07 si algo cambió mientras la miraba, no decide: lo dice y la vuelve a leer', async () => {
    pendientes = { ...VACIO, correcciones: [CORRECCION] }
    await abrir()
    await user.click(await within(await bloque()).findByRole('button', { name: 'Aceptar' }))
    alResolver = { code: 'P0001', message: 'Algo cambió desde que la miraste (otro cobro, la boleta o la caja): volvé a mirarla antes de decidir', details: '', hint: 'cambio' }
    const antes = llamadas('vuelta_del_reparto_pendientes').length
    await user.click(await boton('Confirmar'))
    await waitFor(() => expect(texto()).toMatch(/Algo cambió desde que la miraste/))
    await waitFor(() => expect(llamadas('vuelta_del_reparto_pendientes').length).toBeGreaterThan(antes))
  })

  const SIN_APLICAR = { parada_id: 571, pedido_id: 403, chofer_id: 'tr-1', chofer_nombre: 'Raúl', cliente_id: 3, cliente_nombre: 'Almacén Nora', fecha: HOY, resultado: 'entregado', no_entregado: [], motivo: 'renglones', detalle: null, cobro: { estado: 'nada' } }

  it('10.08 una entrega que no se pudo marcar se saca de la lista con un porqué', async () => {
    pendientes = { ...VACIO, entregas_sin_aplicar: [SIN_APLICAR] }
    await abrir()
    const b = await bloque()
    expect(b).toHaveTextContent(/Almacén Nora/)
    await user.click(await within(b).findByRole('button', { name: 'Sacar de la lista' }))
    await user.type(await screen.findByLabelText(/Por qué/), 'La cargué a mano')
    await user.click(await boton('Confirmar'))
    await waitFor(() => expect(llamadas('resolver_parada_pendiente')).toEqual([{ p_parada_id: 571, p_aplicar: false, p_motivo: 'La cargué a mano' }]))
  })

  it('10.12 o se marca la entrega', async () => {
    pendientes = { ...VACIO, entregas_sin_aplicar: [SIN_APLICAR] }
    await abrir()
    await user.click(await within(await bloque()).findByRole('button', { name: 'Marcar la entrega' }))
    await user.click(await boton('Confirmar'))
    await waitFor(() => expect(llamadas('resolver_parada_pendiente')).toHaveLength(1))
    expect(llamadas('resolver_parada_pendiente')[0]).toMatchObject({ p_parada_id: 571, p_aplicar: true })
  })

  it('10.13 «No era esta parada»: dice que se deshace entera, y un administrador la acepta', async () => {
    pendientes = { ...VACIO, correcciones: [{ ...CORRECCION, motivo: 'no_era_esta', despues: null, efectivo_despues: 0 }] }
    await abrir()
    const b = await bloque()
    expect(b).toHaveTextContent(/No era esta parada/)
    expect(b).toHaveTextContent(/54\.000/)
    await user.click(await within(b).findByRole('button', { name: 'Aceptar' }))
    await user.click(await boton('Confirmar'))
    await waitFor(() => expect(llamadas('resolver_correccion_parada')[0]).toMatchObject({ p_correccion_id: 31, p_aceptar: true, p_huella: 'h-31' }))
  })

  it('10.09 dice qué cobros están en la hoja y desde cuándo no hay noticias de cada teléfono', async () => {
    pendientes = {
      ...VACIO, cobros_en_hoja: [{ parada_id: 581, pedido_id: 405, chofer_id: 'tr-1', chofer_nombre: 'Raúl', cliente_id: 5, cliente_nombre: 'Mercadito Luna', fecha: HOY, nota: null }],
      telefonos: [{ chofer_id: 'tr-1', chofer_nombre: 'Raúl', ultimo_contacto: '2027-01-04T17:20:00-03:00', version: 'x', sin_mandar: 2, sin_marcar: 5 }],
    }
    await abrir()
    const b = await bloque()
    expect(b).toHaveTextContent(/Mercadito Luna/)
    expect(b).toHaveTextContent(/hoja/)
    expect(b).toHaveTextContent(/17:20/)
    expect(b).toHaveTextContent(/(^|\D)2 (paradas? )?sin (mandar|enviar)/)
    expect(b).toHaveTextContent(/(^|\D)5 (paradas? )?sin marcar/)
  })

  it('10.10 si el servidor todavía no lo tiene, Rendiciones anda igual', async () => {
    pendientes = null
    await abrir()
    await waitFor(() => expect(llamadas('vuelta_del_reparto_pendientes').length).toBeGreaterThan(0))
    expect(screen.queryByRole('region', { name: /Para revisar/ })).toBeNull()
    expect(tarjeta()).toHaveTextContent(/Raúl/)
  })

  it('10.11 el chofer que entra a «Mis cobros» no ve «Para revisar»', async () => {
    Object.assign(quien, { isAdmin: false, isTransportista: true, user: { id: 'tr-1' } })
    pendientes = { ...VACIO, cobros_para_revisar: [COBRO] }
    await abrir()
    expect(screen.queryByRole('region', { name: /Para revisar/ })).toBeNull()
    expect(llamadas('vuelta_del_reparto_pendientes')).toHaveLength(0)
    quien.user = { id: 'u-ana' }
  })
})
