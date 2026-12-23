/**
 * La clave de una compra nueva (07-4): la misma mientras se reintente la misma compra, para que el
 * server devuelva la ya guardada en vez de cargarla otra vez (`p_clave` de `registrar_compra_completa`,
 * altas_por_clave). Vive en el borrador (useBorradorCompra), así sobrevive a cerrar y a recargar.
 */
import type { CompraFormInputExtended } from '../types'
import { ErrorDeSupabase } from './errorDeSupabase'
import { nuevoRequestId } from './idempotencia'
import { cobroPudoHaberEntrado } from './requestIdPersistente'

export interface ClaveDeCompra {
  id: string;
  huella: string;
  /** Salió un intento con ella y no se sabe si la compra entró. */
  enDuda: boolean;
}

/** Las que se guardan: una por contenido intentado. */
const MAX_CLAVES = 5

/**
 * Lo que hace que sea esta compra y no otra. Es lo que compara el server, así que queda afuera lo que
 * va después del alta (vencimientos, unidades por pallet, equivalencias): corregir un vencimiento y
 * reintentar es la misma compra. Tampoco entra el concepto del catálogo de un cargo: su alta pudo
 * haber salido bien aunque la compra no.
 */
export function huellaCompra(compra: CompraFormInputExtended): string {
  const { clave: _c, usuarioId: _u, medidasFicha: _m, equivalenciasEscaneo: _e, items, cargos, ...cabecera } = compra
  return JSON.stringify({
    ...cabecera,
    items: items.map(({ vencimientos: _v, ...item }) => item),
    cargos: (cargos ?? []).map(({ conceptoId: _i, crearConcepto: _n, ...cargo }) => cargo),
  })
}

/**
 * La clave para mandar este contenido (la que ya tenía, o una nueva), y la lista con ella en duda.
 * Al pasar del tope se va la rechazada más vieja: perder una en duda es poder cargar la compra dos
 * veces. Sólo si todas están en duda se va la más vieja.
 */
export function claveParaEnviar(claves: readonly ClaveDeCompra[], huella: string): { id: string; claves: ClaveDeCompra[] } {
  const id = claves.find(c => c.huella === huella)?.id ?? nuevoRequestId()
  const lista = [...claves.filter(c => c.huella !== huella), { id, huella, enDuda: true }]
  while (lista.length > MAX_CLAVES) lista.splice(Math.max(lista.findIndex(c => !c.enDuda), 0), 1)
  return { id, claves: lista }
}

/** El server rechazó el reintento porque la compra ya había entrado con esa clave (`ya_entro`). */
export class ErrorCompraYaEntro extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ErrorCompraYaEntro'
  }
}

/**
 * ¿La compra entró, o pudo haber entrado, aunque el intento falló? Además de lo que ya mira un
 * cobro, un error de la base sin `code`: nadie contestó, aunque el texto no sea uno conocido.
 */
export function compraPudoHaberEntrado(error: unknown): boolean {
  if (error instanceof ErrorCompraYaEntro || cobroPudoHaberEntrado(error)) return true
  return error instanceof ErrorDeSupabase && (error.code == null || error.code === '')
}

/**
 * ¿Este fallo dice que la compra no entró? Un corte no lo dice, ni el rechazo que avisa que ya
 * había entrado. El rechazo del alta (`{success: false}`,
 * un Error común) sí, y de todos los intentos con esa clave. Uno que no llegó al alta (la sesión
 * vencida, un permiso) habla sólo de este intento: si había otro en duda, sigue en duda.
 */
export function diceQueNoEntro(error: unknown, yaEstabaEnDuda: boolean): boolean {
  if (compraPudoHaberEntrado(error)) return false
  return !yaEstabaEnDuda || !(error instanceof ErrorDeSupabase)
}

/** El server rechazó ese intento: la compra no entró. */
export function sinDuda(claves: readonly ClaveDeCompra[], huella: string): ClaveDeCompra[] {
  return claves.map(c => (c.huella === huella ? { ...c, enDuda: false } : c))
}

/** Las que haya en un borrador; lo que no tenga la forma se ignora (uno de antes no las trae). */
export function leerClaves(crudo: unknown): ClaveDeCompra[] {
  if (!Array.isArray(crudo)) return []
  return (crudo as Array<Partial<ClaveDeCompra> | null>).filter((c): c is ClaveDeCompra =>
    !!c && typeof c.id === 'string' && c.id !== '' && typeof c.huella === 'string' && typeof c.enDuda === 'boolean')
}
