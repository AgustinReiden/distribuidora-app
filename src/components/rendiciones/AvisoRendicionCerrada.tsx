/**
 * La caja de quien cobró ya está cerrada: el server rechaza el cobro. Lo dicen antes de cobrar los dos
 * masivos y el cobro o la entrega de una boleta. Al encargado, que cobra siempre con hoy, la de hoy; al admin, hasta qué día está cerrada.
 *
 * Con `entregas`, la cerrada es la del chofer y frena entregar: ahí cambiar «Quién cobró» no destraba.
 *
 * El consejo sólo nombra lo que se puede hacer: la fecha posterior, sólo si queda algún día hasta hoy.
 */
import React from 'react'
import { AlertTriangle } from 'lucide-react'
import { fechaLocalISO, formatDate } from '../../utils/formatters'

export default function AvisoRendicionCerrada({ de, puedeSerMio = false, esAdmin = false, hasta = null, sePuedeElegir = false, entregas }: {
  /** De quién es la rendición; `null` = de quien carga. */
  de: string | null
  /** El cobro se puede pasar a «Yo». */
  puedeSerMio?: boolean
  esAdmin?: boolean
  /** Hasta qué día está cerrada (YYYY-MM-DD), si se sabe. */
  hasta?: string | null
  /** El cobro se puede poner a nombre de otra persona («Quién cobró»). */
  sePuedeElegir?: boolean
  /** Las entregas que frena la caja del chofer. */
  entregas?: {
    cuantas: number
    /** La fecha de la entrega (YYYY-MM-DD). */
    fecha: string
    /** Ese mismo día ya se controló; si no, lo que se cerró es uno posterior. */
    controlada: boolean
    /** Si hay otra fecha de entrega que valga, cuando se sabe; sin el dato, lo dice `hasta`. */
    otraFecha?: boolean
  }
}): React.ReactElement {
  const posteriorSirve = esAdmin && !!hasta && hasta < fechaLocalISO()
  const caja = de ? `La caja de ${de}` : 'Tu caja'
  let titulo = esAdmin ? 'Caja cerrada' : 'Rendición cerrada'
  let texto: React.ReactNode

  if (entregas) {
    titulo = 'Rendición del chofer cerrada'
    const una = entregas.cuantas === 1
    let motivo: string
    if (!entregas.controlada) {
      motivo = `${caja} está cerrada hasta el ${formatDate(hasta ?? '')}: el cobro de ${una ? 'esta entrega' : 'estas entregas'} se rechazaría.`
    } else {
      const estado = hasta
        ? `${caja} está cerrada hasta el ${formatDate(hasta)}`
        : `${de ? `La rendición de ${de}` : 'Tu rendición'} del ${formatDate(entregas.fecha)} ya fue controlada o está en disconformidad`
      motivo = `${estado}: ${una ? 'esta entrega la reabriría' : 'estas entregas la reabrirían'}.`
    }
    let conOtraFecha = ''
    if (entregas.otraFecha !== undefined) conOtraFecha = entregas.otraFecha ? ' o corregir la fecha si se entregó otro día' : ''
    else if (hasta) conOtraFecha = posteriorSirve ? ' o elegir una fecha posterior' : ''
    else conOtraFecha = esAdmin ? ' o elegir otra fecha' : ''
    const salida = `${hasta ? 'reabrir esa caja' : 'resolver o reabrir ese control'}${conOtraFecha}`
    texto = (
      <p>
        {motivo} Para marcar {una ? 'esa entrega' : 'esas entregas'} hay que {salida}.
        {!esAdmin && ' Si no podés, pedíselo a un admin.'}
      </p>
    )
  } else if (esAdmin) {
    const salidas = [
      ...(sePuedeElegir ? ['cambiá «Quién cobró» si la plata la recibió otra persona'] : []),
      ...(posteriorSirve ? ['elegí una fecha posterior'] : []),
      'reabrí esa caja',
    ]
    const consejo = salidas.length === 1 ? salidas[0] : `${salidas.slice(0, -1).join(', ')} o ${salidas[salidas.length - 1]}`
    texto = (
      <p>
        {caja} {hasta ? `está cerrada hasta el ${formatDate(hasta)}` : 'de esa fecha ya está cerrada'}: su cobro se
        rechazaría. {consejo.charAt(0).toUpperCase() + consejo.slice(1)}.
      </p>
    )
  } else {
    texto = (
      <p>
        {de ? `La rendición de hoy de ${de}` : 'Tu rendición de hoy'} ya fue confirmada: no se le pueden
        sumar cobros de hoy.{' '}
        {puedeSerMio && 'Si la plata la recibiste vos, elegí «Yo» en «Quién cobró». '}
        Si hay que corregir algo, pedíselo a un admin.
      </p>
    )
  }

  return (
    <div role="alert" className="flex items-start gap-2 p-3 rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-900/20 dark:border-amber-700">
      <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" aria-hidden="true" />
      <div className="min-w-0 text-sm text-amber-900 dark:text-amber-200">
        <p className="font-medium">{titulo}</p>
        {texto}
      </div>
    </div>
  )
}
