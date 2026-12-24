/**
 * `construirFiltrosPedidos` es el armado ÚNICO que tienen que compartir la
 * lista paginada, las cards de stats y el export "todo lo filtrado" (#524).
 * Antes cada consulta rearmaba los filtros a mano y se desincronizaban: el
 * export omitía `usuarioId` y `fechaEntregaProgramada`, y los tres caminos de
 * búsqueda interpolaban el término crudo, así que una coma o un paréntesis
 * tiraban un 400 (PGRST100) y dejaban la lista entera en error.
 */
import { describe, it, expect } from 'vitest'
import {
  construirFiltrosPedidos,
  aplicarFiltroConSalvedad,
  EMBED_CON_SALVEDAD,
  EMBED_SIN_SALVEDAD,
  sinEmbedSalvedad,
  conSalvedadVigente,
} from './construirFiltrosPedidos'
import type { FiltrosPedidosState } from '../types'

interface Llamada { metodo: string; args: unknown[] }

function crearQueryFalsa() {
  const llamadas: Llamada[] = []
  const builder = {
    eq: (...args: unknown[]) => { llamadas.push({ metodo: 'eq', args }); return builder },
    gte: (...args: unknown[]) => { llamadas.push({ metodo: 'gte', args }); return builder },
    lte: (...args: unknown[]) => { llamadas.push({ metodo: 'lte', args }); return builder },
    or: (...args: unknown[]) => { llamadas.push({ metodo: 'or', args }); return builder },
    in: (...args: unknown[]) => { llamadas.push({ metodo: 'in', args }); return builder },
    not: (...args: unknown[]) => { llamadas.push({ metodo: 'not', args }); return builder },
    neq: (...args: unknown[]) => { llamadas.push({ metodo: 'neq', args }); return builder },
    is: (...args: unknown[]) => { llamadas.push({ metodo: 'is', args }); return builder },
  }
  return { builder, llamadas }
}

describe('construirFiltrosPedidos', () => {
  it('filtra por vendedor (usuarioId) — el export lo omitía', () => {
    const { builder, llamadas } = crearQueryFalsa()
    construirFiltrosPedidos(builder, { usuarioId: 'user-1' })

    expect(llamadas).toContainEqual({ metodo: 'eq', args: ['usuario_id', 'user-1'] })
  })

  it('"todos" en usuarioId no agrega filtro', () => {
    const { builder, llamadas } = crearQueryFalsa()
    construirFiltrosPedidos(builder, { usuarioId: 'todos' })

    expect(llamadas.some(l => l.metodo === 'eq' && l.args[0] === 'usuario_id')).toBe(false)
  })

  it('filtra por fecha de entrega programada — el export también lo omitía', () => {
    const { builder, llamadas } = crearQueryFalsa()
    construirFiltrosPedidos(builder, { fechaEntregaProgramada: '2026-09-15' })

    expect(llamadas).toContainEqual({ metodo: 'eq', args: ['fecha_entrega_programada', '2026-09-15'] })
  })

  it('sin verCancelados y con estado NULL: excluye cancelado pero incluye NULL', () => {
    // Éste es el `.or()` que el export reemplazaba por `.neq('estado','cancelado')`,
    // que sí excluye 'cancelado' pero también descarta las filas con estado NULL.
    const { builder, llamadas } = crearQueryFalsa()
    construirFiltrosPedidos(builder, {})

    expect(llamadas).toContainEqual({
      metodo: 'or',
      args: ['estado.is.null,estado.neq.cancelado'],
    })
    expect(llamadas.some(l => l.metodo === 'neq')).toBe(false)
  })

  // 13-6: el aviso «Pedido no entregado» puede ser de uno viejo o de uno que después se canceló.
  it('un pedido puntual se busca sólo por su número: ni la fecha ni el estado lo esconden', () => {
    const { builder, llamadas } = crearQueryFalsa()
    construirFiltrosPedidos(builder, { pedidoId: '4001', fechaDesde: '2026-12-01', estado: 'pendiente' }, 'algo')

    expect(llamadas).toEqual([{ metodo: 'eq', args: ['id', '4001'] }])
  })

  it('verCancelados=true no agrega la exclusión', () => {
    const { builder, llamadas } = crearQueryFalsa()
    construirFiltrosPedidos(builder, { verCancelados: true })

    expect(llamadas.some(l => l.args[0] === 'estado.is.null,estado.neq.cancelado')).toBe(false)
  })

  it('estado=cancelado no agrega la exclusión (se está pidiendo justamente eso)', () => {
    const { builder, llamadas } = crearQueryFalsa()
    construirFiltrosPedidos(builder, { estado: 'cancelado' })

    expect(llamadas.some(l => l.args[0] === 'estado.is.null,estado.neq.cancelado')).toBe(false)
    expect(llamadas).toContainEqual({ metodo: 'eq', args: ['estado', 'cancelado'] })
  })

  it('un término con coma y paréntesis no rompe el filtro (antes tiraba 400 PGRST100)', () => {
    const { builder, llamadas } = crearQueryFalsa()
    construirFiltrosPedidos(builder, {}, 'Perez, Juan (Kiosco)')

    const orBusqueda = llamadas.find(l => l.metodo === 'or' && (l.args[1] as { referencedTable?: string } | undefined)?.referencedTable === 'clientes')
    expect(orBusqueda).toBeDefined()
    const filtro = orBusqueda!.args[0] as string
    // La coma y los paréntesis de sintaxis PostgREST no pueden sobrevivir: si
    // quedaran, `,` cortaría la cláusula del `.or()` a la mitad y `()` abriría
    // un grupo que nunca cierra.
    expect(filtro).not.toMatch(/,\s*Juan/)
    expect(filtro).toContain('%Perez Juan Kiosco%')
  })

  it('búsqueda vacía o solo-sintaxis no agrega el or de clientes', () => {
    const { builder, llamadas } = crearQueryFalsa()
    construirFiltrosPedidos(builder, {}, '   ')
    construirFiltrosPedidos(builder, {}, '(),.') // todo caracteres de sintaxis

    const orsDeClientes = llamadas.filter(l => (l.args[1] as { referencedTable?: string } | undefined)?.referencedTable === 'clientes')
    expect(orsDeClientes).toHaveLength(0)
  })

  it('estadoPago=impago (tile "Impagos", #715) filtra lo no pagado INCLUIDO el NULL', () => {
    // Mismo criterio que el bucket `impagos` del summary (`estado_pago !==
    // 'pagado'`). Un `.neq` pelado dejaría afuera los NULL y el tile y la lista
    // darían números distintos.
    const { builder, llamadas } = crearQueryFalsa()
    construirFiltrosPedidos(builder, { estadoPago: 'impago' })

    expect(llamadas).toContainEqual({
      metodo: 'or',
      args: ['estado_pago.is.null,estado_pago.neq.pagado'],
    })
    // El sentinela no es un valor de la columna: no puede llegar como `.eq`.
    expect(llamadas.some(l => l.args[0] === 'estado_pago' && l.metodo === 'eq')).toBe(false)
    expect(llamadas.some(l => l.metodo === 'neq')).toBe(false)
  })

  it('estadoPago=impago convive con la exclusión de cancelados: son dos `.or()` separados', () => {
    // Dos llamadas a `.or()` son dos parámetros `or=` que PostgREST combina con
    // AND; si se fundieran en uno solo, "impago O no cancelado" traería todo.
    const { builder, llamadas } = crearQueryFalsa()
    construirFiltrosPedidos(builder, { estadoPago: 'impago' })

    const ors = llamadas.filter(l => l.metodo === 'or').map(l => l.args)
    expect(ors).toEqual([
      ['estado_pago.is.null,estado_pago.neq.pagado'],
      ['estado.is.null,estado.neq.cancelado'],
    ])
  })

  it('estadoPago=impago con estado aplica los dos filtros (tile de estado + tile impagos)', () => {
    const { builder, llamadas } = crearQueryFalsa()
    construirFiltrosPedidos(builder, { estado: 'asignado', estadoPago: 'impago' })

    expect(llamadas).toContainEqual({ metodo: 'eq', args: ['estado', 'asignado'] })
    expect(llamadas).toContainEqual({ metodo: 'or', args: ['estado_pago.is.null,estado_pago.neq.pagado'] })
  })

  it('un estadoPago real sigue yendo por `.eq` (el select de pago)', () => {
    const { builder, llamadas } = crearQueryFalsa()
    construirFiltrosPedidos(builder, { estadoPago: 'parcial' })

    expect(llamadas).toContainEqual({ metodo: 'eq', args: ['estado_pago', 'parcial'] })
    expect(llamadas.some(l => l.metodo === 'or' && l.args[0] === 'estado_pago.is.null,estado_pago.neq.pagado')).toBe(false)
  })

  it('estadoPago=pagado deja afuera los vales blancos (saldados sin plata cobrada)', () => {
    const { builder, llamadas } = crearQueryFalsa()
    construirFiltrosPedidos(builder, { estadoPago: 'pagado' })

    expect(llamadas).toContainEqual({ metodo: 'eq', args: ['estado_pago', 'pagado'] })
    // `.or` con IS NULL: un `neq` pelado descartaría los tipo_factura NULL.
    expect(llamadas).toContainEqual({ metodo: 'or', args: ['tipo_factura.is.null,tipo_factura.neq.VB'] })
  })

  it('estado=entregado deja afuera los vales blancos (el tile "Entregados" no los cuenta)', () => {
    const { builder, llamadas } = crearQueryFalsa()
    construirFiltrosPedidos(builder, { estado: 'entregado' })

    expect(llamadas).toContainEqual({ metodo: 'eq', args: ['estado', 'entregado'] })
    expect(llamadas).toContainEqual({ metodo: 'or', args: ['tipo_factura.is.null,tipo_factura.neq.VB'] })
  })

  it('estado=entregado + consumo_interno trae los vales blancos entregados', () => {
    const { builder, llamadas } = crearQueryFalsa()
    construirFiltrosPedidos(builder, { estado: 'entregado', estadoPago: 'consumo_interno' })

    expect(llamadas).toContainEqual({ metodo: 'eq', args: ['estado', 'entregado'] })
    expect(llamadas).toContainEqual({ metodo: 'eq', args: ['tipo_factura', 'VB'] })
    expect(llamadas.some(l => l.metodo === 'or' && l.args[0] === 'tipo_factura.is.null,tipo_factura.neq.VB')).toBe(false)
  })

  it('estado=entregado + pagado excluye los vales blancos una sola vez', () => {
    const { builder, llamadas } = crearQueryFalsa()
    construirFiltrosPedidos(builder, { estado: 'entregado', estadoPago: 'pagado' })

    expect(llamadas.filter(l => l.metodo === 'or' && l.args[0] === 'tipo_factura.is.null,tipo_factura.neq.VB')).toHaveLength(1)
  })

  it('otros estados no tocan tipo_factura', () => {
    const { builder, llamadas } = crearQueryFalsa()
    construirFiltrosPedidos(builder, { estado: 'pendiente' })

    expect(llamadas.some(l => String(l.args[0]).includes('tipo_factura'))).toBe(false)
  })

  it('estadoPago=consumo_interno trae sólo los vales blancos y no filtra estado_pago', () => {
    const { builder, llamadas } = crearQueryFalsa()
    construirFiltrosPedidos(builder, { estadoPago: 'consumo_interno' })

    expect(llamadas).toContainEqual({ metodo: 'eq', args: ['tipo_factura', 'VB'] })
    // El sentinela no es un valor de la columna.
    expect(llamadas.some(l => l.args[0] === 'estado_pago')).toBe(false)
  })

  it('estadoPago=todos no agrega ningún filtro de pago', () => {
    const { builder, llamadas } = crearQueryFalsa()
    construirFiltrosPedidos(builder, { estadoPago: 'todos' })

    expect(llamadas.some(l => l.args[0] === 'estado_pago')).toBe(false)
    expect(llamadas.some(l => typeof l.args[0] === 'string' && (l.args[0] as string).includes('estado_pago'))).toBe(false)
  })

  it('los tres armados posibles (paginada / stats / export) dan la MISMA secuencia de filtros', () => {
    const filtros: Partial<FiltrosPedidosState> = {
      estado: 'todos',
      usuarioId: 'user-9',
      fechaEntregaProgramada: '2026-09-15',
      fechaDesde: '2026-09-01',
    }
    const busqueda = 'Perez, Juan (Kiosco)'

    const paginada = crearQueryFalsa()
    const stats = crearQueryFalsa()
    const exportAll = crearQueryFalsa()

    construirFiltrosPedidos(paginada.builder, filtros, busqueda)
    construirFiltrosPedidos(stats.builder, filtros, busqueda)
    construirFiltrosPedidos(exportAll.builder, filtros, busqueda)

    expect(stats.llamadas).toEqual(paginada.llamadas)
    expect(exportAll.llamadas).toEqual(paginada.llamadas)
  })
})

describe('buscar por número de pedido (01-5)', () => {
  const FILTROS: Partial<FiltrosPedidosState> = {
    estado: 'pendiente', fechaDesde: '2026-12-01', usuarioId: 'user-9', estadoPago: 'impago',
  }
  const armar = (busqueda: string) => {
    const { builder, llamadas } = crearQueryFalsa()
    construirFiltrosPedidos(builder, FILTROS, busqueda)
    return llamadas
  }

  it.each([
    ['#16244', 16244],
    ['16244', 16244],
    ['  16244 ', 16244],
    ['#7', 7],
    ['12345', 12345],
    ['123456', 123456],
    ['#1234567890', 1234567890],
  ])('«%s» trae ese pedido, tenga la fecha y el estado que tenga', (busqueda, numero) => {
    expect(armar(busqueda)).toEqual([{ metodo: 'eq', args: ['id', numero] }])
  })

  it.each([
    '7',
    '500',
    // Cuatro cifras son una altura de calle o el nombre de un kiosco: el pedido viejo se busca con «#».
    '1200',
    '1810',
    '1234567',
    '30111222',
    '#12345678901',
    '#',
    '# 16244',
    'San Martín 1200',
    '16244b',
    '20-12345678',
  ])('«%s» sigue siendo la búsqueda por cliente, con sus filtros', (busqueda) => {
    const llamadas = armar(busqueda)
    expect(llamadas.some(l => l.args[0] === 'id')).toBe(false)
    expect(llamadas).toContainEqual({ metodo: 'eq', args: ['estado', 'pendiente'] })
    expect(llamadas.some(l => (l.args[1] as { referencedTable?: string } | undefined)?.referencedTable === 'clientes')).toBe(true)
  })
})

describe('el filtro de salvedad al buscar por número', () => {
  it.each(['#16244', '16244'])('«%s»: no rige, se pide el pedido tenga o no salvedad', (busqueda) => {
    expect(conSalvedadVigente({ conSalvedad: 'con_salvedad' }, busqueda)).toBe('todos')
    expect(conSalvedadVigente({ conSalvedad: 'sin_salvedad' }, busqueda)).toBe('todos')
  })

  it.each(['', 'Kiosco', '1200', undefined])('«%s»: rige el elegido', (busqueda) => {
    expect(conSalvedadVigente({ conSalvedad: 'con_salvedad' }, busqueda)).toBe('con_salvedad')
    expect(conSalvedadVigente(undefined, busqueda)).toBeUndefined()
  })
})

describe('aplicarFiltroConSalvedad', () => {
  it('"todos" no toca la query', () => {
    const { builder, llamadas } = crearQueryFalsa()
    aplicarFiltroConSalvedad(builder, 'todos')
    expect(llamadas).toHaveLength(0)
  })

  it('undefined no toca la query', () => {
    const { builder, llamadas } = crearQueryFalsa()
    aplicarFiltroConSalvedad(builder, undefined)
    expect(llamadas).toHaveLength(0)
  })

  // 1598-b4: el filtro es un embed a salvedades_items (antes, ids en la URL con tope de 700).
  it('con_salvedad filtra el embed a las salvedades vigentes (el !inner lo pone el select)', () => {
    const { builder, llamadas } = crearQueryFalsa()
    aplicarFiltroConSalvedad(builder, 'con_salvedad')
    expect(llamadas).toEqual([{ metodo: 'neq', args: ['salvedades_items.estado_resolucion', 'anulada'] }])
  })

  it('sin_salvedad es el anti-join: las vigentes y salvedades_items=is.null', () => {
    const { builder, llamadas } = crearQueryFalsa()
    aplicarFiltroConSalvedad(builder, 'sin_salvedad')
    expect(llamadas).toEqual([
      { metodo: 'neq', args: ['salvedades_items.estado_resolucion', 'anulada'] },
      { metodo: 'is', args: ['salvedades_items', null] },
    ])
  })
})

describe('el embed del filtro de salvedad (1598-b4)', () => {
  // Trampa 5: salvedades_items tiene dos FK a pedidos (pedido_id y pedido_reprogramado_id).
  it('nombra la FK de pedido_id: sin el nombre PostgREST da PGRST201 y cae toda la lista', () => {
    expect(EMBED_CON_SALVEDAD).toBe(',salvedades_items!salvedades_items_pedido_id_fkey!inner(id)')
    expect(EMBED_SIN_SALVEDAD).toBe(',salvedades_items!salvedades_items_pedido_id_fkey(id)')
  })

  it('sinEmbedSalvedad saca lo embebido y deja el resto de la fila igual', () => {
    const fila = { id: 1, total: 100, salvedades: [{ id: 3 }], salvedades_items: [{ id: 9 }] }
    expect(sinEmbedSalvedad(fila)).toEqual({ id: 1, total: 100, salvedades: [{ id: 3 }] })
    const sinEmbed = { id: 2, total: 50 }
    expect(sinEmbedSalvedad(sinEmbed)).toBe(sinEmbed)
  })
})
