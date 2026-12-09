/**
 * La unidad de la factura y la de stock (#1775).
 *
 * Un renglón de compra puede venir en otra unidad que la que stockeamos: «F de la factura son S
 * de stock» (caja de 12 facturada y stock en unidades: F = 1, S = 12; al revés, F = 12, S = 1).
 * La cuenta que vale es la del server, `_compra_convertir_renglones` (mig 590):
 *
 *   cantidad de stock = cantidad de la factura × S / F, entera (si no, se rechaza: se parte el
 *                       renglón a mano, decisión del dueño);
 *   costo por unidad de stock = precio de la factura × F / S, a 6 decimales (medio hacia arriba);
 *                       con precio, tiene que llegar a $ 0,0001 (si no, se rechaza).
 *
 * Con F = S el renglón es 1:1 y el costo va al centavo, como cualquier renglón (FRG-1).
 * Esta función es su espejo, para mostrar el renglón antes de guardar: los dos corren los casos
 * de `unidadCompra.espejo.json` (`unidadCompra.espejo.test.ts` y el ensayo
 * `scripts/test-unidad-compra-1775.sql`, que los trae copiados entre marcas).
 */

export interface RenglonEnFactura {
  /** Cuántas unidades de la factura (entero > 0). */
  cantidadFactura: number
  /** El precio unitario de la factura, en su unidad (hasta 4 decimales; se redondea a 4). */
  precioFactura: number
  /** F: unidades de la factura… */
  unidadesFactura: number
  /** …que son S unidades de stock. */
  unidadesStock: number
}

export type ConversionRenglon =
  | { ok: true; cantidad: number; costoUnitario: number; convertido: boolean }
  | { ok: false; motivo: 'invalido' | 'no_entero' | 'costo_cero' }

const MAX_RAZON = 9999

function esEnteroEntre(n: number, min: number, max: number): boolean {
  return Number.isInteger(n) && n >= min && n <= max
}

/**
 * El precio en diezmilésimos, redondeado como `round(numeric, 4)` (medio hacia arriba): desde el
 * texto decimal, porque `Math.round(0.00015 * 10000)` da 1 (el double es 1,4999…) y el server 2.
 */
function aDiezmilesimos(x: number): bigint {
  const [ent, frac = ''] = x.toFixed(10).split('.')
  const dig = (frac + '0000000000').slice(0, 5)
  const v = BigInt(ent) * 10_000n + BigInt(dig.slice(0, 4))
  return Number(dig[4]) >= 5 ? v + 1n : v
}

/** n / d redondeado medio hacia arriba, para n >= 0 y d > 0. */
function divRedondeada(n: bigint, d: bigint): bigint {
  return (2n * n + d) / (2n * d)
}

export function convertirRenglonFactura(r: RenglonEnFactura): ConversionRenglon {
  const { cantidadFactura: cf, precioFactura: pf, unidadesFactura: f, unidadesStock: s } = r
  if (!esEnteroEntre(cf, 1, 999_999_999) || !esEnteroEntre(f, 1, MAX_RAZON) || !esEnteroEntre(s, 1, MAX_RAZON)) {
    return { ok: false, motivo: 'invalido' }
  }
  if (!Number.isFinite(pf) || pf < 0) return { ok: false, motivo: 'invalido' }
  if ((cf * s) % f !== 0) return { ok: false, motivo: 'no_entero' }
  const cantidad = (cf * s) / f

  // La cuenta va en BigInt, en diezmilésimos, para no perder el medio.
  const p = aDiezmilesimos(pf)
  if (f === s) {
    // 1:1: al centavo, como FRG-1.
    return { ok: true, cantidad, costoUnitario: Number(divRedondeada(p, 100n)) / 100, convertido: false }
  }
  // costo en millonésimos = p (1e-4) × 100 × F / S
  const micro = divRedondeada(p * 100n * BigInt(f), BigInt(s))
  // Con precio, el costo por unidad de stock tiene que llegar a $ 0,0001 (el motor lo guarda a 4
  // decimales; en 0 sería un regalo). Sin bonificación: la que haya la mira el server.
  if (p > 0n && divRedondeada(micro, 100n) === 0n) return { ok: false, motivo: 'costo_cero' }
  return { ok: true, cantidad, costoUnitario: Number(micro) / 1_000_000, convertido: true }
}
