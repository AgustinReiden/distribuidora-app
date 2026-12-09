/**
 * ProveedoresContainer
 *
 * Container que carga proveedores bajo demanda usando TanStack Query.
 */
import React, { Suspense, useState, useCallback } from 'react'
import { Loader2 } from 'lucide-react'
import {
  useProveedoresQuery,
  useComprasQuery,
  useCrearProveedorMutation,
  useActualizarProveedorMutation,
  useToggleProveedorActivoMutation,
  useEliminarProveedorMutation
} from '../../hooks/queries'
import { useAuthData } from '../../contexts/AuthDataContext'
import { useNotification } from '../../contexts/NotificationContext'
import { useResetOnSucursalChange } from '../../hooks/useResetOnSucursalChange'
import type { ProveedorDBExtended, ProveedorFormInputExtended } from '../../types'
import { lazyWithReload } from '../../utils/lazyWithReload'

// Lazy load de componentes
const VistaProveedores = lazyWithReload(() => import('../vistas/VistaProveedores'))
const ModalProveedor = lazyWithReload(() => import('../modals/ModalProveedor'))
const ModalComoFactura = lazyWithReload(() => import('../modals/ModalComoFactura'))
const ModalConfirmacion = lazyWithReload(() => import('../modals/ModalConfirmacion'))

function LoadingState() {
  return (
    <div className="flex items-center justify-center py-20">
      <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
    </div>
  )
}

interface ConfirmConfig {
  visible: boolean
  tipo?: 'danger' | 'warning' | 'success'
  titulo?: string
  mensaje?: string
  onConfirm?: () => void
}

export default function ProveedoresContainer(): React.ReactElement {
  const { isAdmin, isAdminOrEncargado } = useAuthData()
  const notify = useNotification()

  // Queries
  const { data: proveedores = [], isLoading, isError, refetch } = useProveedoresQuery()
  const { data: compras = [] } = useComprasQuery()

  // Mutations
  const crearProveedor = useCrearProveedorMutation()
  const actualizarProveedor = useActualizarProveedorMutation()
  const toggleActivo = useToggleProveedorActivoMutation()
  const eliminarProveedor = useEliminarProveedorMutation()

  // Estado de modales
  const [modalProveedorOpen, setModalProveedorOpen] = useState(false)

  // Estado de edición
  const [proveedorEditando, setProveedorEditando] = useState<ProveedorDBExtended | null>(null)
  // «Cómo factura» (#1775): el proveedor cuyas equivalencias se están mirando.
  const [proveedorEquivalencias, setProveedorEquivalencias] = useState<ProveedorDBExtended | null>(null)
  const [confirmConfig, setConfirmConfig] = useState<ConfirmConfig>({ visible: false })

  // Cerrar modal al cambiar de sucursal.
  useResetOnSucursalChange(() => {
    setModalProveedorOpen(false)
    setProveedorEditando(null)
    setProveedorEquivalencias(null)
    setConfirmConfig({ visible: false })
  })

  // Handlers
  const handleNuevoProveedor = useCallback(() => {
    setProveedorEditando(null)
    setModalProveedorOpen(true)
  }, [])

  const handleEditarProveedor = useCallback((proveedor: ProveedorDBExtended) => {
    setProveedorEditando(proveedor)
    setModalProveedorOpen(true)
  }, [])

  const handleEliminarProveedor = useCallback((id: string) => {
    const proveedor = proveedores.find(p => p.id === id)
    const nombre = proveedor?.nombre || 'este proveedor'
    setConfirmConfig({
      visible: true, tipo: 'danger', titulo: 'Eliminar proveedor',
      // #1557 (CMP-4): el nombre en las compras lo guarda la base (un trigger
      // sobre `compras` y `eliminar_proveedor`). Lo demás no se conserva: la
      // FK borra en cascada las equivalencias y deja `productos.proveedor_id`
      // en NULL, y el aviso lo dice.
      mensaje: `¿Eliminar permanentemente al proveedor "${nombre}"? Sus compras conservan el nombre del proveedor, pero se borran sus equivalencias de códigos y los productos que lo tienen como proveedor quedan sin proveedor. Si sólo dejaste de trabajar con él, desactivalo en lugar de eliminarlo.`,
      onConfirm: async () => {
        setConfirmConfig({ visible: false })
        try {
          await eliminarProveedor.mutateAsync(id)
          notify.success(`Proveedor "${nombre}" eliminado`)
        } catch (err) {
          notify.error(err instanceof Error && err.message ? err.message : 'Error al eliminar proveedor')
        }
      },
    })
  }, [eliminarProveedor, notify, proveedores])

  const handleToggleActivo = useCallback(async (proveedor: ProveedorDBExtended) => {
    try {
      await toggleActivo.mutateAsync({ id: proveedor.id, activo: !proveedor.activo })
      notify.success(proveedor.activo ? 'Proveedor desactivado' : 'Proveedor activado')
    } catch (err) {
      notify.error(err instanceof Error && err.message ? err.message : 'Error al cambiar estado')
    }
  }, [toggleActivo, notify])

  const handleGuardarProveedor = useCallback(async (data: ProveedorFormInputExtended) => {
    try {
      if (proveedorEditando) {
        await actualizarProveedor.mutateAsync({ id: proveedorEditando.id, data })
        notify.success('Proveedor actualizado')
      } else {
        await crearProveedor.mutateAsync(data)
        notify.success('Proveedor creado')
      }
      setModalProveedorOpen(false)
      setProveedorEditando(null)
      return { success: true }
    } catch (err) {
      // El motivo del server (CUIT duplicado, permiso, rango) es lo que el usuario
      // necesita para corregirlo: no se reemplaza por un genérico (#1599, b1).
      const msg = err instanceof Error && err.message ? err.message : 'Error al guardar proveedor'
      notify.error(msg)
      return { success: false, error: msg }
    }
  }, [proveedorEditando, actualizarProveedor, crearProveedor, notify])

  return (
    <>
      <Suspense fallback={<LoadingState />}>
        <VistaProveedores
          proveedores={proveedores as Parameters<typeof VistaProveedores>[0]['proveedores']}
          compras={compras as Parameters<typeof VistaProveedores>[0]['compras']}
          loading={isLoading}
          // El error sólo reemplaza al listado si no hay nada que mostrar: un
          // refetch fallido con la lista en caché deja la lista (#1517, FRT-3).
          error={isError && proveedores.length === 0}
          onRetry={() => { void refetch() }}
          isAdmin={isAdmin}
          puedeEquivalencias={isAdminOrEncargado}
          onComoFactura={setProveedorEquivalencias}
          onNuevoProveedor={handleNuevoProveedor}
          onEditarProveedor={handleEditarProveedor as Parameters<typeof VistaProveedores>[0]['onEditarProveedor']}
          onEliminarProveedor={handleEliminarProveedor}
          onToggleActivo={handleToggleActivo}
        />
      </Suspense>

      {/* Modal Proveedor */}
      {modalProveedorOpen && (
        <Suspense fallback={null}>
          <ModalProveedor
            proveedor={proveedorEditando as Parameters<typeof ModalProveedor>[0]['proveedor']}
            onSave={handleGuardarProveedor as unknown as Parameters<typeof ModalProveedor>[0]['onSave']}
            onClose={() => {
              setModalProveedorOpen(false)
              setProveedorEditando(null)
            }}
          />
        </Suspense>
      )}

      {isAdminOrEncargado && proveedorEquivalencias && (
        <Suspense fallback={null}>
          <ModalComoFactura
            proveedor={proveedorEquivalencias}
            onClose={() => setProveedorEquivalencias(null)}
          />
        </Suspense>
      )}

      {confirmConfig.visible && (
        <Suspense fallback={null}>
          <ModalConfirmacion
            config={{
              visible: true,
              tipo: confirmConfig.tipo || 'warning',
              titulo: confirmConfig.titulo || '',
              mensaje: confirmConfig.mensaje || '',
              onConfirm: confirmConfig.onConfirm || (() => {}),
            }}
            onClose={() => setConfirmConfig({ visible: false })}
          />
        </Suspense>
      )}
    </>
  )
}
