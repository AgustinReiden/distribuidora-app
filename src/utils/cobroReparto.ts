/**
 * El cobro en el reparto (#1699): cómo se reparte lo que el cliente paga entre sus boletas, el saldo a
 * favor, el redondeo y lo que queda a favor.
 *
 * Es el espejo de `cobrar_en_reparto_impl` (migración NNN_ola3_cobro_reparto): la pantalla lo usa
 * para decir ANTES de cobrar qué va a pasar («No queda saldo: redondeo de $ 9», «Quedan $ 200 a
 * favor», «La boleta de hoy queda en cuenta corriente»). Lo que se guarda lo decide el server; si las
 * dos reglas se separan, la pantalla miente. Si cambia una, cambia la otra (el ensayo
 * `scripts/test-ola3-cobro-reparto.sql` y este test tienen los mismos casos).
 *
 * La regla (decisiones del dueño del 02/12):
 *  1. Primero las formas que no son efectivo, el efectivo al final (en el orden en que se cargaron).
 *     Así lo que sobra es efectivo y el redondeo va sobre él (P2: sólo se redondea el efectivo).
 *  2. La plata paga las boletas elegidas por fecha y, lo que sobra, las otras boletas cobrables del
 *     cliente por fecha (P5). Lo que sobra después queda a favor.
 *  3. El redondeo es lo último y se aplica siempre que entre en el margen (P7, PB):
 *     - de más: si sobra (no queda deuda cobrable), en efectivo y hasta el margen, queda en el último
 *       pago en efectivo y no hay saldo a favor;
 *     - de menos: si las elegidas quedan debiendo, primero se usa el saldo a favor del cliente y lo que
 *       falte se redondea si entra en el margen y cada boleta que queda debiendo tiene un pago en
 *       efectivo de este cobro. Si no se puede cerrar todo, no se usa el saldo ni se redondea.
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
  /** Lo que deben las boletas elegidas. */
  debe: number
  /** La diferencia que absorbió el redondeo (+ de más, − de menos); 0 si no hubo. */
  redondeo: number
  /** El saldo a favor del cliente que se usa antes de redondear de menos. */
  creditoUsado: number
  /** Lo que queda a favor del cliente. */
  aFavor: number
  /** Lo que les queda debiendo a las boletas elegidas. */
  quedaDebiendo: number
  /** Lo que le queda a cada boleta (elegidas y otras), por id. */
  quedaPorBoleta: Record<string, number>
  /** Había una diferencia dentro del margen pero no se puede redondear (sin efectivo en esa boleta). */
  redondeoSinEfectivo: boolean
}

const aCentavos = (n: number): number => Math.round((Number(n) || 0) * 100)
const aPesos = (c: number): number => c / 100

export function planCobroReparto(
  elegidas: readonly BoletaACobrar[],
  otras: readonly BoletaACobrar[],
  metodos: readonly MetodoCobro[],
  margen: number,
  creditoUsable = 0,
): PlanCobroReparto {
  const ordenados = [
    ...metodos.filter(m => m.formaPago !== 'efectivo'),
    ...metodos.filter(m => m.formaPago === 'efectivo'),
  ].filter(m => aCentavos(m.monto) > 0)

  const boletas = [...elegidas, ...otras]
  const nEleg = elegidas.length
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
  const debe = elegidas.reduce((s, b) => s + Math.max(aCentavos(b.falta), 0), 0)
  const margenC = Math.max(aCentavos(margen), 0)
  const ultimoEfectivo = (boletaId?: string): number => {
    let k = -1
    pedazos.forEach((p, idx) => { if (p.formaPago === 'efectivo' && (boletaId === undefined || p.boletaId === boletaId)) k = idx })
    return k
  }
  let totalSobra = sobra.reduce((s, x) => s + x.monto, 0)
  const corto = resta.slice(0, nEleg).reduce((s, r) => s + r, 0)
  let redondeo = 0
  let creditoUsado = 0
  let redondeoSinEfectivo = false

  if (totalSobra > 0) {
    const k = ultimoEfectivo()
    if (totalSobra <= margenC && k >= 0 && sobra.every(x => x.formaPago === 'efectivo')) {
      pedazos[k].redondeo += totalSobra
      redondeo = totalSobra
      sobra = []
      totalSobra = 0
    } else if (totalSobra <= margenC) {
      redondeoSinEfectivo = true
    }
  } else if (corto > 0) {
    const usar = Math.min(Math.max(aCentavos(creditoUsable), 0), corto)
    const r2 = resta.slice(0, nEleg)
    let resto = usar
    for (let j = 0; j < nEleg; j++) {
      const toma = Math.min(r2[j], resto)
      r2[j] -= toma
      resto -= toma
    }
    const falta = corto - usar
    let sePuede = falta === 0
    if (!sePuede && falta <= margenC) {
      sePuede = r2.every((r, j) => r <= 0 || ultimoEfectivo(elegidas[j].id) >= 0)
      if (!sePuede) redondeoSinEfectivo = true
    }
    if (sePuede) {
      for (let j = 0; j < nEleg; j++) {
        if (r2[j] > 0) {
          const k = ultimoEfectivo(elegidas[j].id)
          pedazos[k].monto += r2[j]
          pedazos[k].redondeo -= r2[j]
        }
        resta[j] = 0
      }
      redondeo = falta > 0 ? -falta : 0
      creditoUsado = usar
    }
  }

  const quedaPorBoleta: Record<string, number> = {}
  boletas.forEach((b, j) => { quedaPorBoleta[b.id] = aPesos(resta[j]) })

  return {
    pedazos: pedazos.map(p => ({ ...p, monto: aPesos(p.monto), redondeo: aPesos(p.redondeo) })),
    sobra: sobra.map(x => ({ formaPago: x.formaPago, monto: aPesos(x.monto) })),
    cobrado: aPesos(cobrado),
    debe: aPesos(debe),
    redondeo: aPesos(redondeo),
    creditoUsado: aPesos(creditoUsado),
    aFavor: aPesos(totalSobra),
    quedaDebiendo: aPesos(resta.slice(0, nEleg).reduce((s, r) => s + r, 0)),
    quedaPorBoleta,
    redondeoSinEfectivo,
  }
}
