/**
 * Copiar los objetivos del mes anterior (auditoría 10-6): qué se ofrece copiar y qué no, con su motivo.
 *
 * Es la vista previa: el server (`copiar_metas_preventista`) vuelve a mirar lo mismo al guardar, y si
 * algo cambió no guarda ninguna. Si cambia una regla acá, cambia allá.
 */
import type { TipoMeta } from '../hooks/queries/useMetasPreventistaQuery'

const MESES = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
]

/** '2027-01-01' → 'enero'. A mano: `new Date('2027-01-01')` es UTC y en Argentina da diciembre. */
export function nombreMes(periodo: string): string {
  return MESES[Number(periodo.slice(5, 7)) - 1] ?? ''
}

/** Primer día del mes que está `delta` meses después (o antes) del de `periodo`. */
export function moverMes(periodo: string, delta: number): string {
  const [anio, mes] = periodo.split('-').map(Number)
  const total = anio * 12 + (mes - 1) + delta
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}-01`
}

export function finDeMesISO(periodo: string): string {
  const [anio, mes] = periodo.split('-').map(Number)
  const dia = new Date(Date.UTC(anio, mes, 0)).getUTCDate()
  return `${periodo.slice(0, 7)}-${String(dia).padStart(2, '0')}`
}

/** «Facturación Cola», «Clientes nuevos»: la misma etiqueta en la barra de avance y en la copia. */
export function etiquetaMeta(tipo: TipoMeta, alcance: string | null): string {
  const base =
    tipo === 'facturacion' ? 'Facturación' :
    tipo === 'unidades' ? 'Unidades' :
    tipo === 'cobertura' ? 'Clientes visitados' :
    'Clientes nuevos'
  return alcance ? `${base} ${alcance}` : base
}

export interface MetaOrigen {
  id: number
  preventista_id: string
  periodo: string
  periodo_fin: string
  tipo_meta: TipoMeta
  marca_id: string | null
  categoria_id: string | null
  producto_ids: number[] | null
  valor_objetivo: number
  /** La versión con que se la leyó: el server rechaza si cambió. */
  updated_at?: string
}

export interface DatosCopia {
  /** Las metas activas que arrancan en el mes anterior, del mes entero o no. */
  origen: MetaOrigen[]
  /** Las metas activas que arrancan en el mes destino. */
  destino: MetaOrigen[]
  personas: Array<{ id: string; nombre: string | null; rol: string; activo: boolean; enSucursal: boolean }>
  marcas: Array<{ id: string; nombre: string; activa: boolean }>
  categorias: Array<{ id: string; nombre: string; activa: boolean }>
  productos: Array<{ id: number; nombre: string; activo: boolean }>
}

export interface MetaDeCopia {
  origenId: number
  persona: string
  etiqueta: string
}

export interface MetaACopiar extends MetaDeCopia {
  tipo: TipoMeta
  valor: number
  version?: string
  /** Algo a saber antes de guardar (productos desactivados). */
  aviso: string | null
}

export interface MetaNoCopiada extends MetaDeCopia {
  motivo: string
}

export interface CopiaMetas {
  aCopiar: MetaACopiar[]
  noSeCopian: MetaNoCopiada[]
}

/** Misma persona, mismo tipo y mismo alcance: es la clave única de la tabla, sin las fechas. */
const claveMeta = (m: MetaOrigen): string =>
  [m.preventista_id, m.tipo_meta, m.marca_id ?? '', m.categoria_id ?? '',
    [...(m.producto_ids ?? [])].map(Number).sort((a, b) => a - b).join(',')].join('|')

const diaMes = (iso: string): string => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`

export function prepararCopiaMetas(datos: DatosCopia, destino: string): CopiaMetas {
  const origen = moverMes(destino, -1)
  const personas = new Map(datos.personas.map(p => [p.id, p]))
  const marcas = new Map(datos.marcas.map(x => [String(x.id), x]))
  const categorias = new Map(datos.categorias.map(x => [String(x.id), x]))
  const productos = new Map(datos.productos.map(x => [String(x.id), x]))
  // Sólo las del mes entero cuentan como «ya cargada»: una quincena es otra meta.
  const yaEstan = new Set(
    datos.destino.filter(m => m.periodo === destino && m.periodo_fin === finDeMesISO(destino)).map(claveMeta),
  )

  const aCopiar: MetaACopiar[] = []
  const noSeCopian: MetaNoCopiada[] = []

  for (const m of datos.origen) {
    const persona = personas.get(m.preventista_id)
    const marca = m.marca_id ? marcas.get(String(m.marca_id)) : undefined
    const categoria = m.categoria_id ? categorias.get(String(m.categoria_id)) : undefined
    const ids = m.producto_ids ?? []
    const desactivados = ids.filter(id => productos.get(String(id))?.activo === false).length
    const alcance =
      marca?.nombre ?? categoria?.nombre ??
      (ids.length === 0 ? null : ids.length === 1 ? productos.get(String(ids[0]))?.nombre ?? '1 producto' : `${ids.length} productos`)
    const base: MetaDeCopia = {
      origenId: m.id,
      persona: persona?.nombre || 'Sin nombre',
      etiqueta: etiquetaMeta(m.tipo_meta, alcance),
    }

    let motivo: string | null = null
    if (m.periodo !== origen || m.periodo_fin !== finDeMesISO(origen)) {
      motivo = `no es del mes completo (${diaMes(m.periodo)} al ${diaMes(m.periodo_fin)})`
    } else if (persona && !persona.activo) {
      motivo = 'su cuenta está desactivada'
    } else if (!persona?.enSucursal) {
      motivo = 'no está en esta sucursal'
    } else if (persona.rol !== 'preventista' && persona.rol !== 'admin') {
      // La misma regla con la que se la puede elegir en «Cargar objetivos».
      motivo = 'ya no es preventista'
    } else if (marca && marca.activa === false) {
      motivo = 'la marca está desactivada'
    } else if (categoria && categoria.activa === false) {
      motivo = 'el rubro está desactivado'
    } else if (ids.some(id => !productos.has(String(id)))) {
      // La base no deja guardar una meta con un producto que no existe, y rechazaría toda la copia.
      motivo = 'tiene un producto que ya no existe'
    } else if (ids.length > 0 && desactivados === ids.length) {
      motivo = ids.length === 1 ? 'el producto está desactivado' : 'los productos están desactivados'
    } else if (yaEstan.has(claveMeta(m))) {
      motivo = `Ya está en ${nombreMes(destino)}`
    }

    if (motivo) {
      noSeCopian.push({ ...base, motivo })
      continue
    }
    aCopiar.push({
      ...base,
      tipo: m.tipo_meta,
      valor: Number(m.valor_objetivo),
      version: m.updated_at,
      aviso: desactivados === 0
        ? null
        : `${desactivados} de ${ids.length} productos ${desactivados === 1 ? 'está desactivado' : 'están desactivados'}`,
    })
  }

  const porNombre = (a: MetaDeCopia, b: MetaDeCopia): number =>
    a.persona.localeCompare(b.persona) || a.etiqueta.localeCompare(b.etiqueta) || a.origenId - b.origenId
  return { aCopiar: aCopiar.sort(porNombre), noSeCopian: noSeCopian.sort(porNombre) }
}
