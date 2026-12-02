/**
 * El cobro en el reparto (#1699): cómo se reparte lo que el cliente paga entre las boletas que eligió
 * el chofer, el redondeo y lo que queda a favor.
 *
 * Es el espejo de `cobrar_en_reparto_impl` (migración NNN_ola3_cobro_reparto): la pantalla lo usa
 * para decir ANTES de cobrar qué va a pasar («No queda saldo: redondeo de $ 9», «Quedan $ 200 a
 * favor»). Lo que se guarda lo decide el server; si las dos reglas se separan, la pantalla miente.
 * Si cambia una, cambia la otra (el ensayo `scripts/test-ola3-cobro-reparto.sql` y este test tienen
 * los mismos casos).
 *
 * La regla:
 *  1. Primero las formas que no son efectivo, el efectivo al final (en el orden en que se cargaron).
 *     Así lo que sobra es efectivo y el redondeo va sobre él (una transferencia se verifica por su
 *     monto, la 566).
 *  2. Cada forma paga las boletas en orden (la más vieja primero); lo que sobra de cada una, aparte.
 *  3. Si se redondea, la diferencia entre lo cobrado y lo que se debe no es 0, está dentro del
 *     margen y hay efectivo puesto en una boleta: de menos, las boletas quedan pagas (el pago en
 *     efectivo cancela más de lo que entró); de más, lo que sobra queda en el último pago en
 *     efectivo. Nada queda ni a favor ni debiendo.
 *  4. Si no, lo que sobra queda a favor del cliente (y paga sus otras boletas abiertas por FIFO, en
 *     el server) y lo que falta, debiendo.
 */

export interface BoletaACobrar {
  id: string
  /** Lo que le falta a la boleta. */
  falta: number
}

export interface MetodoCobro {
  formaPago: string
  monto: number
}

export interface PedazoCobro {
  boletaId: string
  formaPago: string
  /** Lo que el pago cancela de la boleta. */
  monto: number
  /** Lo que entró de más (+) o de menos (−) respecto de `monto` (sólo efectivo). */
  redondeo: number
}

export interface PlanCobroReparto {
  pedazos: PedazoCobro[]
  /** Lo que sobra, por forma: queda a favor del cliente. */
  sobra: MetodoCobro[]
  cobrado: number
  debe: number
  /** La diferencia que absorbió el redondeo (+ de más, − de menos); 0 si no hubo. */
  redondeo: number
  /** Lo que queda a favor del cliente (antes del FIFO a sus otras boletas). */
  aFavor: number
  /** Lo que les queda debiendo a las boletas elegidas. */
  quedaDebiendo: number
  /** Lo que cancela cada boleta (con el redondeo), por id. */
  canceladoPorBoleta: Record<string, number>
  /** Había una diferencia dentro del margen pero no hay efectivo para redondearla. */
  redondeoSinEfectivo: boolean
}

const aCentavos = (n: number): number => Math.round((Number(n) || 0) * 100)
const aPesos = (c: number): number => c / 100

export function planCobroReparto(
  boletas: readonly BoletaACobrar[],
  metodos: readonly MetodoCobro[],
  margen: number,
  redondear: boolean,
): PlanCobroReparto {
  const ordenados = [
    ...metodos.filter(m => m.formaPago !== 'efectivo'),
    ...metodos.filter(m => m.formaPago === 'efectivo'),
  ].filter(m => aCentavos(m.monto) > 0)

  const resta = boletas.map(b => Math.max(aCentavos(b.falta), 0))
  const pedazos: Array<{ boletaId: string; formaPago: string; monto: number; redondeo: number }> = []
  let sobra: Array<{ formaPago: string; monto: number }> = []

  let i = 0
  for (const m of ordenados) {
    let restaM = aCentavos(m.monto)
    while (restaM > 0 && i < boletas.length) {
      const toma = Math.min(restaM, resta[i])
      if (toma > 0) pedazos.push({ boletaId: boletas[i].id, formaPago: m.formaPago, monto: toma, redondeo: 0 })
      restaM -= toma
      resta[i] -= toma
      if (resta[i] <= 0) i += 1
    }
    if (restaM > 0) sobra.push({ formaPago: m.formaPago, monto: restaM })
  }

  const cobrado = ordenados.reduce((s, m) => s + aCentavos(m.monto), 0)
  const debe = resta.reduce((s, _r, k) => s + Math.max(aCentavos(boletas[k].falta), 0), 0)
  const dif = cobrado - debe
  const margenC = Math.max(aCentavos(margen), 0)
  const ultimoEfectivo = (filtro: (p: typeof pedazos[number]) => boolean): number => {
    let k = -1
    pedazos.forEach((p, idx) => { if (p.formaPago === 'efectivo' && filtro(p)) k = idx })
    return k
  }
  const hayEfectivo = ultimoEfectivo(() => true) >= 0
  const dentro = redondear && dif !== 0 && Math.abs(dif) <= margenC

  let redondeo = 0
  if (dentro && hayEfectivo) {
    if (dif < 0) {
      boletas.forEach((b, k) => {
        if (resta[k] > 0) {
          const idx = ultimoEfectivo(p => p.boletaId === b.id)
          if (idx < 0) {
            pedazos.push({ boletaId: b.id, formaPago: 'efectivo', monto: resta[k], redondeo: -resta[k] })
          } else {
            pedazos[idx].monto += resta[k]
            pedazos[idx].redondeo -= resta[k]
          }
          resta[k] = 0
        }
      })
    } else {
      pedazos[ultimoEfectivo(() => true)].redondeo += dif
      sobra = []
    }
    redondeo = dif
  }

  const canceladoPorBoleta: Record<string, number> = {}
  for (const b of boletas) canceladoPorBoleta[b.id] = 0
  for (const p of pedazos) canceladoPorBoleta[p.boletaId] = (canceladoPorBoleta[p.boletaId] ?? 0) + aPesos(p.monto)

  return {
    pedazos: pedazos.map(p => ({ ...p, monto: aPesos(p.monto), redondeo: aPesos(p.redondeo) })),
    sobra: sobra.map(s => ({ formaPago: s.formaPago, monto: aPesos(s.monto) })),
    cobrado: aPesos(cobrado),
    debe: aPesos(debe),
    redondeo: aPesos(redondeo),
    aFavor: aPesos(sobra.reduce((s, x) => s + x.monto, 0)),
    quedaDebiendo: aPesos(resta.reduce((s, r) => s + r, 0)),
    canceladoPorBoleta,
    redondeoSinEfectivo: dentro && !hayEfectivo,
  }
}
