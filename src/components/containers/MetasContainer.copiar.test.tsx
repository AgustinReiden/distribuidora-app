/**
 * 10-6 y 10-M2: preparar las metas del mes siguiente y copiar las del mes anterior.
 *
 * Corre la pantalla entera (container, vista, ventana y hooks reales). Lo único falso es la base:
 * tablas en memoria y las RPC, así se fija qué se ve y qué se manda a guardar, no cómo está armado.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { render, screen, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '@testing-library/jest-dom/vitest'

const { base, rpc, avisoError, avisoOk } = vi.hoisted(() => ({
  base: {} as Record<string, Array<Record<string, unknown>>>,
  rpc: vi.fn(),
  avisoError: vi.fn(),
  avisoOk: vi.fn(),
}))

vi.mock('../../lib/supabase', () => {
  const consulta = (tabla: string) => {
    let filas = [...(base[tabla] ?? [])]
    const valor = (f: Record<string, unknown>, col: string): unknown[] => {
      const [a, b] = col.split('.')
      if (!b) return [f[a]]
      return ((f[a] as Array<Record<string, unknown>>) ?? []).map(h => h[b])
    }
    const filtrar = (col: string, ok: (v: unknown) => boolean) => {
      filas = filas.filter(f => valor(f, col).some(ok))
      return q
    }
    const q: Record<string, unknown> = {
      select: () => q,
      order: () => q,
      limit: () => q,
      not: () => q,
      or: () => q,
      eq: (c: string, v: unknown) => filtrar(c, x => String(x) === String(v)),
      neq: (c: string, v: unknown) => filtrar(c, x => String(x) !== String(v)),
      in: (c: string, vs: unknown[]) => filtrar(c, x => vs.map(String).includes(String(x))),
      is: (c: string, v: unknown) => filtrar(c, x => x === v),
      gte: (c: string, v: string) => filtrar(c, x => String(x) >= v),
      gt: (c: string, v: string) => filtrar(c, x => String(x) > v),
      lte: (c: string, v: string) => filtrar(c, x => String(x) <= v),
      lt: (c: string, v: string) => filtrar(c, x => String(x) < v),
      range: (d: number, h: number) => Promise.resolve({ data: filas.slice(d, h + 1), error: null }),
      then: (res: (r: unknown) => unknown, rej?: (e: unknown) => unknown) =>
        Promise.resolve({ data: filas, error: null }).then(res, rej),
    }
    return q
  }
  return {
    supabase: { from: consulta, rpc: (...a: unknown[]) => rpc(...a) },
    setSucursalHeader: vi.fn(),
    getSucursalHeader: () => 1,
  }
})

vi.mock('../../contexts/SucursalContext', () => ({ useSucursal: () => ({ currentSucursalId: 1 }) }))
vi.mock('../../contexts/AuthDataContext', () => ({
  useAuthData: () => ({ user: { id: 'adm' }, isAdmin: true, isPreventista: false, isEncargado: false, authReady: true }),
}))
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'adm' }, perfil: { id: 'adm', rol: 'admin' }, isAdmin: true, isEncargado: false }),
}))
vi.mock('../../contexts/NotificationContext', () => ({
  useNotification: () => ({ error: avisoError, success: avisoOk, warning: vi.fn(), info: vi.fn() }),
}))

import MetasContainer from './MetasContainer'

const persona = (id: string, nombre: string, extra: Record<string, unknown> = {}) => ({
  id, nombre, rol: 'preventista', activo: true, usuario_sucursales: [{ sucursal_id: 1 }], ...extra,
})

let proximoId = 100
const meta = (preventista_id: string, extra: Record<string, unknown> = {}) => ({
  id: proximoId++,
  sucursal_id: 1,
  preventista_id,
  periodo: '2026-12-01',
  periodo_fin: '2026-12-31',
  tipo_meta: 'facturacion',
  marca_id: null,
  categoria_id: null,
  producto_ids: null,
  valor_objetivo: 100,
  activo: true,
  ...extra,
})

/** El «hoy» de la pantalla. Sólo se falsea Date: los timers siguen siendo los de verdad. */
function hoyEs(iso: string) {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(`${iso}T15:00:00Z`))
}

// Los import diferidos se cargan antes: con la PC cargada tardan más que la espera por defecto.
beforeAll(async () => {
  await Promise.all([import('../vistas/VistaMetasPreventistas'), import('../modals/ModalMetasPreventista')])
}, 60_000)

beforeEach(() => {
  vi.clearAllMocks()
  proximoId = 100
  hoyEs('2026-12-29')
  base.perfiles = [persona('pablo', 'Pablo'), persona('ana', 'Ana')]
  base.perfil_roles = []
  base.marcas = [
    { id: 'm1', nombre: 'Cola', sucursal_id: 1, activa: true },
    { id: 'm2', nombre: 'Soda', sucursal_id: 1, activa: false },
  ]
  base.categorias = [{ id: 'c1', nombre: 'Galletas', sucursal_id: 1, activa: false }]
  base.productos = [
    { id: '1', nombre: 'Agua', sucursal_id: 1, activo: true },
    { id: '2', nombre: 'Jugo', sucursal_id: 1, activo: false },
  ]
  base.metas_preventista = []
  rpc.mockImplementation(async (nombre: string, args: Record<string, unknown>) => {
    if (nombre === 'rendimiento_preventistas') return { data: { periodo: args.p_periodo, preventistas: [] }, error: null }
    if (nombre === 'copiar_metas_preventista') {
      return { data: { creadas: (args.p_metas as unknown[]).length, ya_estaban: 0 }, error: null }
    }
    return { data: [], error: null }
  })
})

afterEach(() => {
  vi.useRealTimers()
})

function montar() {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  render(
    <QueryClientProvider client={cliente}>
      <MetasContainer />
    </QueryClientProvider>,
  )
  return userEvent.setup()
}

const selectorMes = () => screen.findByRole('combobox', { name: 'Mes' })
const llamadas = (nombre: string) => rpc.mock.calls.filter(c => c[0] === nombre)

async function abrirCopia(mesDestino = '2027-01-01', boton = /Copiar las de diciembre/) {
  const user = montar()
  await user.selectOptions(await selectorMes(), mesDestino)
  const abrir = await screen.findByRole('button', { name: boton })
  await waitFor(() => expect(abrir).toBeEnabled())
  await user.click(abrir)
  const ventana = await screen.findByRole('dialog', { name: boton })
  return { user, ventana }
}

const campo = (ventana: HTMLElement, nombre: string) => within(ventana).findByRole('textbox', { name: nombre })

function noSeCopian(ventana: HTMLElement): string[] {
  const lista = within(ventana).getByRole('list', { name: 'No se copian' })
  return within(lista).getAllByRole('listitem').map(li => li.textContent ?? '')
}

describe('Metas · el mes siguiente se prepara antes', () => {
  it('en diciembre el selector ofrece enero de 2027, y arranca en diciembre', async () => {
    montar()
    const selector = await selectorMes()
    const opciones = within(selector).getAllByRole('option').map(o => o.textContent)
    expect(opciones[0]).toBe('enero 2027')
    expect(opciones[1]).toBe('diciembre 2026')
    expect(selector).toHaveValue('2026-12-01')
  })
})

describe('Metas · copiar las del mes anterior', () => {
  beforeEach(() => {
    base.metas_preventista = [
      meta('pablo', { valor_objetivo: 100 }),                                                   // 100
      meta('pablo', { tipo_meta: 'unidades', marca_id: 'm1', valor_objetivo: 50 }),             // 101
      meta('ana', { tipo_meta: 'cobertura', valor_objetivo: 30 }),                              // 102
    ]
  })

  it('abre la lista de lo que se va a crear, con los números de diciembre, sin guardar nada', async () => {
    const { ventana } = await abrirCopia()
    expect(await campo(ventana, 'Objetivo de Pablo · Facturación')).toHaveValue('100')
    expect(await campo(ventana, 'Objetivo de Pablo · Unidades Cola')).toHaveValue('50')
    expect(await campo(ventana, 'Objetivo de Ana · Clientes visitados')).toHaveValue('30')
    expect(within(ventana).getByRole('button', { name: 'Guardar 3 metas' })).toBeInTheDocument()
    expect(llamadas('copiar_metas_preventista')).toHaveLength(0)
    expect(llamadas('guardar_meta_preventista')).toHaveLength(0)
  })

  it('cambiando un número y sacando una, guarda las que quedan, todas juntas en una sola llamada', async () => {
    const { user, ventana } = await abrirCopia()
    const facturacion = await campo(ventana, 'Objetivo de Pablo · Facturación')
    await user.clear(facturacion)
    await user.type(facturacion, '120')
    await user.click(within(ventana).getByRole('button', { name: 'Sacar Ana · Clientes visitados' }))
    await user.click(within(ventana).getByRole('button', { name: 'Guardar 2 metas' }))

    await waitFor(() => expect(llamadas('copiar_metas_preventista')).toHaveLength(1))
    const args = llamadas('copiar_metas_preventista')[0][1] as { p_metas: Array<{ origen_id: number }> }
    expect(args).toMatchObject({ p_sucursal_id: 1, p_periodo: '2027-01-01' })
    expect([...args.p_metas].sort((a, b) => a.origen_id - b.origen_id)).toEqual([
      { origen_id: 100, valor_objetivo: 120 },
      { origen_id: 101, valor_objetivo: 50 },
    ])
    expect(llamadas('guardar_meta_preventista')).toHaveLength(0)
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(avisoOk).toHaveBeenCalledWith(expect.stringMatching(/2 (metas|objetivos)/))
  })

  it('lo que enero ya tiene no se ofrece de nuevo, aunque el número sea otro', async () => {
    base.metas_preventista.push(meta('pablo', { periodo: '2027-01-01', periodo_fin: '2027-01-31', valor_objetivo: 999 }))
    const { user, ventana } = await abrirCopia()
    await campo(ventana, 'Objetivo de Ana · Clientes visitados')
    expect(within(ventana).queryByRole('textbox', { name: 'Objetivo de Pablo · Facturación' })).not.toBeInTheDocument()
    expect(noSeCopian(ventana)).toEqual([expect.stringMatching(/Pablo · Facturación.*Ya está en enero/)])

    await user.click(within(ventana).getByRole('button', { name: 'Guardar 2 metas' }))
    await waitFor(() => expect(llamadas('copiar_metas_preventista')).toHaveLength(1))
    const enviadas = (llamadas('copiar_metas_preventista')[0][1] as { p_metas: Array<{ origen_id: number }> }).p_metas
    expect(enviadas.map(m => m.origen_id).sort()).toEqual([101, 102])
  })

  it('lo que no se puede copiar se lista con el motivo y no se manda', async () => {
    base.perfiles.push(
      persona('dani', 'Dani', { activo: false }),
      persona('fede', 'Fede', { usuario_sucursales: [{ sucursal_id: 2 }] }),
    )
    base.metas_preventista.push(
      meta('dani'),
      meta('fede'),
      meta('ana', { tipo_meta: 'unidades', marca_id: 'm2' }),
      meta('ana', { tipo_meta: 'facturacion', categoria_id: 'c1' }),
      meta('ana', { tipo_meta: 'unidades', producto_ids: [2] }),
      meta('pablo', { tipo_meta: 'clientes_nuevos', periodo_fin: '2026-12-15' }),
    )
    const { ventana } = await abrirCopia()
    await campo(ventana, 'Objetivo de Ana · Clientes visitados')

    const motivos = noSeCopian(ventana)
    expect(motivos).toHaveLength(6)
    expect(motivos).toEqual(expect.arrayContaining([
      expect.stringMatching(/Dani.*cuenta está desactivada/i),
      expect.stringMatching(/Fede.*no está en esta sucursal/i),
      expect.stringMatching(/Ana.*Soda.*marca está desactivada/i),
      expect.stringMatching(/Ana.*Galletas.*rubro está desactivado/i),
      expect.stringMatching(/Ana.*Jugo.*producto está desactivado/i),
      expect.stringMatching(/Pablo · Clientes nuevos.*no es del mes completo.*01\/12 al 15\/12/i),
    ]))
    expect(within(ventana).getByRole('button', { name: 'Guardar 3 metas' })).toBeInTheDocument()
  })

  it('si de una meta por productos queda alguno activo, se copia igual y avisa', async () => {
    base.metas_preventista = [meta('ana', { tipo_meta: 'unidades', producto_ids: [1, 2], valor_objetivo: 40 })]
    const { ventana } = await abrirCopia()
    expect(await campo(ventana, 'Objetivo de Ana · Unidades 2 productos')).toHaveValue('40')
    expect(within(ventana).getByText(/1 de 2 productos está desactivado/)).toBeInTheDocument()
  })

  it('dos toques seguidos en Guardar mandan una sola vez', async () => {
    const { user, ventana } = await abrirCopia()
    await campo(ventana, 'Objetivo de Pablo · Facturación')
    let responder: (r: unknown) => void = () => {}
    const antes = rpc.getMockImplementation()!
    rpc.mockImplementation((nombre: string, args: Record<string, unknown>) =>
      nombre === 'copiar_metas_preventista' ? new Promise(res => { responder = res }) : antes(nombre, args))

    const guardar = within(ventana).getByRole('button', { name: 'Guardar 3 metas' })
    await user.dblClick(guardar)
    expect(llamadas('copiar_metas_preventista')).toHaveLength(1)
    responder({ data: { creadas: 3, ya_estaban: 0 }, error: null })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('si se corta al guardar, la lista queda como estaba y dice cómo saber si entró', async () => {
    const { user, ventana } = await abrirCopia()
    const facturacion = await campo(ventana, 'Objetivo de Pablo · Facturación')
    await user.clear(facturacion)
    await user.type(facturacion, '120')
    const antes = rpc.getMockImplementation()!
    rpc.mockImplementation((nombre: string, args: Record<string, unknown>) =>
      nombre === 'copiar_metas_preventista'
        ? Promise.resolve({ data: null, error: { message: 'TypeError: Failed to fetch' } })
        : antes(nombre, args))

    await user.click(within(ventana).getByRole('button', { name: 'Guardar 3 metas' }))
    expect(await within(ventana).findByRole('alert')).toHaveTextContent(/no se pudo confirmar.*no se duplica/i)
    expect(facturacion).toHaveValue('120')
    expect(within(ventana).getByRole('button', { name: 'Guardar 3 metas' })).toBeEnabled()
  })
})

describe('Metas · cuándo está el botón', () => {
  it('con diciembre sin metas, el botón está apagado y dice por qué; en un mes pasado no está', async () => {
    base.metas_preventista = [meta('pablo', { periodo: '2026-11-01', periodo_fin: '2026-11-30' })]
    const user = montar()
    const selector = await selectorMes()

    await user.selectOptions(selector, '2027-01-01')
    expect(await screen.findByText(/diciembre no tiene objetivos para copiar/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Copiar las de diciembre/ })).toBeDisabled()

    await user.selectOptions(selector, '2026-11-01')
    await waitFor(() => expect(screen.queryByRole('button', { name: /Copiar las de/ })).not.toBeInTheDocument())
  })

  it('febrero entero (1 al 28) cuenta como mes completo y se copia a marzo', async () => {
    hoyEs('2027-02-20')
    base.metas_preventista = [meta('pablo', { periodo: '2027-02-01', periodo_fin: '2027-02-28' })]
    const { user, ventana } = await abrirCopia('2027-03-01', /Copiar las de febrero/)
    expect(await campo(ventana, 'Objetivo de Pablo · Facturación')).toHaveValue('100')
    await user.click(within(ventana).getByRole('button', { name: 'Guardar 1 meta' }))
    await waitFor(() => expect(llamadas('copiar_metas_preventista')).toHaveLength(1))
    expect(llamadas('copiar_metas_preventista')[0][1]).toMatchObject({ p_periodo: '2027-03-01' })
  })
})
