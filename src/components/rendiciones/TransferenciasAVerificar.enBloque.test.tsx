/**
 * Transferencias a verificar: marcar varias juntas, buscar y filtrar, que la lista no se mueva al marcar y deshacer un «Entró».
 *
 * Decisión del dueño del 22/12: un «Entró» lo deshace sólo un admin, con motivo, y vuelve a «a verificar» sin mover plata.
 *
 * El server de mentira guarda el estado y ordena como el de verdad: primero las pendientes; las ya marcadas, al final y sólo con
 * «Ver también las ya marcadas». Los avisos son los de verdad (`NotificationProvider`), porque el «Deshacer» sale en uno.
 * Que nada quede bajo el dedo se mira acá por el orden y los botones; el lugar en píxeles, en el navegador.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { rpcMock } = vi.hoisted(() => ({ rpcMock: vi.fn() }))
vi.mock('../../hooks/supabase/base', () => ({ supabase: { rpc: rpcMock } }))
vi.mock('../../contexts/SucursalContext', () => ({ useSucursal: () => ({ currentSucursalId: 1 }) }))

import { NotificationProvider } from '../../contexts/NotificationContext'
import TransferenciasAVerificar from './TransferenciasAVerificar'

interface Fila {
  id: number
  fecha: string
  monto: number
  pedidos: number[]
  referencia: string | null
  estado: 'a_verificar' | 'entro' | 'no_entro'
  decision: 'cliente' | 'chofer' | null
  decision_revertida: 'cliente' | 'chofer' | null
  cliente_nombre: string
  cobrado_por_nombre: string
  cobrado_por_mi: boolean
  marcada_por_nombre: string | null
  entro_deshecho_motivo: string | null
  entro_deshecho_por_nombre: string | null
}

const fila = (f: Partial<Fila> & Pick<Fila, 'id' | 'cliente_nombre' | 'monto'>): Fila => ({
  fecha: '2026-12-10', pedidos: [100 + f.id], referencia: null, estado: 'a_verificar', decision: null, decision_revertida: null,
  cobrado_por_nombre: 'Chofer Uno', cobrado_por_mi: false, marcada_por_nombre: null, entro_deshecho_motivo: null,
  entro_deshecho_por_nombre: null, ...f,
})

let filas: Fila[] = []
const NORTE = 'Almacén Norte'
const SUR = 'Kiosco Sur'
const ESTE = 'Despensa Este'

const pendiente = (f: Fila) => f.estado === 'a_verificar' || (f.estado === 'no_entro' && f.decision === null)

/** Lo que contesta el server, con los nombres de sus parámetros. */
async function servidor(fn: string, args: Record<string, unknown>) {
  if (fn === 'transferencias_a_verificar') {
    const visibles = [...filas.filter(pendiente), ...(args.p_todas ? filas.filter(f => !pendiente(f)) : [])]
    return {
      data: { dias_aviso: 3, vencidas: 0, items: visibles.map(f => ({ ...f, dias: 1, vencida: false, monto_vivo: f.monto, observacion: null })) },
      error: null,
    }
  }
  if (fn === 'marcar_transferencia') {
    filas = filas.map(f => (f.id === args.p_id ? { ...f, estado: args.p_resultado as Fila['estado'], marcada_por_nombre: 'Oficina' } : f))
    return { data: { id: args.p_id, estado: args.p_resultado }, error: null }
  }
  if (fn === 'marcar_transferencias_entro') {
    const ids = args.p_ids as number[]
    filas = filas.map(f => (ids.includes(f.id) ? { ...f, estado: 'entro' as const, marcada_por_nombre: 'Oficina' } : f))
    return { data: { marcadas: ids, ya_estaban: [], no_marcadas: [] }, error: null }
  }
  if (fn === 'deshacer_entro_transferencia') {
    filas = filas.map(f => (f.id === args.p_id
      ? { ...f, estado: 'a_verificar' as const, marcada_por_nombre: null, entro_deshecho_motivo: String(args.p_motivo), entro_deshecho_por_nombre: 'Admin Uno' }
      : f))
    return { data: { id: args.p_id, estado: 'a_verificar' }, error: null }
  }
  return { data: null, error: { message: `sin preparar: ${fn}` } }
}

const llamadas = (fn: string): Array<Record<string, unknown>> =>
  rpcMock.mock.calls.filter(c => c[0] === fn).map(c => c[1] as Record<string, unknown>)

async function abrir(esAdmin = false) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <NotificationProvider><TransferenciasAVerificar esAdmin={esAdmin} /></NotificationProvider>
    </QueryClientProvider>,
  )
  fireEvent.click(await screen.findByRole('button', { name: /^Transferencias a verificar \(/ }))
  await screen.findByText(new RegExp(`^${filas[0].cliente_nombre} · cobró`))
}

const seccion = () => screen.getByRole('region', { name: 'Transferencias a verificar' })
/** Los clientes que se ven en la lista, de arriba abajo. */
const enPantalla = (): string[] =>
  within(seccion()).queryAllByText(/ · cobró /).map(p => (p.textContent ?? '').split(' · cobró ')[0])
/** El renglón entero de un cliente: lo más grande que lo contiene sólo a él. */
function renglon(cliente: string): HTMLElement {
  let el = within(seccion()).getByText(new RegExp(`^${cliente} · cobró`))
  while (el.parentElement && within(el.parentElement).getAllByText(/ · cobró /).length === 1) el = el.parentElement
  return el
}
const tilde = (cliente: string) => screen.getByRole('checkbox', { name: new RegExp(cliente) })
const marcarN = (n: number) => screen.getByRole('button', { name: new RegExp(`^Marcar ${n} como «?Entró»?$`) })
const pendientesEnTitulo = (n: number) => screen.findByRole('button', { name: `Transferencias a verificar (${n})` })
const avisos = () => screen.findByRole('region', { name: 'Avisos' })

function elegirCobrador(nombre: string) {
  const campo = screen.getByRole('combobox', { name: /cobró/i })
  if (campo instanceof HTMLSelectElement) {
    const opcion = within(campo).getByRole<HTMLOptionElement>('option', { name: nombre })
    fireEvent.change(campo, { target: { value: opcion.value } })
    return
  }
  fireEvent.focus(campo)
  fireEvent.click(campo)
  fireEvent.click(screen.getByRole('option', { name: nombre }))
}

beforeEach(() => {
  filas = [
    fila({ id: 7, cliente_nombre: NORTE, monto: 20000, referencia: 'OP-555', fecha: '2026-12-08' }),
    fila({ id: 8, cliente_nombre: SUR, monto: 30000, cobrado_por_nombre: 'Chofer Dos', fecha: '2026-12-10' }),
    fila({ id: 9, cliente_nombre: ESTE, monto: 1500, fecha: '2026-12-12' }),
  ]
  rpcMock.mockReset()
  rpcMock.mockImplementation(servidor)
})

describe('Transferencias a verificar · marcar varias juntas', () => {
  it('BP1 · si tildo dos, dice cuántas elegí y cuánto suman, y si destildo una, baja', async () => {
    await abrir()
    fireEvent.click(tilde(NORTE))
    fireEvent.click(tilde(SUR))
    expect(seccion()).toHaveTextContent(/2 elegidas · \D*50\.000,00/)
    fireEvent.click(tilde(SUR))
    expect(seccion()).toHaveTextContent(/1 elegida · \D*20\.000,00/)
  })

  it('BP2 · «Marcar 2 como Entró» hace una sola llamada al servidor con las dos, y ninguna de a una', async () => {
    await abrir()
    fireEvent.click(tilde(NORTE))
    fireEvent.click(tilde(ESTE))
    fireEvent.click(marcarN(2))
    await pendientesEnTitulo(1)
    expect(llamadas('marcar_transferencias_entro')).toHaveLength(1)
    expect([...(llamadas('marcar_transferencias_entro')[0].p_ids as number[])].sort()).toEqual([7, 9])
    expect(llamadas('marcar_transferencia')).toHaveLength(0)
    expect(within(await avisos()).getByRole('status')).toHaveTextContent(/2 transferencias/)
    expect(seccion()).not.toHaveTextContent(/elegida/)
  })

  it('BP3 · si toco dos veces seguidas el botón, se manda una sola vez', async () => {
    let soltar: () => void = () => {}
    rpcMock.mockImplementation(async (fn: string, args: Record<string, unknown>) => {
      if (fn === 'marcar_transferencias_entro') await new Promise<void>(r => { soltar = r })
      return servidor(fn, args)
    })
    await abrir()
    fireEvent.click(tilde(NORTE))
    fireEvent.click(tilde(SUR))
    const boton = marcarN(2)
    fireEvent.click(boton)
    fireEvent.click(boton)
    await waitFor(() => expect(boton).toBeDisabled())
    fireEvent.click(boton)
    expect(llamadas('marcar_transferencias_entro')).toHaveLength(1)
    soltar()
    await pendientesEnTitulo(1)
  })

  it('BP4 · un encargado no puede tildar lo que cobró él, ni una «No entró» que espera al admin', async () => {
    filas[1] = { ...filas[1], cobrado_por_mi: true }
    filas[2] = { ...filas[2], estado: 'no_entro' }
    await abrir()
    expect(tilde(NORTE)).toBeEnabled()
    for (const cliente of [SUR, ESTE]) {
      expect(within(renglon(cliente)).queryByRole('checkbox')).toBeNull()
    }
  })

  it('BP5 · «Elegir todas» tilda sólo las que se ven y se pueden marcar', async () => {
    filas[1] = { ...filas[1], cobrado_por_mi: true }
    await abrir()
    fireEvent.click(screen.getByRole('checkbox', { name: /Elegir todas/ }))
    expect(seccion()).toHaveTextContent(/2 elegidas · \D*21\.500,00/)
    fireEvent.click(screen.getByRole('checkbox', { name: /Elegir todas/ }))
    fireEvent.change(screen.getByRole('searchbox', { name: /Buscar/ }), { target: { value: 'norte' } })
    fireEvent.click(screen.getByRole('checkbox', { name: /Elegir todas/ }))
    expect(seccion()).toHaveTextContent(/1 elegida · \D*20\.000,00/)
  })

  it('BP6 · si el servidor no pudo marcar alguna, dice cuántas marcó, cuál no y por qué', async () => {
    rpcMock.mockImplementation(async (fn: string, args: Record<string, unknown>) => {
      if (fn !== 'marcar_transferencias_entro') return servidor(fn, args)
      await servidor(fn, { p_ids: [7] })
      return { data: { marcadas: [7], ya_estaban: [], no_marcadas: [{ id: 8, motivo: 'La pusieron en «No entró»' }] }, error: null }
    })
    await abrir()
    fireEvent.click(tilde(NORTE))
    fireEvent.click(tilde(SUR))
    fireEvent.click(marcarN(2))
    await pendientesEnTitulo(2)
    await waitFor(() => expect(document.body).toHaveTextContent(/La pusieron en «No entró»/))
    const dicho = document.body.textContent ?? ''
    expect(dicho).toMatch(/1 transferencia/)
    expect(dicho).toMatch(new RegExp(`${SUR}[^·]{0,40}La pusieron en «No entró»`))
  })

  it('BP7 · si se corta la conexión, lo dice y lo tildado queda tildado', async () => {
    rpcMock.mockImplementation(async (fn: string, args: Record<string, unknown>) => (fn === 'marcar_transferencias_entro'
      ? { data: null, error: { message: 'TypeError: Failed to fetch', details: '', hint: '', code: '' } }
      : servidor(fn, args)))
    await abrir()
    fireEvent.click(tilde(NORTE))
    fireEvent.click(tilde(SUR))
    fireEvent.click(marcarN(2))
    expect(within(await avisos()).getByRole('alert')).toHaveTextContent(/Sin conexión/)
    expect(tilde(NORTE)).toBeChecked()
    expect(tilde(SUR)).toBeChecked()
    expect(marcarN(2)).toBeEnabled()
  })
})

describe('Transferencias a verificar · buscar y filtrar', () => {
  it.each([
    ['el cliente sin tilde', 'almacen', NORTE],
    ['el monto', '30000', SUR],
    ['el monto con punto', '30.000', SUR],
    ['el número de boleta', '109', ESTE],
    ['la referencia', 'op-555', NORTE],
  ])('BU1 · si busco por %s («%s»), queda sólo ésa', async (_que, consulta, cliente) => {
    await abrir()
    fireEvent.change(screen.getByRole('searchbox', { name: /Buscar/ }), { target: { value: consulta } })
    expect(enPantalla()).toEqual([cliente])
  })

  it('BU2 · si elijo quién cobró, quedan sólo las de esa persona', async () => {
    await abrir()
    elegirCobrador('Chofer Uno')
    expect(enPantalla()).toEqual([NORTE, ESTE])
  })

  it('BU3 · si pongo desde y hasta, quedan sólo las de esas fechas, con los dos días incluidos', async () => {
    await abrir()
    fireEvent.change(screen.getByLabelText(/Desde/), { target: { value: '2026-12-10' } })
    expect(enPantalla()).toEqual([SUR, ESTE])
    fireEvent.change(screen.getByLabelText(/Hasta/), { target: { value: '2026-12-10' } })
    expect(enPantalla()).toEqual([SUR])
  })

  it('BU4 · lo tildado sigue tildado al buscar otra cosa, y avisa cuántas no se ven', async () => {
    await abrir()
    fireEvent.click(tilde(NORTE))
    fireEvent.change(screen.getByRole('searchbox', { name: /Buscar/ }), { target: { value: 'sur' } })
    fireEvent.click(tilde(SUR))
    expect(seccion()).toHaveTextContent(/2 elegidas · \D*50\.000,00/)
    expect(seccion()).toHaveTextContent(/1 no se ve con este filtro/)
    fireEvent.click(marcarN(2))
    await waitFor(() => expect([...(llamadas('marcar_transferencias_entro')[0].p_ids as number[])].sort()).toEqual([7, 8]))
  })

  it('BU5 · si nada coincide, lo dice y no parece que no haya transferencias', async () => {
    await abrir()
    fireEvent.change(screen.getByRole('searchbox', { name: /Buscar/ }), { target: { value: 'zzz' } })
    expect(enPantalla()).toEqual([])
    expect(seccion()).toHaveTextContent(/Ninguna coincide/)
    expect(seccion()).not.toHaveTextContent(/No hay transferencias para verificar/)
  })
})

describe('Transferencias a verificar · la lista no se mueve al marcar', () => {
  it('QU1 · la que marco «Entró» queda en su lugar, dicha como «Entró», con su botón apagado', async () => {
    await abrir()
    fireEvent.click(within(renglon(NORTE)).getByRole('button', { name: 'Entró' }))
    await pendientesEnTitulo(2)
    expect(enPantalla()).toEqual([NORTE, SUR, ESTE])
    expect(within(renglon(NORTE)).getByText(/^Entró · /)).toBeInTheDocument()
    expect(within(renglon(NORTE)).getByRole('button', { name: 'Entró' })).toBeDisabled()
    expect(within(renglon(SUR)).getByRole('button', { name: 'Entró' })).toBeEnabled()
  })

  it('QU2 · viendo también las ya marcadas, tampoco se va al final', async () => {
    await abrir()
    fireEvent.click(screen.getByRole('checkbox', { name: /Ver también las ya marcadas/ }))
    await waitFor(() => expect(llamadas('transferencias_a_verificar').some(a => a.p_todas === true)).toBe(true))
    await screen.findByText(new RegExp(`^${NORTE} · cobró`))
    fireEvent.click(within(renglon(NORTE)).getByRole('button', { name: 'Entró' }))
    await pendientesEnTitulo(2)
    expect(enPantalla()).toEqual([NORTE, SUR, ESTE])
  })

  it('QU3 · las que marco juntas también quedan en su lugar', async () => {
    await abrir()
    fireEvent.click(tilde(NORTE))
    fireEvent.click(tilde(SUR))
    fireEvent.click(marcarN(2))
    await pendientesEnTitulo(1)
    expect(enPantalla()).toEqual([NORTE, SUR, ESTE])
    expect(within(renglon(SUR)).getByRole('button', { name: 'Entró' })).toBeDisabled()
  })
})

describe('Transferencias a verificar · deshacer un «Entró»', () => {
  /** La ventana del motivo se carga recién al abrirla: con la máquina ocupada, los 5 s de siempre no alcanzan. */
  const CON_VENTANA = 20_000

  async function pedirMotivo() {
    const motivo = await screen.findByLabelText(/Por qué/, undefined, { timeout: 15_000 })
    const dialogo = within(screen.getByRole('dialog'))
    expect(dialogo.getByRole('button', { name: /Deshacer|Volver a «A verificar»/ })).toBeDisabled()
    fireEvent.change(motivo, { target: { value: '  era de otro cliente ' } })
    fireEvent.click(dialogo.getByRole('button', { name: /Deshacer|Volver a «A verificar»/ }))
  }

  it('DP1 · al admin el aviso de «Entró» le ofrece «Deshacer»: pide por qué y la vuelve a «a verificar»', async () => {
    await abrir(true)
    fireEvent.click(within(renglon(NORTE)).getByRole('button', { name: 'Entró' }))
    await pendientesEnTitulo(2)
    fireEvent.click(within(await avisos()).getByRole('button', { name: 'Deshacer' }))
    await pedirMotivo()
    await pendientesEnTitulo(3)
    expect(llamadas('deshacer_entro_transferencia')).toEqual([{ p_id: 7, p_motivo: 'era de otro cliente' }])
    expect(within(renglon(NORTE)).getByRole('button', { name: 'Entró' })).toBeEnabled()
  }, CON_VENTANA)

  it('DP2 · el admin también la puede deshacer después, viendo las ya marcadas', async () => {
    filas[0] = { ...filas[0], estado: 'entro', marcada_por_nombre: 'Oficina' }
    filas = [filas[1], filas[2], filas[0]]
    await abrir(true)
    fireEvent.click(screen.getByRole('checkbox', { name: /Ver también las ya marcadas/ }))
    await screen.findByText(new RegExp(`^${NORTE} · cobró`))
    fireEvent.click(within(renglon(NORTE)).getByRole('button', { name: 'Deshacer' }))
    await pedirMotivo()
    await pendientesEnTitulo(3)
    expect(llamadas('deshacer_entro_transferencia')).toEqual([{ p_id: 7, p_motivo: 'era de otro cliente' }])
  }, CON_VENTANA)

  it('DP3 · al encargado no se le ofrece «Deshacer», ni en el aviso ni en la lista', async () => {
    await abrir(false)
    fireEvent.click(within(renglon(NORTE)).getByRole('button', { name: 'Entró' }))
    await pendientesEnTitulo(2)
    await avisos()
    expect(screen.queryByRole('button', { name: 'Deshacer' })).toBeNull()
  })

  it('DP4 · una que está en «Entró» porque «Apareció la plata» no ofrece «Deshacer»', async () => {
    filas[0] = { ...filas[0], estado: 'entro', decision_revertida: 'cliente' }
    filas[1] = { ...filas[1], estado: 'entro' }
    filas = [filas[2], filas[0], filas[1]]
    await abrir(true)
    fireEvent.click(screen.getByRole('checkbox', { name: /Ver también las ya marcadas/ }))
    await screen.findByText(new RegExp(`^${NORTE} · cobró`))
    expect(within(renglon(SUR)).getByRole('button', { name: 'Deshacer' })).toBeEnabled()
    expect(within(renglon(NORTE)).queryByRole('button', { name: 'Deshacer' })).toBeNull()
  })

  it('DP5 · la lista dice quién deshizo el «Entró» y por qué', async () => {
    filas[0] = { ...filas[0], entro_deshecho_motivo: 'era de otro cliente', entro_deshecho_por_nombre: 'Admin Uno' }
    await abrir()
    expect(renglon(NORTE)).toHaveTextContent(/Admin Uno/)
    expect(renglon(NORTE)).toHaveTextContent(/era de otro cliente/)
  })
})
