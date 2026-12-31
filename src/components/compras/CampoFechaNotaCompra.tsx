import { useId } from 'react'
import { avisoMesDeLaNota, motivoFechaNotaCompra, pisoFechaNotaCompra, type ReglaFechaNotaCompra } from '../../utils/fechaNotaCompra'
import { fechaLocalISO } from '../../utils/formatters'

interface Props extends ReglaFechaNotaCompra {
  value: string
  onChange: (fecha: string) => void
  className?: string
  labelClassName?: string
}

/**
 * «Fecha de la nota» de una nota de crédito de compra: la del papel. Lo que no entra va en rojo con su motivo
 * (quien lo usa frena el guardado con la misma `motivoFechaNotaCompra`), y si es de otro mes avisa en cuál resta.
 */
export default function CampoFechaNotaCompra({ value, onChange, className, labelClassName, fechaCompra, diasMesAnterior }: Props) {
  const id = useId()
  const hoy = fechaLocalISO()
  const motivo = motivoFechaNotaCompra(value, { fechaCompra, diasMesAnterior }, hoy)
  const aviso = motivo ? null : avisoMesDeLaNota(value, hoy)
  const compra = fechaCompra?.slice(0, 10)
  const piso = diasMesAnterior == null ? undefined : pisoFechaNotaCompra(diasMesAnterior, hoy)
  // El más nuevo de los dos pisos; una compra con fecha futura no puede dejar el mínimo después del máximo.
  const min = [compra, piso].filter((f): f is string => !!f && f <= hoy).sort().pop()
  return (
    <>
      <label htmlFor={id} className={labelClassName}>Fecha de la nota</label>
      <input
        id={id}
        type="date"
        required
        value={value}
        min={min}
        max={hoy}
        onChange={e => onChange(e.target.value)}
        aria-invalid={motivo !== null}
        aria-describedby={motivo || aviso ? `${id}-ayuda` : undefined}
        className={className}
      />
      {motivo && <p id={`${id}-ayuda`} role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">{motivo}</p>}
      {aviso && <p id={`${id}-ayuda`} role="status" className="mt-1 text-xs text-amber-700 dark:text-amber-400">{aviso}</p>}
    </>
  )
}
