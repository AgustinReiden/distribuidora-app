import { describe, it, expect } from 'vitest'
import {
  hojaMetadatos,
  hojasResumen,
  hojasEvolucion,
  hojasVendedores,
  hojasCategorias,
  hojasTopProductos,
  hojasTopClientes,
  hojasCobranza,
  hojasMermas,
  hojasCompras,
  hojasBonificaciones,
  hojasCombos,
  hojasAlertas,
  hojasTodo,
  nombreArchivo,
  BLOQUES_GERENCIAL,
} from './exportGerencial'
import { armarWorkbookMultiHoja } from './excel'
import type { ReporteGerencial } from '../hooks/queries/useReporteGerencialQuery'

/** Payload mínimo pero completo: cada bloque tiene al menos una fila. */
function reporte(over: Partial<ReporteGerencial> = {}): ReporteGerencial {
  return {
    meta: {
      sucursal_id: 1,
      sucursal_nombre: 'Tucumán',
      desde: '2026-08-01',
      hasta: '2026-08-31',
      generado_at: '2026-09-08T12:00:00Z',
      incluye_no_entregados: false,
    },
    kpis: {
      venta: 100000, pedidos: 50, clientes: 20, ticket: 2000, clientes_nuevos: 3,
      cmv: 60000, bonif: 5000, unidades: 500, unidades_bonif: 25,
      margen_comercial: 40000, margen_neto: 35000, base_comision: 95000,
      comision_pct_default: 2, mermas: 1000, compras: 70000, ingreso_sin_costo: 0,
      venta_real: 90000, margen_real: 38000,
    } as ReporteGerencial['kpis'],
    mensual: [{ mes: '2026-08', pedidos: 50, venta: 100000, clientes: 20, ticket: 2000, cmv: 60000, bonif: 5000, mermas: 1000, compras: 70000 }],
    vendedores: [{ nombre: 'Christian', rol: 'preventista', pedidos: 30, venta: 60000, margen_comercial: 24000, bonif: 3000, base_nc: 58000 }],
    categorias: [{ categoria: 'Bebidas', venta: 70000, margen_comercial: 28000, bonif: 3500, sin_costo: false }],
    top_productos: [{ nombre: 'Coca 2L', unidades: 200, venta: 40000, margen: 16000 }],
    top_clientes: [{ cliente: 'Kiosco Luna', pedidos: 12, venta: 25000 }],
    cobranza: { formas: [{ forma_pago: 'efectivo', monto: 80000 }], cobrado: 80000, pendiente: 20000 },
    serie_diaria: [['2026-08-01', 3000], ['2026-08-02', 4500]],
    flags: { ingreso_sin_costo: 0, pct_sin_costo: 0 },
    mermas_motivo: [{ motivo: 'rotura', unidades: 10, costo: 900, clasificacion: 'perdida' }],
    bonif_promos: [
      { promocion: '2x1 Coca', producto: 'Coca 2L', unidades: 20, es_fraccion: false, costo: 2000, valor_venta: 4000 },
      { promocion: '2x1 Coca', producto: 'Coca 1L', unidades: 10, es_fraccion: true, costo: 500, valor_venta: 1000 },
    ],
    alertas: [{ severidad: 'warning', codigo: 'cobranza_vencida', titulo: 'Deuda vencida', detalle: '3 clientes', valor: 15000, seccion: 'sec-cobranza' }],
    ...over,
  } as ReporteGerencial
}

describe('hojaMetadatos', () => {
  it('dice sucursal, rango y criterio: sin eso el archivo no se puede interpretar', () => {
    // Con el export fraccionado quedan varios archivos sueltos en una carpeta.
    const filas = hojaMetadatos(reporte()).data
    const info = Object.fromEntries(filas.map(f => [f.Campo, f.Valor]))

    expect(info['Sucursal']).toBe('Tucumán')
    expect(info['Desde']).toBe('2026-08-01')
    expect(info['Hasta']).toBe('2026-08-31')
    expect(info['Criterio de venta']).toContain('entregad')
  })

  it('distingue la red consolidada de una sucursal', () => {
    const r = reporte()
    r.meta.sucursal_id = null
    r.meta.sucursal_nombre = 'Red'
    const info = Object.fromEntries(hojaMetadatos(r).data.map(f => [f.Campo, f.Valor]))
    expect(info['Sucursal']).toBe('Red (consolidado)')
  })

  it('el criterio cambia con el toggle Entregadas/Todos', () => {
    const r = reporte()
    r.meta.incluye_no_entregados = true
    const info = Object.fromEntries(hojaMetadatos(r).data.map(f => [f.Campo, f.Valor]))
    expect(info['Criterio de venta']).toContain('todos')
  })
})

describe('hojasResumen — los KPIs van transpuestos', () => {
  it('una fila por indicador, no una fila de 30 columnas', () => {
    const filas = hojasResumen(reporte())[1].data
    expect(filas.length).toBeGreaterThan(5)
    expect(Object.keys(filas[0])).toEqual(['Indicador', 'Valor'])
  })

  it('usa los MISMOS fallbacks que la pantalla para los KPIs opcionales', () => {
    // `margen_real` y `venta_real` no vienen en respuestas cacheadas viejas.
    const sinOpcionales = reporte()
    delete (sinOpcionales.kpis as unknown as Record<string, unknown>).margen_real
    delete (sinOpcionales.kpis as unknown as Record<string, unknown>).venta_real

    const info = Object.fromEntries(
      hojasResumen(sinOpcionales)[1].data.map(f => [f.Indicador, f.Valor]),
    )
    expect(info['Margen real']).toBe(40000)  // cae a margen_comercial
    expect(info['Venta real']).toBe(100000)  // cae a venta
  })

  it('nunca escribe undefined en una celda', () => {
    const pelado = reporte()
    pelado.kpis = { venta: 1, pedidos: 1 } as ReporteGerencial['kpis']
    const filas = hojasResumen(pelado)[1].data
    expect(filas.every(f => f.Valor !== undefined && f.Valor !== null)).toBe(true)
  })

  it('con comparativo agrega la hoja del período anterior', () => {
    const r = reporte({
      comparativo: { ...reporte().kpis, desde: '2026-07-01', hasta: '2026-07-31' } as ReporteGerencial['comparativo'],
    })
    expect(hojasResumen(r).map(h => h.name)).toContain('Período anterior')
  })

  it('sin comparativo no inventa una hoja vacía', () => {
    const r = reporte({ comparativo: null })
    expect(hojasResumen(r).map(h => h.name)).not.toContain('Período anterior')
  })
})

describe('hojasResumen — venta bruta y neta de notas de crédito (REP-D, server nuevo)', () => {
  const filasResumen = (r: ReporteGerencial) => hojasResumen(r).find(h => h.name === 'Resumen')!.data
  const conBruta = () => reporte({
    kpis: { ...reporte().kpis, venta: 98000, venta_bruta: 100000, notas_credito_venta: 2000 } as ReporteGerencial['kpis'],
  })

  it('con venta_bruta: bruta, − notas y venta (neta) en ese orden, la última como resultado', () => {
    const filas = filasResumen(conBruta())
    expect(filas.slice(0, 3)).toEqual([
      { Indicador: 'Venta bruta (antes de notas de crédito)', Valor: 100000 },
      { Indicador: '− Notas de crédito de venta', Valor: 2000 },
      { Indicador: 'Venta (neta de notas de crédito) = bruta − notas', Valor: 98000 },
    ])
  })

  it('con venta_bruta no hay una segunda fila de notas con el mismo número: sólo queda la cantidad', () => {
    const filas = filasResumen(conBruta())
    const conMonto = filas.filter(f => /Notas de crédito de venta/.test(String(f.Indicador)) && f.Valor === 2000)
    expect(conMonto).toHaveLength(1)
    expect(filas.map(f => f.Indicador)).toContain('Notas de crédito de venta (cantidad)')
  })

  it('sin venta_bruta (server de hoy) queda como siempre: una fila «Venta» y las notas aparte', () => {
    const filas = filasResumen(reporte())
    expect(filas[0]).toEqual({ Indicador: 'Venta', Valor: 100000 })
    const indicadores = filas.map(f => f.Indicador)
    expect(indicadores).toContain('Notas de crédito de venta')
    expect(indicadores.some(i => /bruta/i.test(String(i)))).toBe(false)
  })
})

describe('hojasEvolucion — la serie diaria viene en TUPLAS', () => {
  it('mapea las tuplas a objetos con encabezados de verdad', () => {
    // Pasarle `[['2026-08-01', 3000]]` a createMultiSheetExcel produce columnas
    // llamadas '0' y '1', porque los headers salen de Object.keys(data[0]).
    const serie = hojasEvolucion(reporte()).find(h => h.name === 'Serie diaria')!
    expect(Object.keys(serie.data[0])).toEqual(['Fecha', 'Venta'])
    // REP-10: el día ISO va como fecha real de Excel (UTC, sin hora).
    expect(serie.data[0]).toEqual({ Fecha: new Date(Date.UTC(2026, 7, 1)), Venta: 3000 })
    expect(serie.formatos?.Fecha).toBe('fecha')
  })

  it('un día en el formato viejo DD/MM (caché, PWA viejo) queda como texto', () => {
    const serie = hojasEvolucion(reporte({ serie_diaria: [['01/08', 3000]] })).find(h => h.name === 'Serie diaria')!
    expect(serie.data[0]).toEqual({ Fecha: '01/08', Venta: 3000 })
  })

  it('la evolución mensual lleva las columnas de la tabla', () => {
    const mensual = hojasEvolucion(reporte())[0]
    expect(mensual.data[0]).toMatchObject({
      Mes: '2026-08', Pedidos: 50, Venta: 100000, CMV: 60000, Mermas: 1000, Compras: 70000,
    })
  })

  it('descuentos de proveedores (mig 280): kpi y columna mensual, con 0 si la respuesta es vieja', () => {
    const con = reporte({
      kpis: { ...reporte().kpis, descuentos_proveedores: 731222.4 },
      mensual: [{ ...reporte().mensual[0], descuentos_proveedores: 731222.4 }],
    })
    const info = Object.fromEntries(hojasResumen(con)[1].data.map(f => [f.Indicador, f.Valor]))
    expect(info['Descuentos de proveedores']).toBe(731222.4)
    expect(hojasEvolucion(con)[0].data[0]).toMatchObject({ 'Descuentos de proveedores': 731222.4 })

    const viejo = Object.fromEntries(hojasResumen(reporte())[1].data.map(f => [f.Indicador, f.Valor]))
    expect(viejo['Descuentos de proveedores']).toBe(0)
    expect(hojasEvolucion(reporte())[0].data[0]).toMatchObject({ 'Descuentos de proveedores': 0 })
  })

  // #845, mig 289: las NC de venta van en Resumen y en Evolución.
  it('lleva las notas de crédito de venta en el resumen y por mes', () => {
    const con = reporte({
      kpis: { ...reporte().kpis, notas_credito_venta: 10200, notas_credito_venta_n: 1 },
      mensual: [{ ...reporte().mensual[0], notas_credito_venta: 10200 }],
    })
    const info = Object.fromEntries(hojasResumen(con)[1].data.map(f => [f.Indicador, f.Valor]))
    expect(info['Notas de crédito de venta']).toBe(10200)
    expect(info['Notas de crédito de venta (cantidad)']).toBe(1)
    expect(hojasEvolucion(con)[0].data[0]).toMatchObject({ 'Notas de crédito de venta': 10200 })

    const viejo = Object.fromEntries(hojasResumen(reporte())[1].data.map(f => [f.Indicador, f.Valor]))
    expect(viejo['Notas de crédito de venta']).toBe(0)
  })

  it('consumo interno (vales blancos): va en el resumen, fuera de la venta, y es 0 si la respuesta es vieja', () => {
    const con = reporte({ kpis: { ...reporte().kpis, consumo_interno: { monto: 10843304.5, pedidos: 193 } } })
    const info = Object.fromEntries(hojasResumen(con)[1].data.map(f => [f.Indicador, f.Valor]))
    expect(info['Consumo interno (vales blancos, a costo)']).toBe(10843304.5)
    expect(info['Consumo interno (cantidad de vales)']).toBe(193)
    expect(info['Venta']).toBe(100000)

    const viejo = Object.fromEntries(hojasResumen(reporte())[1].data.map(f => [f.Indicador, f.Valor]))
    expect(viejo['Consumo interno (vales blancos, a costo)']).toBe(0)
    expect(viejo['Consumo interno (cantidad de vales)']).toBe(0)
  })

  it('sin serie diaria no rompe', () => {
    const r = reporte({ serie_diaria: [] })
    expect(() => hojasEvolucion(r)).not.toThrow()
  })
})

describe('las tablas simples', () => {
  it('vendedores lleva el rol legible, no el crudo', () => {
    expect(hojasVendedores(reporte())[0].data[0]).toMatchObject({
      Vendedor: 'Christian', Pedidos: 30, Venta: 60000,
    })
  })

  it('categorías marca las que no tienen costo cargado', () => {
    const fila = hojasCategorias(reporte())[0].data[0]
    expect(fila).toMatchObject({ Categoría: 'Bebidas', Venta: 70000 })
    expect(fila['Sin costo']).toBe('No')
  })

  it('top productos y top clientes', () => {
    expect(hojasTopProductos(reporte())[0].data[0]).toMatchObject({ Producto: 'Coca 2L', Unidades: 200 })
    expect(hojasTopClientes(reporte())[0].data[0]).toMatchObject({ Cliente: 'Kiosco Luna', Pedidos: 12 })
  })

  it('cobranza lleva las formas y cierra con cobrado, crédito aplicado y pendiente', () => {
    const filas = hojasCobranza(reporte())[0].data
    expect(filas[0]).toMatchObject({ 'Forma de pago': 'efectivo', Monto: 80000, 'No dineraria': 'No' })
    const totales = filas.map(f => f['Forma de pago'])
    expect(totales).toContain('COBRADO (plata)')
    expect(totales).toContain('CRÉDITO APLICADO (NC y adelantos)')
    expect(totales).toContain('PENDIENTE')
  })

  // #845, mig 289: `cobrado` es sólo plata y el crédito de NC / adelantos va aparte.
  it('cobranza marca las formas no dinerarias y cierra con la venta', () => {
    const r = reporte({
      cobranza: {
        formas: [
          { forma_pago: 'efectivo', monto: 1100, no_dineraria: false },
          { forma_pago: 'nota_credito', monto: 550, no_dineraria: true },
        ],
        cobrado: 900, credito_aplicado: 550, pendiente: 50,
      },
    })
    const filas = hojasCobranza(r)[0].data
    const por = Object.fromEntries(filas.map(f => [f['Forma de pago'], f]))
    expect(por['nota_credito']).toMatchObject({ Monto: 550, 'No dineraria': 'Sí' })
    expect(por['efectivo']).toMatchObject({ 'No dineraria': 'No' })
    const cobrado = Number(por['COBRADO (plata)'].Monto)
    const credito = Number(por['CRÉDITO APLICADO (NC y adelantos)'].Monto)
    const pendiente = Number(por['PENDIENTE'].Monto)
    expect([cobrado, credito, pendiente]).toEqual([900, 550, 50])
    expect(cobrado + credito + pendiente).toBe(1500)
  })

  // #1747: cobrado es la plata que entró; el redondeo cierra la cuenta con el total.
  it('cobranza con redondeo: la fila va aparte y el total cierra', () => {
    const r = reporte({
      cobranza: {
        formas: [
          { forma_pago: 'efectivo', monto: 1009 },
          { forma_pago: 'redondeo', monto: -9, no_dineraria: true },
        ],
        cobrado: 1009, redondeo: 9, credito_aplicado: 0, pendiente: 500,
      },
    })
    const filas = hojasCobranza(r)[0].data
    const por = Object.fromEntries(filas.map(f => [f['Forma de pago'], f]))
    expect(por['Redondeo']).toMatchObject({ Monto: -9 })
    expect(Number(por['REDONDEO (entró de más +, de menos −)'].Monto)).toBe(9)
    expect(Number(por['TOTAL A COBRAR'].Monto)).toBe(1500)
  })

  it('cobranza de una respuesta cacheada sin credito_aplicado da 0, no vacío', () => {
    const filas = hojasCobranza(reporte())[0].data
    const fila = filas.find(f => f['Forma de pago'] === 'CRÉDITO APLICADO (NC y adelantos)')
    expect(fila?.Monto).toBe(0)
  })

  it('mermas por motivo lleva la clasificación', () => {
    expect(hojasMermas(reporte())[0].data[0]).toMatchObject({
      Motivo: 'rotura', Unidades: 10, Costo: 900, Clasificación: 'perdida',
    })
  })
})

describe('hojasCobranza — el total que no se llama venta (1562-b10)', () => {
  it('cobrado + crédito aplicado + pendiente se lee como TOTAL A COBRAR, no como «venta»', () => {
    const r = reporte({ cobranza: { formas: [], cobrado: 80000, credito_aplicado: 5000, pendiente: 20000 } })
    const filas = hojasCobranza(r)[0].data
    const total = filas.find(f => String(f['Forma de pago']).startsWith('TOTAL'))
    expect(total).toMatchObject({ 'Forma de pago': 'TOTAL A COBRAR', Monto: 105000 })
    expect(filas.some(f => /venta/i.test(String(f['Forma de pago'])))).toBe(false)
  })
})

describe('hojasCompras', () => {
  it('lleva el desembolso mes a mes, que es lo que muestra la card', () => {
    const hojas = hojasCompras(reporte())
    expect(hojas).toHaveLength(1)
    expect(hojas[0].name).toBe('Compras')
    expect(hojas[0].data[0]).toEqual({ Mes: '2026-08', Compras: 70000 })
  })

  it('sin serie mensual devuelve [] en vez de una hoja en blanco', () => {
    expect(hojasCompras(reporte({ mensual: [] }))).toEqual([])
  })
})

describe('hojasCompras — notas de crédito de compra (server nuevo, #1562, H8)', () => {
  const conNotas = () => reporte({
    mensual: [
      { mes: '2026-07', pedidos: 40, venta: 90000, clientes: 15, ticket: 2000, cmv: 50000, bonif: 1000, mermas: 500, compras: 60000, compras_notas_credito: 4000, compras_transferencias: 1000 },
      { mes: '2026-08', pedidos: 50, venta: 100000, clientes: 20, ticket: 2000, cmv: 60000, bonif: 5000, mermas: 1000, compras: 70000, compras_notas_credito: 0, compras_transferencias: 0 },
    ] as ReporteGerencial['mensual'],
  })

  it('cada mes abre en Facturas, Notas de crédito (en negativo, en su columna), Transferencias y Compras (neto)', () => {
    const filas = hojasCompras(conNotas())[0].data
    expect(filas[0]).toEqual({ Mes: '2026-07', Facturas: 63000, 'Notas de crédito': -4000, Transferencias: 1000, Compras: 60000 })
    expect(filas[1]).toEqual({ Mes: '2026-08', Facturas: 70000, 'Notas de crédito': 0, Transferencias: 0, Compras: 70000 })
  })

  it('en cada mes Facturas + Notas + Transferencias = Compras, y no hay renglón suelto debajo de los meses', () => {
    const filas = hojasCompras(conNotas())[0].data as Array<Record<string, number>>
    expect(filas).toHaveLength(2)
    for (const f of filas) expect(f.Facturas + f['Notas de crédito'] + f.Transferencias).toBe(f.Compras)
  })

  it('sin la clave (server de hoy) queda Mes + Compras, como siempre', () => {
    expect(hojasCompras(reporte())[0].data).toEqual([{ Mes: '2026-08', Compras: 70000 }])
  })
})

describe('hojasBonificaciones — agrupadas por promoción, como en pantalla', () => {
  it('una hoja de subtotales por promoción y otra con el detalle', () => {
    const hojas = hojasBonificaciones(reporte())
    expect(hojas.map(h => h.name)).toEqual(['Bonif por promo', 'Bonif detalle'])
  })

  it('el subtotal suma los productos de esa promoción', () => {
    expect(hojasBonificaciones(reporte())[0].data[0]).toMatchObject({
      Promoción: '2x1 Coca', Costo: 2500, 'Valor de venta': 5000, Productos: 2,
    })
  })

  it('el detalle distingue botellas de fardos', () => {
    const detalle = hojasBonificaciones(reporte())[1].data
    expect(detalle.find(f => f.Producto === 'Coca 1L')).toMatchObject({ Unidad: 'botellas' })
    expect(detalle.find(f => f.Producto === 'Coca 2L')).toMatchObject({ Unidad: 'fardos' })
  })

  it('sin bonificaciones devuelve lista vacía, no una hoja en blanco', () => {
    expect(hojasBonificaciones(reporte({ bonif_promos: [] }))).toEqual([])
  })

  it('con bonif_promos ausente tampoco rompe', () => {
    const r = reporte()
    delete (r as unknown as Record<string, unknown>).bonif_promos
    expect(hojasBonificaciones(r)).toEqual([])
  })
})

describe('hojasAlertas', () => {
  it('exporta las alertas con severidad y valor', () => {
    expect(hojasAlertas(reporte())[0].data[0]).toMatchObject({
      Severidad: 'warning', Título: 'Deuda vencida', Valor: 15000,
    })
  })

  it('un conteo no lleva formato de moneda: «44» y no «$44,00» (1544-b7)', () => {
    const r = reporte({
      alertas: [
        { severidad: 'warning', codigo: 'clientes_inactivos', titulo: 'Clientes que dejaron de comprar', detalle: '44 clientes', valor: 44, seccion: 'clientes' },
        { severidad: 'warning', codigo: 'margen_categoria_negativo', titulo: 'Categorías con margen negativo', detalle: '2 categorías', valor: 2, seccion: 'categorias' },
        { severidad: 'critical', codigo: 'cobranza_vencida', titulo: 'Cobranza vencida', detalle: '3 clientes', valor: 15000, seccion: 'sec-cobranza' },
      ],
    })
    const hoja = hojasAlertas(r)[0]
    const formatoDe = (i: number) => hoja.formatoCelda?.(hoja.data[i], 'Valor')
    expect(formatoDe(0)).toBe('entero')
    expect(formatoDe(1)).toBe('entero')
    expect(formatoDe(2)).toBe('moneda')
    expect(hoja.formatoCelda?.(hoja.data[0], 'Título')).toBeUndefined()
  })

  it('sin alertas no genera hoja', () => {
    expect(hojasAlertas(reporte({ alertas: [] }))).toEqual([])
  })
})

describe('hojasTodo', () => {
  it('junta todos los bloques en un solo archivo, con los metadatos primero', () => {
    const hojas = hojasTodo(reporte())
    expect(hojas[0].name).toBe('Info')
    expect(hojas.length).toBeGreaterThan(8)
  })

  it('no repite la hoja de metadatos por cada bloque', () => {
    const nombres = hojasTodo(reporte()).map(h => h.name)
    expect(nombres.filter(n => n === 'Info')).toHaveLength(1)
  })

  it('los nombres de hoja son únicos: Excel no admite dos iguales', () => {
    const nombres = hojasTodo(reporte()).map(h => h.name)
    expect(new Set(nombres).size).toBe(nombres.length)
  })

  it('ningún nombre de hoja pasa los 31 caracteres que permite Excel', () => {
    for (const h of hojasTodo(reporte())) {
      expect(h.name.length).toBeLessThanOrEqual(31)
    }
  })
})

describe('nombreArchivo', () => {
  it('lleva sucursal y rango, sin espacios', () => {
    expect(nombreArchivo(reporte(), 'resumen')).toBe('gerencial-resumen-Tucumán-2026-08-01_2026-08-31')
  })

  it('la red consolidada se llama Red, sin arrastrar el paréntesis al filename', () => {
    const r = reporte()
    r.meta.sucursal_id = null
    r.meta.sucursal_nombre = 'Red (consolidado)'
    expect(nombreArchivo(r, 'todo')).toBe('gerencial-todo-Red-2026-08-01_2026-08-31')
  })
})

describe('BLOQUES_GERENCIAL', () => {
  it('cada bloque sabe armar sus hojas', () => {
    for (const b of BLOQUES_GERENCIAL) {
      expect(typeof b.hojas).toBe('function')
      expect(b.id.length).toBeGreaterThan(0)
      expect(b.label.length).toBeGreaterThan(0)
    }
  })

  it('los ids son únicos', () => {
    const ids = BLOQUES_GERENCIAL.map(b => b.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
})

describe('hojasCombos (#1193)', () => {
  const combos = {
    meta: { sucursal_id: 1, sucursal_nombre: 'Tucumán', desde: '2026-08-01', hasta: '2026-08-31' },
    kpis: { combos_vendidos: 2, venta: 18400, descuento: 3680, costo: 9033, ingreso_real: 18400, margen: 9367, descuento_anterior: null, venta_anterior: null },
    combos: [{
      combo_id: 7, nombre: 'Fernet + Coca', sucursal_id: 1, combos_vendidos: 2, venta: 18400, descuento: 3680,
      costo: 9033, ingreso_real: 18400, margen: 9367,
      productos: [{ producto_id: 1, producto: 'Fernet', unidades: 2, venta: 10000, descuento: 2000, costo: 5831, margen: 4169 }],
    }],
    mensual: [{ mes: '2026-08', combo_id: 7, combos: 2, venta: 18400, descuento: 3680, margen: 9367 }],
    semanal: [{ semana: '2026-08-03', combo_id: 7, combos: 2, venta: 18400, descuento: 3680, margen: 9367 }],
  }

  it('exporta combo, producto, mes y semana, marcando el descuento como informativo', () => {
    const hojas = hojasCombos(reporte({ combos }))
    expect(hojas.map(h => h.name)).toEqual(['Combos', 'Combos por producto', 'Combos por mes', 'Combos por semana'])
    expect(hojas[0].data[0]).toMatchObject({ Combo: 'Fernet + Coca', Venta: 18400, 'Descuento (informativo)': 3680, 'Margen real': 9367 })
    expect(hojas[1].data[0]).toMatchObject({ Producto: 'Fernet', 'Venta prorrateada': 10000 })
    expect(hojas[2].data[0]).toMatchObject({ Mes: '2026-08', Combo: 'Fernet + Coca' })
  })

  it('exporta la rotación y los combos rotos (parte B)', () => {
    const combosRotacion = {
      meta: { desde: '2026-08-01', hasta: '2026-08-31' },
      combos: [{
        combo_id: 7, nombre: 'Fernet + Coca', activo: true, producto_a_mover_id: 2,
        vigencia_desde: '2026-08-10', vigencia_hasta: '2026-08-31', dias: 22,
        previo_desde: '2026-07-19', previo_hasta: '2026-08-09', pedidos_con_combo: 4, pedidos_con_producto: 16,
        productos: [{ producto_id: 2, producto: 'Coca', es_a_mover: true, unidades_durante: 30, unidades_antes: 10, por_semana_durante: 9.6, por_semana_antes: 3.2 }],
      }],
      rotos: { combos_armados: 10, combos_rotos: 3, pedidos_afectados: 2, recargo_recuperado: 1500,
        por_combo: [{ combo_id: 7, nombre: 'Fernet + Coca', armados: 10, rotos: 3, pedidos: 2, recargo: 1500 }] },
    };
    const hojas = hojasCombos(reporte({ combos, combosRotacion }));
    const rot = hojas.find(h => h.name === 'Combos rotación');
    expect(rot?.data[0]).toMatchObject({ Componente: 'Coca', 'A mover': 'Sí', Conversión: 0.25 });
    expect(hojas.find(h => h.name === 'Combos rotos')?.data[0]).toMatchObject({ Rotos: 3, 'Recargo recuperado': 1500 });
  });

  it('sin combos no genera hojas', () => {
    expect(hojasCombos(reporte())).toEqual([])
  })

  it('está entre los bloques de la pantalla', () => {
    expect(BLOQUES_GERENCIAL.map(b => b.id)).toContain('combos')
  })
})

describe('hojasResumen — envíos (cargo de envío, mig cargo_5)', () => {
  const envios = {
    recaudado: 45500, cobrados: 91, gratis: 23, bonificados: 6, pct_cobrado: 0.7583,
    venta_productos: 100000, venta_total: 145500,
  }

  it('con envios suma la hoja Envíos con los siete números', () => {
    const h = hojasResumen(reporte({ envios })).find(x => x.name === 'Envíos')
    expect(h).toBeDefined()
    const info = Object.fromEntries(h!.data.map(f => [f.Indicador, f.Valor]))
    expect(info).toEqual({
      'Facturado por envíos': 45500,
      'Pedidos que pagaron envío': 91,
      'Pedidos con envío gratis': 23,
      'Pedidos con envío bonificado': 6,
      '% que pagó': 0.7583,
      'Venta de productos': 100000,
      'Venta + envíos': 145500,
    })
  })

  it('está en el bloque Resumen y en el archivo completo', () => {
    const r = reporte({ envios })
    const resumen = BLOQUES_GERENCIAL.find(b => b.id === 'resumen')!
    expect(resumen.hojas(r).map(h => h.name)).toContain('Envíos')
    expect(hojasTodo(r).map(h => h.name)).toContain('Envíos')
  })

  it('con envios null o sin la clave no hay hoja ni la palabra envío', () => {
    for (const r of [reporte({ envios: null }), reporte()]) {
      const nombres = hojasTodo(r).map(h => h.name)
      expect(nombres).not.toContain('Envíos')
      expect(JSON.stringify(hojasTodo(r))).not.toMatch(/env[ií]o/i)
    }
  })
})

describe('formato numérico de los Excel gerenciales (REP-3)', () => {
  const celda = (hojas: ReturnType<typeof hojasResumen>, hoja: string, ref: string) =>
    armarWorkbookMultiHoja(hojas).getWorksheet(hoja)!.getCell(ref)

  it('Resumen: montos con moneda, conteos enteros, por fila', () => {
    const hojas = hojasResumen(reporte())
    const ws = armarWorkbookMultiHoja(hojas).getWorksheet('Resumen')!
    const fila = (ind: string) => {
      let f = 0
      ws.eachRow((row, i) => { if (row.getCell(1).value === ind) f = i })
      return ws.getCell(f, 2)
    }
    expect(fila('Venta').numFmt).toBe('#,##0.00')
    expect(fila('Pedidos').numFmt).toBe('#,##0')
    expect(fila('Venta neta (venta − IVA débito)').numFmt).toBe('#,##0.00')
  })

  it('Envíos: el % que pagó va como porcentaje', () => {
    const envios = { recaudado: 1, cobrados: 91, gratis: 23, bonificados: 6, pct_cobrado: 0.7583, venta_productos: 1, venta_total: 2 }
    const hojas = hojasResumen(reporte({ envios }))
    const ws = armarWorkbookMultiHoja(hojas).getWorksheet('Envíos')!
    expect(ws.getCell('B1').value).toBe('Valor')
    expect(ws.getCell('B6').numFmt).toBe('0.0%')
    expect(ws.getCell('B3').numFmt).toBe('#,##0')
    expect(ws.getCell('B2').numFmt).toBe('#,##0.00')
  })

  it('Serie diaria: fecha con dd/mm/yyyy y venta con moneda', () => {
    const hojas = hojasEvolucion(reporte())
    expect(celda(hojas, 'Serie diaria', 'A2').numFmt).toBe('dd/mm/yyyy')
    expect(celda(hojas, 'Serie diaria', 'B2').numFmt).toBe('#,##0.00')
  })

  it('Combos: Conversión y Margen real % son porcentaje', () => {
    const r = reporte({
      combos: {
        combos: [{ combo_id: 1, nombre: 'C', combos_vendidos: 2, venta: 100, descuento: 0, costo: 60, margen: 40, ingreso_real: 100, productos: [] }],
        mensual: [], semanal: [],
      },
    } as unknown as Partial<ReporteGerencial>)
    expect(celda(hojasCombos(r), 'Combos', 'G2').numFmt).toBe('0.0%')
    expect(celda(hojasCombos(r), 'Combos', 'B2').numFmt).toBe('#,##0')
  })
})
