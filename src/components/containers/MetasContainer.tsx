import React, { Suspense, useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import {
  useRendimientoPreventistasQuery,
  useDesactivarMetaPreventistaMutation,
  useCopiaMetasQuery,
  periodoMensual,
} from '../../hooks/queries'
import type { AvanceMeta } from '../../hooks/queries'
import { useAuthData } from '../../contexts/AuthDataContext'
import { useSucursal } from '../../contexts/SucursalContext'
import { useNotification } from '../../contexts/NotificationContext'
import { useResetOnSucursalChange } from '../../hooks/useResetOnSucursalChange'
import { lazyWithReload } from '../../utils/lazyWithReload'
import { moverMes, nombreMes } from '../../utils/copiaMetas'

const VistaMetasPreventistas = lazyWithReload(() => import('../vistas/VistaMetasPreventistas'))
const ModalMetasPreventista = lazyWithReload(() => import('../modals/ModalMetasPreventista'))
const ModalCopiarMetas = lazyWithReload(() => import('../modals/ModalCopiarMetas'))

function LoadingState(): React.ReactElement {
  return (
    <div className="flex items-center justify-center py-20">
      <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
    </div>
  )
}

/** Meta que se está editando: el avance + a quién pertenece. */
export interface MetaEnEdicion {
  meta: AvanceMeta
  preventistaId: string
}

export default function MetasContainer(): React.ReactElement {
  const notify = useNotification()
  const { isAdmin } = useAuthData()
  const [periodo, setPeriodo] = useState(periodoMensual)
  const [modalOpen, setModalOpen] = useState(false)
  const [enEdicion, setEnEdicion] = useState<MetaEnEdicion | null>(null)
  const [copiaAbierta, setCopiaAbierta] = useState(false)

  const { data: resultado, isLoading, error } = useRendimientoPreventistasQuery(periodo, isAdmin)
  // La query espera a la sucursal activa (#1061) y, apagada, da isLoading false sin datos:
  // sin esto la vista mostraría un instante su estado vacío en vez del esqueleto.
  const { currentSucursalId } = useSucursal()
  const bajaMut = useDesactivarMetaPreventistaMutation()

  // Copiar tiene sentido hacia el mes en curso o el siguiente: un mes pasado ya no se prepara.
  const sePuedeCopiar = periodo >= periodoMensual()
  const copia = useCopiaMetasQuery(periodo, isAdmin && sePuedeCopiar)
  const enLaCopia = copia.data ? copia.data.aCopiar.length + copia.data.noSeCopian.length : null
  const mesAnterior = nombreMes(moverMes(periodo, -1))

  useResetOnSucursalChange(() => {
    setModalOpen(false)
    setEnEdicion(null)
    setCopiaAbierta(false)
  })

  useEffect(() => {
    if (error) notify.error((error as Error).message || 'Error al cargar el rendimiento')
  }, [error, notify])

  useEffect(() => {
    if (copia.error) notify.error((copia.error as Error).message || 'Error al leer los objetivos del mes anterior')
  }, [copia.error, notify])

  const handleEditar = (meta: AvanceMeta, preventistaId: string): void => {
    setEnEdicion({ meta, preventistaId })
    setModalOpen(true)
  }

  const handleEliminar = async (meta: AvanceMeta): Promise<void> => {
    try {
      await bajaMut.mutateAsync(meta.id)
      notify.success('Objetivo eliminado')
    } catch (e) {
      notify.error((e as Error).message || 'No se pudo eliminar el objetivo')
    }
  }

  const cerrarModal = (): void => {
    setModalOpen(false)
    setEnEdicion(null)
  }

  return (
    <>
      <Suspense fallback={<LoadingState />}>
        <VistaMetasPreventistas
          resultado={resultado}
          loading={isLoading || currentSucursalId == null}
          periodo={periodo}
          onCambiarPeriodo={setPeriodo}
          onAbrirObjetivos={() => { setEnEdicion(null); setModalOpen(true) }}
          onEditarMeta={handleEditar}
          onEliminarMeta={handleEliminar}
          eliminando={bajaMut.isPending}
          copiarMesAnterior={sePuedeCopiar ? {
            mes: mesAnterior,
            // Si falló la lectura, el mismo botón reintenta: apagado no había cómo.
            disponible: (enLaCopia ?? 0) > 0 || copia.isError,
            sinMetas: enLaCopia === 0,
            // Se vuelve a leer al abrir: la lista es lo que se va a guardar.
            onCopiar: () => { setCopiaAbierta(true); void copia.refetch() },
          } : undefined}
        />
      </Suspense>

      {modalOpen && (
        <Suspense fallback={null}>
          <ModalMetasPreventista
            periodo={periodo}
            edicion={enEdicion}
            onClose={cerrarModal}
          />
        </Suspense>
      )}

      {copiaAbierta && copia.data && (
        <Suspense fallback={null}>
          <ModalCopiarMetas
            periodo={periodo}
            copia={copia.data}
            onClose={() => setCopiaAbierta(false)}
          />
        </Suspense>
      )}
    </>
  )
}
