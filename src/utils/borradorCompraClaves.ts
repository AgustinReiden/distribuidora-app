/**
 * Las claves de los borradores de compra en `localStorage`. Vive aparte de
 * `borradorCompra.ts` para que el login lo importe sin arrastrar el reducer de
 * la compra.
 *
 * Decisión del dueño: el borrador de cada usuario se CONSERVA al cerrar sesión,
 * para que lo retome. Lo único que se borra es el de OTROS usuarios cuando uno
 * inicia sesión: en un teléfono compartido, el borrador de uno no queda en el
 * dispositivo para el que entra después.
 */
export const PREFIJO_BORRADOR_COMPRA = 'compra-borrador:'

/** Una clave por sucursal y usuario: el borrador de Tucumán no aparece en Taco Pozo. */
export function claveBorradorCompra(sucursalId: number | string, usuarioId: string): string {
  return `${PREFIJO_BORRADOR_COMPRA}${sucursalId}:${usuarioId}`
}

/** El usuario con sesión: `null` mientras no se sabe (nadie entró todavía en esta carga). */
let usuarioActivo: string | null = null

export function fijarUsuarioActivoDeBorradores(usuarioId: string | null): void {
  usuarioActivo = usuarioId
}

/**
 * ¿Esta clave es del usuario con sesión? Un modal de compra que sigue abierto cuando entra otro usuario
 * escribe su borrador al desmontarse: sin esta pregunta, volvería a dejar en el teléfono lo que
 * `olvidarBorradoresDeOtrosUsuarios` acaba de borrar. Sin usuario conocido, no frena nada.
 */
export function claveEsDelUsuarioActivo(clave: string): boolean {
  return usuarioActivo === null || clave.endsWith(`:${usuarioActivo}`)
}

/** Borra los `compra-borrador:*` que no son de `usuarioId`. Nunca toca los suyos. */
export function olvidarBorradoresDeOtrosUsuarios(usuarioId: string): void {
  usuarioActivo = usuarioId
  try {
    const propios = `:${usuarioId}`
    const ajenas: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const clave = localStorage.key(i)
      if (clave?.startsWith(PREFIJO_BORRADOR_COMPRA) && !clave.endsWith(propios)) ajenas.push(clave)
    }
    ajenas.forEach(clave => localStorage.removeItem(clave))
  } catch {
    // Sin storage no hay nada que olvidar.
  }
}
