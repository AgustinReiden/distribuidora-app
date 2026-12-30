import { useEffect, useState, type FormEvent } from 'react'
import { CalendarRange } from 'lucide-react'
import { Button } from '../ui/Button'
import { CampoNumero } from '../ui/CampoNumero'
import { useTrabajoEnCurso } from '../../hooks/useTrabajoEnCurso'
import { DIAS_NOTA_COMPRA_MES_ANTERIOR_MAXIMO, DIAS_NOTA_COMPRA_MES_ANTERIOR_POR_DEFECTO } from '../../utils/fechaNotaCompra'
import { leerEntero } from '../../utils/normalizarNumero'

interface Props {
  dias: number
  puedeEditar: boolean
  guardando: boolean
  onGuardar: (dias: number) => void
}

/** Configuración: hasta qué día del mes quien no es admin carga una nota de crédito de compra del mes anterior. */
export default function FormDiasNotaCompra({ dias, puedeEditar, guardando, onGuardar }: Props) {
  const [valor, setValor] = useState(String(dias))

  // El valor del servidor llega después del primer render y cambia al cambiar de sucursal.
  useEffect(() => { setValor(String(dias)) }, [dias])
  // Lo tipeado y no guardado: la actualización obligatoria de la app no recarga encima (#1655).
  useTrabajoEnCurso(leerEntero(valor) !== dias, 'configuración: días de la nota de crédito del proveedor sin guardar')

  const n = leerEntero(valor)
  // Mismo rango que el CHECK de la columna y la RPC: entero de 0 a 30.
  const invalido = n === null || n < 0 || n > DIAS_NOTA_COMPRA_MES_ANTERIOR_MAXIMO
  const cambio = !invalido && n !== dias

  function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (invalido || !puedeEditar) return
    onGuardar(n)
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="bg-white dark:bg-gray-800 border border-stone-200/80 dark:border-gray-700 rounded-xl p-5 space-y-4 shadow-warm"
    >
      <div>
        <h2 className="text-sm font-semibold text-stone-900 dark:text-white flex items-center gap-2">
          <CalendarRange className="w-4 h-4 text-stone-500" aria-hidden="true" />
          Nota de crédito del proveedor del mes anterior
        </h2>
        <p className="text-xs text-stone-500 dark:text-stone-400 mt-1">
          Una nota de crédito de compra resta en el mes de su fecha. Quien no es admin carga las de este mes y,
          hasta este día, también las del mes anterior: con 3, las de noviembre entran hasta el 3 de diciembre.
          Con 0, sólo las de este mes. Un admin carga cualquiera desde la fecha de la compra.
          Máximo {DIAS_NOTA_COMPRA_MES_ANTERIOR_MAXIMO}; por defecto, {DIAS_NOTA_COMPRA_MES_ANTERIOR_POR_DEFECTO}.
        </p>
        {!puedeEditar && (
          <p className="text-xs text-stone-500 dark:text-stone-400 mt-2">Solo un admin puede cambiarlo.</p>
        )}
      </div>

      <div>
        <label htmlFor="dias-nota-compra" className="block text-sm font-medium text-stone-900 dark:text-white">
          Hasta qué día del mes siguiente
        </label>
        <CampoNumero
          id="dias-nota-compra"
          entero
          motivo={null}
          value={valor}
          onChange={setValor}
          disabled={!puedeEditar}
          aria-invalid={invalido}
          aria-describedby={invalido ? 'dias-nota-compra-error' : undefined}
          className="mt-2 w-28 px-3 py-2 rounded-lg border border-stone-300 dark:border-gray-600 dark:bg-gray-900 dark:text-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
        />
        {invalido && (
          <p id="dias-nota-compra-error" role="alert" className="text-xs text-red-600 dark:text-red-400 mt-2">
            Ingresá un día entero entre 0 y {DIAS_NOTA_COMPRA_MES_ANTERIOR_MAXIMO}.
          </p>
        )}
      </div>

      <div className="flex items-center gap-3">
        <Button type="submit" variant="primary" size="md" disabled={guardando || !cambio || !puedeEditar} loading={guardando}>
          Guardar
        </Button>
        {!cambio && !invalido && (
          <span className="text-xs text-stone-500 dark:text-stone-400">
            Vigente: {dias === 0 ? 'sólo las de este mes' : `hasta el día ${dias}`}
          </span>
        )}
      </div>
    </form>
  )
}
