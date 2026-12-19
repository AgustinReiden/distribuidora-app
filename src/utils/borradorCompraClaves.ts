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

/** Borra los `compra-borrador:*` que no son de `usuarioId`. Nunca toca los suyos. */
export function olvidarBorradoresDeOtrosUsuarios(usuarioId: string): void {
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
