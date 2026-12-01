/**
 * Ola 3 (#1730, decisión del dueño 01/12): el resumen del mes de las diferencias de caja de la sucursal
 * activa, para admin y encargado. «Faltantes sin imputar» son los gastos de «Faltantes de caja» de las
 * líneas que no se imputaron a nadie; «Sobrante de caja», las líneas de sobrante vigentes. El sobrante es
 * informativo: no es un ingreso y no entra al gerencial ni al estado de resultados.
 */
import { useEffect, useState } from 'react'
import { supabase } from '../../hooks/supabase/base'
import { formatPrecio } from '../../utils/formatters'
import { nombreDelMes } from '../../utils/rendicionGastos'

export interface DiferenciasCajaMesProps {
  /** Un día del mes a resumir (YYYY-MM-DD): se toma su mes. */
  dia: string
  /** Cambia cuando la vista recarga (cerrar, resolver, deshacer): vuelve a pedir el resumen. */
  recarga?: unknown
}

interface Diferencias {
  faltantes_sin_imputar: number
  sobrante_caja: number
}

export default function DiferenciasCajaMes({ dia, recarga }: DiferenciasCajaMesProps) {
  const [datos, setDatos] = useState<Diferencias | null>(null)
  const [fallo, setFallo] = useState(false)
  const mes = `${dia.slice(0, 7)}-01`

  useEffect(() => {
    let vigente = true
    const pedir = async (): Promise<void> => {
      try {
        const r = await supabase.rpc('diferencias_caja_mes', { p_mes: mes })
        if (!vigente) return
        if (!r || r.error || !r.data) {
          setFallo(Boolean(r?.error))
          setDatos(null)
          return
        }
        const d = r.data as Record<string, unknown>
        setFallo(false)
        setDatos({
          faltantes_sin_imputar: Number(d.faltantes_sin_imputar) || 0,
          sobrante_caja: Number(d.sobrante_caja) || 0,
        })
      } catch {
        if (vigente) { setFallo(true); setDatos(null) }
      }
    }
    void pedir()
    return () => { vigente = false }
  }, [mes, recarga])

  if (fallo) {
    return (
      <p className="text-xs text-gray-500 dark:text-gray-400">
        No se pudo cargar el resumen de las diferencias de caja del mes.
      </p>
    )
  }
  if (!datos) return null
  return (
    <div className="bg-white dark:bg-gray-800 rounded-lg p-3 shadow-sm text-sm" aria-label="Diferencias de caja del mes">
      <p className="text-xs text-gray-500 dark:text-gray-400">{`Diferencias de caja de ${nombreDelMes(mes)}`}</p>
      <p className="text-gray-800 dark:text-white">
        {`Faltantes sin imputar: ${formatPrecio(datos.faltantes_sin_imputar)} / Sobrante de caja: ${formatPrecio(datos.sobrante_caja)}`}
      </p>
      <p className="text-xs text-gray-500 dark:text-gray-400">
        El sobrante de caja es informativo: no es un ingreso y no entra al gerencial.
      </p>
    </div>
  )
}
