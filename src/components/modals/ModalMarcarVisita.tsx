/**
 * Modal "Marcar visita".
 *
 * Permite a un preventista registrar una visita a un cliente sin tener
 * que cargar pedido. Captura GPS y dispara `registrar_visita_cliente` al
 * confirmar.
 *
 * Reglas de geolocalización (post-052, con escape hatch):
 * - Para preventistas, el modal está envuelto en `<GeolocationGate>` —
 *   si el permiso está `denied`, ven la pantalla bloqueante; el gate ofrece
 *   "Continuar sin GPS" como escape hatch cuando no logran desbloquear.
 * - Si la captura no da `ok` —`timeout`/`unavailable`/`error` y, desde #1602,
 *   también `denied` (pasó el gate con "Continuar sin GPS" o le revocaron el
 *   permiso entre el gate y el click)—, abrimos `ModalMotivoSinGps` pidiendo
 *   justificación escrita; sin motivo no se registra (`pideMotivoSinGps`).
 * - Admin sigue pudiendo marcar visitas con o sin GPS (flujo histórico).
 *
 * Filtro de clientes: misma regla que el resto de la app — preventista ve
 * clientes sin `preventista_ids` asignados o asignados a él mismo. Admin ve
 * todos. (El backend re-valida en el RPC.)
 */
import React, { useMemo, useState, useRef, useEffect } from 'react'
import { Search, MapPin, Loader2, Check } from 'lucide-react'
import ModalBase from './ModalBase'
import GeolocationGate from '../GeolocationGate'
import ModalMotivoSinGps from './ModalMotivoSinGps'
import { useRegistrarVisitaMutation } from '../../hooks/queries'
import { useGeolocationCapture, type GpsResult, type GpsStatus } from '../../hooks/useGeolocationCapture'
import { useNotification } from '../../contexts/NotificationContext'
import type { ClienteDB } from '../../types'
import { esClienteOperable } from '../../utils/clienteOperable'
import { pideMotivoSinGps } from '../../utils/ubicacionEquipo'
import { buscarClientes } from '../../utils/buscarEntidades'
import { motivoSinGpsDeHoy, recordarMotivoSinGps } from '../../utils/motivoSinGpsDelDia'

interface ModalMarcarVisitaProps {
  clientes: ClienteDB[]
  userId: string | null
  isAdmin: boolean
  isPreventista: boolean
  onClose: () => void
}

type MotivoPending = {
  cliente: ClienteDB
  status: Exclude<GpsStatus, 'ok'>
  /** Lo que dio la captura, con su diagnóstico del equipo (#1602). */
  gps: GpsResult
}

export default function ModalMarcarVisita({
  clientes,
  userId,
  isAdmin,
  isPreventista,
  onClose,
}: ModalMarcarVisitaProps): React.ReactElement {
  const [search, setSearch] = useState('')
  const [pendienteId, setPendienteId] = useState<string | null>(null)
  const [motivoPending, setMotivoPending] = useState<MotivoPending | null>(null)
  // Fr-B7 (T8 de la ola 3): el doble toque. Dos toques que llegan antes de que React vuelva a
  // pintar ven el estado de antes (`pendienteId` todavía null, el botón todavía habilitado): la
  // marca se toma en el primer toque y se suelta cuando la visita termina o se cancela.
  const ocupadoRef = useRef(false)
  const confirmandoRef = useRef(false)
  const [confirmando, setConfirmando] = useState(false)
  const capturarGps = useGeolocationCapture()
  const registrar = useRegistrarVisitaMutation()
  const notify = useNotification()
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  // Filtrado por rol: admin ve todos; el resto, los que puede operar (sin
  // asignar o asignados a él, y no reservados). Mirar sólo `preventista_ids`
  // no alcanza: un reservado no tiene asignaciones y pasaría por "sin asignar".
  const clientesVisibles = useMemo<ClienteDB[]>(() => {
    const activos = clientes.filter(c => c.activo !== false)
    if (isAdmin) return activos
    return activos.filter(c => esClienteOperable(c, { rol: 'preventista', userId }))
  }, [clientes, isAdmin, userId])

  // Alfabético sin búsqueda; con búsqueda, las mejores primero (y alfabético entre las parejas).
  const coincidencias = useMemo<ClienteDB[]>(() => {
    const alfabetico = [...clientesVisibles]
      .sort((a, b) => (a.nombre_fantasia || '').localeCompare(b.nombre_fantasia || ''))
    return buscarClientes(alfabetico, search)
  }, [clientesVisibles, search])
  const filtrados = coincidencias.slice(0, 50)
  const sobran = coincidencias.length - filtrados.length

  const persistir = async (
    cliente: ClienteDB,
    gps: GpsResult,
    motivoOmision?: string,
  ): Promise<boolean> => {
    try {
      const res = await registrar.mutateAsync({
        clienteId: Number(cliente.id),
        status: gps.status,
        ...(gps.status === 'ok'
          ? { lat: gps.lat, lng: gps.lng, accuracy: gps.accuracy, capturadoAt: gps.capturadoAt }
          : {}),
        ...(motivoOmision ? { motivoOmision } : {}),
        ...(gps.diagnostico ? { diagnostico: gps.diagnostico } : {}),
      })
      if (!res.success) {
        notify.error(res.error || 'No se pudo registrar la visita')
        return false
      }
      const msg =
        gps.status === 'ok'
          ? `Visita registrada en ${cliente.nombre_fantasia}`
          : `Visita registrada en ${cliente.nombre_fantasia} (sin GPS)`
      notify.success(msg)
      return true
    } catch (e) {
      notify.error('Error registrando visita: ' + (e as Error).message)
      return false
    }
  }

  const handleMarcar = async (cliente: ClienteDB) => {
    if (ocupadoRef.current || pendienteId || motivoPending) return
    ocupadoRef.current = true
    setPendienteId(cliente.id)
    // `motivoPending` en el `finally` es el de este closure (el de cuando se
    // llamó a handleMarcar), no el que acaba de setear `setMotivoPending`:
    // React no lo actualiza sincrónicamente. Sin esta bandera local, el
    // `finally` siempre veía `null` y liberaba `pendienteId` aunque se
    // hubiera abierto ModalMotivoSinGps, dejando el listado clickeable de nuevo.
    let esperandoMotivo = false
    try {
      const gps = await capturarGps()

      // Admin: comportamiento histórico — registra siempre, sin bloqueo ni motivo.
      if (!isPreventista) {
        const ok = await persistir(cliente, gps)
        if (ok) onClose()
        return
      }

      // Preventista:
      // - 'ok' → registrar visita directo.
      // - cualquier otro (también 'denied', #1602) → ModalMotivoSinGps para justificar.
      if (!pideMotivoSinGps(gps.status)) {
        const ok = await persistir(cliente, gps)
        if (ok) onClose()
        return
      }
      // Ubicación bloqueada: el motivo del primero del día vale para los demás.
      const motivoDeHoy = motivoSinGpsDeHoy(gps.status)
      if (motivoDeHoy) {
        const ok = await persistir(cliente, gps, motivoDeHoy)
        if (ok) onClose()
        return
      }
      // Pasamos a ModalMotivoSinGps (permanece pendienteId hasta que confirme/cancele).
      esperandoMotivo = true
      setMotivoPending({ cliente, status: gps.status, gps })
    } finally {
      // Si quedó esperando motivo, no liberamos aún para que el listado no quede clickeable.
      if (!esperandoMotivo) {
        setPendienteId(null)
        ocupadoRef.current = false
      }
    }
  }

  const handleConfirmarMotivo = async (motivo: string) => {
    if (!motivoPending || confirmandoRef.current) return
    confirmandoRef.current = true
    setConfirmando(true)
    const { cliente, gps } = motivoPending
    try {
      recordarMotivoSinGps(gps.status, motivo)
      const ok = await persistir(cliente, gps, motivo)
      setMotivoPending(null)
      setPendienteId(null)
      ocupadoRef.current = false
      if (ok) onClose()
    } finally {
      confirmandoRef.current = false
      setConfirmando(false)
    }
  }

  const handleCancelarMotivo = () => {
    if (confirmandoRef.current) return
    setMotivoPending(null)
    setPendienteId(null)
    ocupadoRef.current = false
  }

  return (
    <>
      <ModalBase title="Marcar visita" onClose={onClose} maxWidth="max-w-lg">
        <GeolocationGate enabled={isPreventista} onCancel={onClose}>
          <div className="space-y-3">
            <p className="text-sm text-gray-500 dark:text-gray-400">
              Elegí el cliente que estás visitando. Vamos a registrar tu ubicación actual junto con la visita.
            </p>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" aria-hidden />
              <input
                ref={inputRef}
                type="text"
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="Buscar por nombre, tel. o código"
                aria-label="Buscar cliente por nombre, dirección, CUIT, teléfono o código"
                className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            {filtrados.length === 0 ? (
              <div className="py-8 text-center text-sm text-gray-500 dark:text-gray-400">
                {clientesVisibles.length === 0
                  ? 'No tenés clientes visibles para marcar visita.'
                  : 'Ningún cliente coincide con la búsqueda.'}
              </div>
            ) : (
              <ul className="max-h-[55vh] overflow-y-auto divide-y divide-gray-100 dark:divide-gray-700 rounded-lg border border-gray-200 dark:border-gray-700">
                {filtrados.map(c => {
                  const isPending = pendienteId === c.id
                  const isAnyPending = pendienteId !== null
                  return (
                    <li key={c.id}>
                      <button
                        type="button"
                        onClick={() => handleMarcar(c)}
                        disabled={isAnyPending}
                        className="w-full text-left px-3 py-2.5 hover:bg-gray-50 dark:hover:bg-gray-700/50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors flex items-center gap-3"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium text-gray-900 dark:text-white truncate">
                            {c.nombre_fantasia || c.razon_social || 'Sin nombre'}
                          </p>
                          {c.direccion && (
                            <p className="text-xs text-gray-500 dark:text-gray-400 truncate flex items-center gap-1">
                              <MapPin className="w-3 h-3" />
                              {c.direccion}
                            </p>
                          )}
                        </div>
                        {isPending ? (
                          <Loader2 className="w-4 h-4 text-blue-500 animate-spin shrink-0" />
                        ) : (
                          <Check className="w-4 h-4 text-gray-300 dark:text-gray-600 shrink-0" />
                        )}
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}

            {/* Siempre montado: un lector de pantalla no anuncia una región viva que nace con el texto puesto. */}
            <p aria-live="polite" aria-atomic="true" className={sobran > 0 ? 'text-xs text-gray-400 dark:text-gray-500 text-center' : '!m-0'}>
              {sobran > 0 ? `Hay ${sobran} más, seguí escribiendo` : ''}
            </p>
          </div>
        </GeolocationGate>
      </ModalBase>

      {motivoPending && (
        <ModalMotivoSinGps
          status={motivoPending.status}
          guardando={registrar.isPending || confirmando}
          onConfirm={handleConfirmarMotivo}
          onCancel={handleCancelarMotivo}
        />
      )}
    </>
  )
}
