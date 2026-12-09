/**
 * Utilidades para resolución de precios mayoristas por volumen
 *
 * AUTO-SYNCED desde src/utils/precioMayorista.ts - NO EDITAR ACA.
 * El bot edge function (Deno) y la app web (Vite) comparten esta logica
 * para que los precios calculados desde Telegram coincidan con los de la
 * app. Cualquier cambio se hace primero en src/utils/precioMayorista.ts y
 * despues se propaga aca.
 *
 * Sync verification: el test tests/sync_utils.test.ts valida que ambas
 * copias matcheen byte-a-byte. Si falla, ejecuta:
 *   cp src/utils/precioMayorista.ts supabase/functions/_shared/utils/
 *   cp src/utils/promociones.ts    supabase/functions/_shared/utils/
 *
 * Algoritmo:
 * 1. Para cada producto en el pedido, buscar sus grupos en el pricingMap
 * 2. Para cada grupo, sumar cantidades de TODOS los items del pedido que pertenecen al grupo
 * 3. Encontrar la escala más alta cuyo cantidad_minima <= total del grupo
 * 4. Si el producto pertenece a varios grupos, tomar el precio más bajo
 * 5. Nunca aumentar el precio (mayorista siempre <= regular)
 */

// =============================================================================
// TIPOS
// =============================================================================

/**
 * Configuracion por producto dentro de una escala combinada:
 *   - cantidad: cantidad minima individual que ese producto debe tener en el
 *     pedido para "contar" hacia la activacion de la escala.
 *   - precioOverride (opcional): precio mayorista especifico que usa ese
 *     producto cuando la escala aplica. Si es null/undefined, cae al
 *     precioUnitario de la escala.
 */
export interface ReglaProducto {
  cantidad: number
  precioOverride?: number | null
}

export interface EscalaPrecio {
  /**
   * Id de `grupo_precio_escalas`. Se persiste en `pedido_items` para poder
   * decir DESPUÉS qué escala aplicó (mig 148). Opcional: los tests y cualquier
   * escala armada a mano no lo tienen.
   */
  escalaId?: string
  cantidadMinima: number
  /** Precio unitario base de la escala. Fallback para productos sin override. */
  precioUnitario: number
  etiqueta: string | null
  /**
   * Cantidad minima de productos DISTINTOS del grupo presentes en el pedido
   * (con cantidad >= su minimo individual, o > 0 si no tienen minimo) para
   * activar la escala. Default 1 = comportamiento clasico.
   */
  minProductosDistintos: number
  /**
   * Mapa productoId -> regla individual (cantidad minima + precio override).
   * Si un producto del grupo no esta en este mapa, basta con cantidad > 0
   * para contar y usa el precioUnitario de la escala. Ausencia total de
   * entradas = escala clasica.
   */
  minimosPorProducto: Map<string, ReglaProducto>
}

export interface GrupoPrecioInfo {
  grupoId: string
  grupoNombre: string
  escalas: EscalaPrecio[]
  /**
   * Productos de la condición. Cualquier mezcla de ellos suma para llegar a la
   * cantidad minima de una escala: eso es lo que hace que un "fardo surtido"
   * funcione (ver escalaAplica, regla 1).
   */
  productoIds: string[]
}

/** Mapa de productoId → grupos a los que pertenece */
export type PricingMap = Map<string, GrupoPrecioInfo[]>

export interface PrecioResuelto {
  precioOriginal: number
  precioResuelto: number
  esMayorista: boolean
  grupoNombre: string | null
  etiqueta: string | null
  cantidadEnGrupo: number
  cantidadMinima: number | null
  /** Escala que fijó el precio, para trazar el descuento por volumen (mig 148). */
  escalaId?: string | null
}

export interface FaltanteParaTier {
  grupoNombre: string
  faltante: number
  precioTier: number
  etiqueta: string | null
}

export interface ItemPedido {
  productoId: string
  cantidad: number
  precioUnitario: number
  precioOverride?: boolean
}

// =============================================================================
// FUNCIONES PRINCIPALES
// =============================================================================

/**
 * Indica si una escala es "combinada" (exige reglas mas alla del total del grupo).
 * Default (sin filas en minimosPorProducto y minProductosDistintos <= 1) = clasica.
 */
export function esEscalaCombinada(escala: EscalaPrecio): boolean {
  return escala.minProductosDistintos > 1 || escala.minimosPorProducto.size > 0
}

/**
 * Evalua si una escala aplica dadas las cantidades por producto del grupo en el pedido.
 *
 * Reglas:
 *   1. total del grupo >= escala.cantidadMinima.
 *   2. Si hay minimos por producto: ningun producto presente en el pedido con
 *      minimo configurado puede tener cantidad < minimo (si lo tiene, la escala
 *      falla incluso aunque ese producto no "cuente" individualmente).
 *   3. Cantidad de productos DISTINTOS del grupo que "cuentan" (presentes con
 *      cantidad >= su minimo individual, o >0 si no tienen minimo) debe ser
 *      >= escala.minProductosDistintos.
 */
export function escalaAplica(
  escala: EscalaPrecio,
  cantidadesPorProducto: Map<string, number>,
  productoIdsGrupo: string[]
): boolean {
  // 1. Total del grupo
  let totalGrupo = 0
  for (const pid of productoIdsGrupo) {
    totalGrupo += cantidadesPorProducto.get(pid) || 0
  }
  if (totalGrupo < escala.cantidadMinima) return false

  // 2. Si hay minimos por producto, validar que los presentes los cumplan
  if (escala.minimosPorProducto.size > 0) {
    for (const [pid, regla] of escala.minimosPorProducto) {
      const cantidad = cantidadesPorProducto.get(pid) || 0
      if (cantidad > 0 && cantidad < regla.cantidad) {
        return false
      }
    }
  }

  // 3. Contar productos distintos que cuentan
  const minK = Math.max(1, escala.minProductosDistintos)
  let productosQueCuentan = 0
  for (const pid of productoIdsGrupo) {
    const cantidad = cantidadesPorProducto.get(pid) || 0
    if (cantidad <= 0) continue
    const regla = escala.minimosPorProducto.get(pid)
    if (regla !== undefined) {
      if (cantidad >= regla.cantidad) productosQueCuentan++
    } else {
      // Sin minimo configurado: basta con estar presente
      productosQueCuentan++
    }
  }
  return productosQueCuentan >= minK
}

/**
 * Devuelve el precio efectivo que usa un producto cuando una escala aplica.
 * Respeta el override por producto si existe; si no, usa el precio de la escala.
 */
export function precioEfectivoEscala(escala: EscalaPrecio, productoId: string): number {
  const regla = escala.minimosPorProducto.get(String(productoId))
  if (regla && regla.precioOverride != null && regla.precioOverride > 0) {
    return regla.precioOverride
  }
  return escala.precioUnitario
}

/**
 * Resuelve los precios mayoristas para cada item del pedido
 *
 * @param items - Items del pedido actual
 * @param pricingMap - Mapa de productoId → grupos con escalas
 * @returns Mapa de productoId → precio resuelto
 */
export function resolverPreciosMayorista(
  items: ItemPedido[],
  pricingMap: PricingMap
): Map<string, PrecioResuelto> {
  const result = new Map<string, PrecioResuelto>()

  // Mapa productoId -> cantidad total en el pedido
  const cantidadesPorProducto = new Map<string, number>()
  for (const item of items) {
    const pid = String(item.productoId)
    cantidadesPorProducto.set(pid, (cantidadesPorProducto.get(pid) || 0) + item.cantidad)
  }

  // Pre-calcular total por grupo (compat con el campo cantidadEnGrupo del resultado)
  const totalPorGrupo = new Map<string, number>()
  const gruposVistos = new Set<string>()
  for (const item of items) {
    const grupos = pricingMap.get(String(item.productoId))
    if (!grupos) continue
    for (const grupo of grupos) {
      if (gruposVistos.has(grupo.grupoId)) continue
      gruposVistos.add(grupo.grupoId)
      let total = 0
      for (const pid of grupo.productoIds) {
        total += cantidadesPorProducto.get(String(pid)) || 0
      }
      totalPorGrupo.set(grupo.grupoId, total)
    }
  }

  // Resolver precio para cada item
  for (const item of items) {
    // Si el precio fue overrideado manualmente, respetar el precio manual
    if (item.precioOverride) {
      result.set(String(item.productoId), {
        precioOriginal: item.precioUnitario,
        precioResuelto: item.precioUnitario,
        esMayorista: false,
        grupoNombre: null,
        etiqueta: null,
        cantidadEnGrupo: item.cantidad,
        cantidadMinima: null
      })
      continue
    }

    const grupos = pricingMap.get(String(item.productoId))

    if (!grupos || grupos.length === 0) {
      result.set(String(item.productoId), {
        precioOriginal: item.precioUnitario,
        precioResuelto: item.precioUnitario,
        esMayorista: false,
        grupoNombre: null,
        etiqueta: null,
        cantidadEnGrupo: item.cantidad,
        cantidadMinima: null
      })
      continue
    }

    let mejorPrecio = item.precioUnitario
    let mejorGrupoNombre: string | null = null
    let mejorEtiqueta: string | null = null
    let mejorCantidadEnGrupo = item.cantidad
    let mejorCantidadMinima: number | null = null
    let mejorEscalaId: string | null = null

    for (const grupo of grupos) {
      const productoIdsStr = grupo.productoIds.map(String)

      // Filtrar escalas que apliquen (clasica o combinada) y quedarme con la
      // de mayor cantidad_minima. En caso de empate por cantidad, gana la
      // de menor precio EFECTIVO para este producto en particular (respeta
      // overrides por producto). Asi una combinada con override mas bajo
      // gana a una clasica con el mismo umbral; y una clasica mas barata
      // gana si la combinada no bajo ese producto especifico.
      const pidStr = String(item.productoId)
      const escalasAplicables = grupo.escalas
        .filter(e => escalaAplica(e, cantidadesPorProducto, productoIdsStr))
        .sort((a, b) => {
          if (b.cantidadMinima !== a.cantidadMinima) {
            return b.cantidadMinima - a.cantidadMinima
          }
          return precioEfectivoEscala(a, pidStr) - precioEfectivoEscala(b, pidStr)
        })

      if (escalasAplicables.length === 0) continue

      const escalaElegida = escalasAplicables[0]
      const precioParaEsteProducto = precioEfectivoEscala(escalaElegida, pidStr)
      // Solo aplicar si el precio mayorista es menor o igual al actual mejor
      if (precioParaEsteProducto <= mejorPrecio) {
        mejorPrecio = precioParaEsteProducto
        mejorGrupoNombre = grupo.grupoNombre
        mejorEtiqueta = escalaElegida.etiqueta
        mejorCantidadEnGrupo = totalPorGrupo.get(grupo.grupoId) || 0
        mejorCantidadMinima = escalaElegida.cantidadMinima
        mejorEscalaId = escalaElegida.escalaId ?? null
      }
    }

    result.set(String(item.productoId), {
      precioOriginal: item.precioUnitario,
      precioResuelto: mejorPrecio,
      esMayorista: mejorPrecio < item.precioUnitario,
      grupoNombre: mejorGrupoNombre,
      etiqueta: mejorEtiqueta,
      cantidadEnGrupo: mejorCantidadEnGrupo,
      cantidadMinima: mejorCantidadMinima,
      escalaId: mejorEscalaId
    })
  }

  return result
}

/**
 * Calcula cuánto falta para alcanzar el próximo tier de precio
 *
 * @param items - Items del pedido actual
 * @param pricingMap - Mapa de pricing
 * @returns Array de nudges indicando faltantes para cada tier alcanzable
 */
export function calcularFaltanteParaTier(
  items: ItemPedido[],
  pricingMap: PricingMap
): FaltanteParaTier[] {
  const faltantes: FaltanteParaTier[] = []
  const gruposVistos = new Set<string>()

  // Calcular cantidades totales por grupo
  const cantidadesPorGrupo = new Map<string, number>()
  for (const item of items) {
    const grupos = pricingMap.get(String(item.productoId))
    if (!grupos) continue
    for (const grupo of grupos) {
      if (!cantidadesPorGrupo.has(grupo.grupoId)) {
        let totalGrupo = 0
        for (const otroItem of items) {
          if (grupo.productoIds.includes(String(otroItem.productoId))) {
            totalGrupo += otroItem.cantidad
          }
        }
        cantidadesPorGrupo.set(grupo.grupoId, totalGrupo)
      }
    }
  }

  for (const item of items) {
    const grupos = pricingMap.get(String(item.productoId))
    if (!grupos) continue

    for (const grupo of grupos) {
      if (gruposVistos.has(grupo.grupoId)) continue
      gruposVistos.add(grupo.grupoId)

      const totalGrupo = cantidadesPorGrupo.get(grupo.grupoId) || 0

      // Encontrar el proximo tier que no se ha alcanzado.
      // Las escalas combinadas no participan del nudge porque el mensaje
      // "te faltan X unidades" no puede expresar combinaciones requeridas.
      const escalasOrdenadas = grupo.escalas
        .filter(e => !esEscalaCombinada(e))
        .sort((a, b) => a.cantidadMinima - b.cantidadMinima)

      for (const escala of escalasOrdenadas) {
        if (escala.cantidadMinima > totalGrupo) {
          const faltante = escala.cantidadMinima - totalGrupo
          // Solo mostrar nudge si falta poco (menos del 50% del umbral)
          if (faltante <= Math.ceil(escala.cantidadMinima * 0.5)) {
            faltantes.push({
              grupoNombre: grupo.grupoNombre,
              faltante,
              precioTier: escala.precioUnitario,
              etiqueta: escala.etiqueta
            })
          }
          break // Solo el próximo tier
        }
      }
    }
  }

  return faltantes
}

/**
 * Aplica precios mayoristas a los items del pedido
 * Retorna nuevos items con precioUnitario actualizado
 */
export function aplicarPreciosMayorista(
  items: ItemPedido[],
  preciosResueltos: Map<string, PrecioResuelto>
): ItemPedido[] {
  return items.map(item => {
    if (item.precioOverride) return item
    const resuelto = preciosResueltos.get(String(item.productoId))
    if (resuelto && resuelto.esMayorista) {
      return { ...item, precioUnitario: resuelto.precioResuelto }
    }
    return item
  })
}

// =============================================================================
// MÍNIMO DE VENTA POR PRODUCTO
// =============================================================================

export interface ViolacionMOQ {
  productoId: string
  cantidadActual: number
  cantidadMinima: number
}

/**
 * Mínimo de venta de cada producto (productos.cantidad_minima_venta, mig 147).
 * Es el que se usa para "mínimo 3 unidades de cada sabor" y aplica al producto
 * exista o no una condición mayorista.
 *
 * Es el ÚNICO mínimo del sistema. Hasta la mig 169 convivía con un MOQ por
 * condición (grupo_precio_productos.cantidad_minima_pedido) del que se tomaba
 * el más restrictivo; nunca se usó en producción y, desde que la ficha del
 * producto muestra sus condiciones, mostraba dos mínimos para el mismo
 * producto: uno editable ahí y otro escondido en el panel de condiciones.
 *
 * Una condición mayorista NO impone mínimo de compra: su cantidad mínima es el
 * umbral a partir del cual mejora el precio, no un piso para poder comprar.
 */
export type MinimosProducto = Map<string, number>

/**
 * Mínimo de venta de un producto. Retorna 1 si no tiene ninguno configurado.
 */
export function obtenerMOQ(
  productoId: string,
  minimosProducto?: MinimosProducto,
): number {
  return minimosProducto?.get(String(productoId)) ?? 1
}

/**
 * Construye un mapa de productoId → mínimo de venta para una lista de items.
 * Solo incluye los que tienen mínimo real (> 1).
 */
export function construirMOQMap(
  items: ItemPedido[],
  minimosProducto?: MinimosProducto,
): Map<string, number> {
  const map = new Map<string, number>()
  for (const item of items) {
    const moq = obtenerMOQ(item.productoId, minimosProducto)
    if (moq > 1) {
      map.set(String(item.productoId), moq)
    }
  }
  return map
}

/**
 * Valida que cada producto cumpla con su mínimo de venta.
 * Retorna las violaciones encontradas, una por producto.
 *
 * El mínimo es del PRODUCTO en el pedido, no de la línea (#1470, decisión del
 * dueño del 06/11): se suman todas sus líneas de venta, la de un combo incluida.
 * Un combo parte el producto en dos líneas (la del combo y la suelta, #1191), y
 * cualquiera de las dos puede quedar debajo del mínimo sin que el producto lo
 * esté. El servidor mide igual: `validar_minimo_venta_item`, al confirmar, suma
 * las líneas de venta del producto en el pedido. Los regalos no entran (acá no
 * llegan: son ítems de venta), y un vale blanco no tiene mínimo.
 */
export function validarMOQPedido(
  items: ItemPedido[],
  minimosProducto?: MinimosProducto,
): ViolacionMOQ[] {
  const porProducto = new Map<string, number>()
  for (const item of items) {
    const pid = String(item.productoId)
    porProducto.set(pid, (porProducto.get(pid) ?? 0) + item.cantidad)
  }
  const violaciones: ViolacionMOQ[] = []
  for (const [productoId, cantidad] of porProducto) {
    const minimo = minimosProducto?.get(productoId)
    if (minimo && cantidad < minimo) {
      violaciones.push({
        productoId,
        cantidadActual: cantidad,
        cantidadMinima: minimo,
      })
    }
  }
  return violaciones
}

/**
 * Cantidad de venta por producto (suma de todas sus líneas, la de un combo incluida). Es el mapa
 * `cantidadesOriginales` de `moqQueBloqueaLaEdicion`: armarlo con `new Map(lineas.map(...))` se
 * queda con la ÚLTIMA línea de cada producto y no con su suma (1559-c1).
 */
export function cantidadesPorProducto(
  lineas: ReadonlyArray<{ productoId: string | number; cantidad: number | string }>,
): Map<string, number> {
  const porProducto = new Map<string, number>()
  for (const l of lineas) {
    const pid = String(l.productoId)
    porProducto.set(pid, (porProducto.get(pid) ?? 0) + (Number(l.cantidad) || 0))
  }
  return porProducto
}

/**
 * De las violaciones del mínimo de venta de un pedido que se edita, las que
 * bloquean el guardado (#1559, CAT-3).
 *
 * La política rige el alta, no retroactivamente: un producto que el pedido ya
 * tenía debajo de un mínimo que subió después no traba la edición mientras no
 * baje. El producto nuevo y el que baja sí cumplen el mínimo de hoy. Es la
 * misma regla que `validar_minimo_venta_item` en el servidor, que compara con
 * lo que el pedido tenía antes de que `actualizar_pedido_items` borrara sus
 * líneas. `cantidadesOriginales` es lo que el pedido tenía de cada producto en
 * líneas de venta (sin regalos), sumadas.
 */
export function moqQueBloqueaLaEdicion(
  violaciones: ViolacionMOQ[],
  cantidadesOriginales: Map<string, number>,
): ViolacionMOQ[] {
  return violaciones.filter(v => {
    const original = cantidadesOriginales.get(String(v.productoId)) ?? 0
    return original <= 0 || v.cantidadActual < original
  })
}

// =============================================================================
// VENTA DE A N POR PRODUCTO (#1774)
// =============================================================================

export interface ViolacionPaso {
  productoId: string
  cantidadActual: number
  paso: number
}

/**
 * Venta de a N de cada producto (productos.venta_de_a, #1774): productoId → N. Sólo los que
 * tienen un paso real (> 1); sin entrada, el producto va de a 1. No es el mínimo de venta (un
 * piso) ni la escala mayorista (que cambia el precio).
 */
export type PasosProducto = Map<string, number>

/**
 * Productos cuya cantidad en el pedido no es múltiplo de su venta de a N. Como el mínimo, se mide
 * la SUMA del producto en el pedido, la de un combo incluida: un combo parte el producto en dos
 * líneas y cada una sola no tiene por qué ser múltiplo. El servidor mide igual al confirmar
 * (`validar_venta_de_a_item`, mig 588). Los regalos no entran (acá no llegan) y el vale blanco y
 * el admin están exentos: lo decide quien llama.
 */
export function validarPasoPedido(
  items: ItemPedido[],
  pasosProducto?: PasosProducto,
): ViolacionPaso[] {
  if (!pasosProducto || pasosProducto.size === 0) return []
  const violaciones: ViolacionPaso[] = []
  for (const [productoId, cantidad] of cantidadesPorProducto(items)) {
    const paso = pasosProducto.get(productoId)
    if (paso && paso > 1 && cantidad > 0 && cantidad % paso !== 0) {
      violaciones.push({ productoId, cantidadActual: cantidad, paso })
    }
  }
  return violaciones
}

/**
 * De las violaciones del paso de un pedido que se edita, las que bloquean el guardado. No es
 * retroactivo: el producto que el pedido ya tenía y cuyo total no cambió pasa (un paso que se
 * configuró después no traba la edición de lo demás). Lo nuevo y lo que cambia cumplen el paso de
 * hoy. Es la regla de `validar_venta_de_a_item` con `app.minimo_venta_previo`.
 */
export function pasoQueBloqueaLaEdicion(
  violaciones: ViolacionPaso[],
  cantidadesOriginales: Map<string, number>,
): ViolacionPaso[] {
  return violaciones.filter(v => (cantidadesOriginales.get(String(v.productoId)) ?? 0) !== v.cantidadActual)
}
