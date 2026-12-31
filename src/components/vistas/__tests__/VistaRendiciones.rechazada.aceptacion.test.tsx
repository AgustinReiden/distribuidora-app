/**
 * Pruebas de aceptación: la parada que el sistema no aceptó (pedido del dueño del 31/12/2026), en la oficina.
 *
 * En «Para revisar» se ve qué había cargado el chofer y por qué no entró, y un administrador la da por resuelta diciendo por
 * qué. No carga nada: ni la entrega ni el cobro. Son el pedido: no se cambian para que pasen.
 */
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
const VACIO = { fecha: HOY, cobros_para_revisar: [], entregas_sin_aplicar: [], cobros_en_hoja: [], correcciones: [], paradas_rechazadas: [], telefonos: [] }
const NO_ENTRO = {
  id: 71, pedido_id: 401, chofer_id: 'tr-1', chofer_nombre: 'Raúl', cliente_nombre: 'Kiosco Rosa', fecha: HOY, resultado: 'entregado', motivo: null, nota: null, no_entregado: [],
  cobro: { tipo: 'pago', metodos: [{ forma_pago: 'efectivo', monto: 54000 }] }, error: 'El pedido #401 no está en tu reparto', boleta: { estado: 'asignado', total: 54000, debe: 54000 },
}
let pendientes: Record<string, unknown>
let alResolver: { code: string; message: string; details: string; hint: string } | null
const resoluciones = (): unknown[] => rpcMock.mock.calls.filter(c => c[0] === 'resolver_parada_rechazada').map(c => c[1])

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2027-01-04T19:00:00-03:00'))
  olvidarFiltrosRecordados()
  Object.assign(quien, { isAdmin: true, isEncargado: false, isTransportista: false })
  pendientes = { ...VACIO, paradas_rechazadas: [NO_ENTRO] }
  alResolver = null
  rpcMock.mockReset().mockImplementation((fn: string) => {
    if (fn === 'obtener_resumen_rendiciones') return Promise.resolve({ data: [fila()], error: null })
    if (fn === 'vuelta_del_reparto_pendientes') return Promise.resolve({ data: pendientes, error: null })
    if (fn === 'resolver_parada_rechazada') {
      pendientes = VACIO
      return Promise.resolve(alResolver ? { data: null, error: alResolver } : { data: { success: true }, error: null })
    }
    return Promise.resolve({ data: /^(obtener_|conteos_|cajas_)/.test(fn) ? [] : null, error: null })
  })
})
afterEach(() => { vi.useRealTimers() })

const user = userEvent.setup()
async function abrir(): Promise<HTMLElement> {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><VistaRendiciones /></QueryClientProvider>)
  await screen.findAllByText('Raúl', { selector: 'span' })
  return screen.findByRole('region', { name: /Para revisar/ })
}

describe('10 · La parada que el sistema no aceptó', () => {
  it('10.14 dice de quién es, qué había cargado, por qué no entró y que nada de eso está cargado', async () => {
    const b = await abrir()
    expect(b).toHaveTextContent(/Raúl/)
    expect(b).toHaveTextContent(/Kiosco Rosa/)
    expect(b).toHaveTextContent(/54\.000.*en efectivo/)
    expect(b).toHaveTextContent(/no está en tu reparto/)
    expect(b).toHaveTextContent(/no está cargad[oa]/i)
    expect(b).toHaveTextContent(/Para revisar \(1\)/)
  })

  it('10.15 dice cómo está hoy la boleta: sin entregar y debiendo, o ya entregada y paga', async () => {
    pendientes = { ...VACIO, paradas_rechazadas: [NO_ENTRO, { ...NO_ENTRO, id: 72, pedido_id: 402, cliente_nombre: 'Rotisería El Fogón', boleta: { estado: 'entregado', total: 36000, debe: 0 } }] }
    const b = await abrir()
    const renglon = (cliente: RegExp): HTMLElement => within(b).getByText(cliente).closest('li') as HTMLElement
    expect(renglon(/Kiosco Rosa/)).toHaveTextContent(/sin entregar.*debe \$\s?54\.000/i)
    expect(renglon(/Rotisería El Fogón/)).toHaveTextContent(/entregada.*paga/i)
  })

  it('10.16 un administrador la da por resuelta: avisa que no carga nada, pide por qué, y sale de la lista', async () => {
    const b = await abrir()
    await user.click(within(b).getByRole('button', { name: 'Dar por resuelta' }))
    const ventana = await screen.findByRole('dialog')
    expect(ventana).toHaveTextContent(/No se carga nada/)
    expect(within(ventana).getByRole('button', { name: 'Confirmar' })).toBeDisabled()
    await user.type(within(ventana).getByLabelText(/Por qué/), 'La cargué a mano')
    await user.click(within(ventana).getByRole('button', { name: 'Confirmar' }))
    await waitFor(() => expect(resoluciones()).toEqual([{ p_id: 71, p_motivo: 'La cargué a mano' }]))
    await waitFor(() => expect(screen.queryByText(/Kiosco Rosa/)).toBeNull())
  })

  it('10.17 un encargado la ve, pero la resuelve un administrador', async () => {
    Object.assign(quien, { isAdmin: false, isEncargado: true })
    const b = await abrir()
    expect(b).toHaveTextContent(/Kiosco Rosa/)
    expect(b).toHaveTextContent(/administrador/)
    expect(within(b).queryByRole('button', { name: /resuelta/ })).toBeNull()
  })

  it('10.18 si mientras tanto entró, lo dice y no insiste', async () => {
    alResolver = { code: 'P0001', message: 'Esta parada ya entró: volvé a mirar la lista', details: '', hint: 'ya_resuelta' }
    const b = await abrir()
    await user.click(within(b).getByRole('button', { name: 'Dar por resuelta' }))
    const ventana = await screen.findByRole('dialog')
    await user.type(within(ventana).getByLabelText(/Por qué/), 'La cargué a mano')
    await user.click(within(ventana).getByRole('button', { name: 'Confirmar' }))
    await waitFor(() => expect(ventana).toHaveTextContent(/ya entró/))
    expect(within(ventana).getByRole('button', { name: 'Confirmar' })).toBeDisabled()
    expect(resoluciones()).toHaveLength(1)
  })
})
