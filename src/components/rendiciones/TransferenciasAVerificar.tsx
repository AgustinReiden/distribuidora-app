/**
 * «Transferencias a verificar» (ola 3, #1730; decisiones del dueño del 30/11), en Rendiciones, para admin y
 * encargado. Todo cobro por transferencia nace a verificar; la rendición del efectivo cierra sin esperarlas.
 * Acá se marca cada una «Entró» o «No entró», con un aviso cuando alguna lleva X días o más sin verificar
 * (X se configura en /configuracion). Si no entró, el admin decide quién la debe. Decisiones del 01/12: un
 * encargado no marca lo que cobró él (R9), lo que cobró un admin sólo lo puede deber el cliente (R8) y, si
 * aparece la plata, el admin deshace el «No entró» con «Apareció la plata» (R7; con «Ver también las ya
 * marcadas»).
 *
 * Decisiones del 22/12: se buscan, se filtran y se marcan varias juntas, y un «Entró» lo deshace sólo un admin, con motivo.
 * Al marcar, NADA cambia de lugar: la marcada queda donde estaba, apagada, hasta cerrar la lista o cambiar «Ver también las
 * ya marcadas». Antes los renglones subían y el toque siguiente caía en la transferencia de al lado. Por eso también el aviso
 * ámbar conserva su alto, y la barra de abajo está siempre.
 */
import { Suspense, useEffect, useRef, useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import { Button } from '../ui/Button'
import { formatPrecio } from '../../utils/formatters'
import { lazyWithReload } from '../../utils/lazyWithReload'
import { useNotification } from '../../contexts/NotificationContext'
import { useSucursal } from '../../contexts/SucursalContext'
import { useAvisosSobreBarra } from '../../hooks/useAvisosSobreBarra'
import {
  useDeshacerEntroMutation,
  useDeshacerNoEntroMutation,
  useMarcarTransferenciaMutation,
  useMarcarTransferenciasEntroMutation,
  useTransferenciasAVerificarQuery,
} from '../../hooks/queries/useTransferenciasAVerificarQuery'
import {
  accionesTransferencia,
  estaPendiente,
  seDevolvioTodo,
  textoAvisoTransferencias,
  textoNoEntroCliente,
  type QuienDebe,
  type TransferenciaAVerificar,
} from '../../utils/transferenciasAVerificar'
import {
  enSuLugar,
  filtrarTransferencias,
  puedeElegirse,
  quienesCobraron,
  SIN_FILTRO_TRANSFERENCIAS,
  textoElegidas,
  textoMarcadas,
  textoNoMarcadas,
  textoNoSeVen,
} from '../../utils/transferenciasEnBloque'
import FilaTransferencia from './FilaTransferencia'
import FiltrosTransferencias from './FiltrosTransferencias'

const ModalTransferenciaNoEntro = lazyWithReload(() => import('../modals/ModalTransferenciaNoEntro'))
const ModalTransferenciaAparecio = lazyWithReload(() => import('../modals/ModalTransferenciaAparecio'))
const ModalDeshacerEntro = lazyWithReload(() => import('../modals/ModalDeshacerEntro'))

/** Con «Deshacer» adentro, el aviso dura lo que lleva leerlo y llegar al botón. */
const DURACION_AVISO_CON_DESHACER = 8000

export interface TransferenciasAVerificarProps {
  esAdmin: boolean
}

/** Lo que se fija al marcar la primera, para que nada se mueva. */
interface Quieta {
  orden: number[]
  marcadas: TransferenciaAVerificar[]
  aviso: string | null
}
const NADA_QUIETO: Quieta = { orden: [], marcadas: [], aviso: null }

const mensaje = (e: unknown, siNo: string): string => (e instanceof Error ? e.message : siNo)

/** Con otra sucursal, lo elegido, lo filtrado y lo recién marcado empiezan de cero. */
export default function TransferenciasAVerificar(props: TransferenciasAVerificarProps) {
  const { currentSucursalId } = useSucursal()
  return <ListaDeTransferencias key={currentSucursalId ?? 'sin-sucursal'} {...props} />
}

function ListaDeTransferencias({ esAdmin }: TransferenciasAVerificarProps) {
  const notify = useNotification()
  const [todas, setTodas] = useState(false)
  const [abierta, setAbierta] = useState(false)
  const [filtro, setFiltro] = useState(SIN_FILTRO_TRANSFERENCIAS)
  const [elegidasIds, setElegidasIds] = useState<ReadonlySet<number>>(new Set())
  const [quieta, setQuieta] = useState<Quieta>(NADA_QUIETO)
  const [noEntro, setNoEntro] = useState<TransferenciaAVerificar | null>(null)
  const [aparecio, setAparecio] = useState<TransferenciaAVerificar | null>(null)
  const [aDeshacer, setADeshacer] = useState<TransferenciaAVerificar | null>(null)
  const { data, isLoading, error } = useTransferenciasAVerificarQuery(todas)
  const marcar = useMarcarTransferenciaMutation()
  const marcarVarias = useMarcarTransferenciasEntroMutation()
  const deshacer = useDeshacerNoEntroMutation()
  const deshacerEntro = useDeshacerEntroMutation()
  // `isPending` llega con el render siguiente: esto frena el segundo toque en el mismo instante.
  const enVuelo = useRef(false)

  // Un «Deshacer» a la vista es siempre el de la última marcada, y se va con la pantalla: afuera no tendría qué abrir.
  const avisoConDeshacer = useRef<number | null>(null)
  const sacarAviso = useRef(notify.removeToast)
  useEffect(() => { sacarAviso.current = notify.removeToast })
  const sacarAvisoConDeshacer = (): void => {
    if (avisoConDeshacer.current != null) sacarAviso.current(avisoConDeshacer.current)
    avisoConDeshacer.current = null
  }
  useEffect(() => sacarAvisoConDeshacer, [])

  const filas = enSuLugar(data?.items ?? [], quieta.orden, quieta.marcadas)
  const visibles = filtrarTransferencias(filas, filtro)
  const visiblesElegibles = visibles.filter(t => puedeElegirse(t, esAdmin))
  // Una elegida que otro marcó mientras tanto deja de contar sola.
  const elegidas = filas.filter(t => elegidasIds.has(t.id) && puedeElegirse(t, esAdmin))
  const idsVisibles = new Set(visibles.map(t => t.id))
  const noSeVen = textoNoSeVen(elegidas.filter(t => !idsVisibles.has(t.id)).length)
  const todasElegidas = visiblesElegibles.length > 0 && visiblesElegibles.every(t => elegidasIds.has(t.id))
  const ocupada = marcar.isPending || marcarVarias.isPending || deshacer.isPending || deshacerEntro.isPending

  const aviso = data ? textoAvisoTransferencias(data.vencidas, data.diasAviso) : null
  const pendientes = data ? data.items.filter(estaPendiente).length : 0

  const elegir = (ids: number[], si: boolean): void => setElegidasIds(antes => {
    const nuevas = new Set(antes)
    ids.forEach(id => (si ? nuevas.add(id) : nuevas.delete(id)))
    return nuevas
  })

  /** Las recién marcadas quedan donde estaban. El orden y el aviso son los de antes de la primera. */
  const dejarEnSuLugar = (marcadas: TransferenciaAVerificar[]): void => {
    const orden = filas.map(t => t.id)
    setQuieta(q => ({
      orden: q.orden.length > 0 ? [...q.orden, ...orden.filter(id => !q.orden.includes(id))] : orden,
      marcadas: [...q.marcadas.filter(t => !marcadas.some(m => m.id === t.id)), ...marcadas],
      aviso: q.aviso ?? aviso,
    }))
  }

  const avisarMarcada = (t: TransferenciaAVerificar): void => {
    sacarAvisoConDeshacer()
    const texto = `Transferencia de ${formatPrecio(t.monto)} de ${t.clienteNombre} marcada «Entró»`
    if (!esAdmin) {
      notify.success(texto)
      return
    }
    avisoConDeshacer.current = notify.success(texto, {
      duration: DURACION_AVISO_CON_DESHACER,
      accion: { texto: 'Deshacer', alTocar: () => setADeshacer(t) },
    })
  }

  const marcarEntro = (t: TransferenciaAVerificar): void => {
    if (enVuelo.current) return
    enVuelo.current = true
    marcar.mutate({ id: t.id, resultado: 'entro' }, {
      onSuccess: () => {
        dejarEnSuLugar([t])
        elegir([t.id], false)
        avisarMarcada(t)
      },
      onError: (e: unknown) => notify.error(mensaje(e, 'No se pudo marcar la transferencia')),
      onSettled: () => { enVuelo.current = false },
    })
  }

  const marcarElegidas = (): void => {
    if (enVuelo.current || elegidas.length === 0) return
    enVuelo.current = true
    const enviadas = elegidas
    marcarVarias.mutate(enviadas.map(t => t.id), {
      onSuccess: r => {
        const entraron = enviadas.filter(t => r.marcadas.includes(t.id) || r.yaEstaban.includes(t.id))
        dejarEnSuLugar(entraron)
        elegir(enviadas.map(t => t.id), false)
        const marcadas = textoMarcadas(r)
        if (enviadas.length === 1 && r.marcadas.length === 1) avisarMarcada(entraron[0])
        else if (marcadas) notify.success(marcadas)
        const nombreDe = (id: number): string => enviadas.find(t => t.id === id)?.clienteNombre ?? `Transferencia ${id}`
        const noMarcadas = textoNoMarcadas(r.noMarcadas, nombreDe)
        // Queda hasta que lo cierren: dice cuál falta y por qué.
        if (noMarcadas) notify.warning(noMarcadas, { persist: true })
      },
      onError: (e: unknown) => notify.error(mensaje(e, 'No se pudieron marcar las transferencias')),
      onSettled: () => { enVuelo.current = false },
    })
  }

  const confirmarNoEntro = (quienDebe: QuienDebe | null, observacion: string): void => {
    if (!noEntro) return
    const t = noEntro
    marcar.mutate({ id: t.id, resultado: 'no_entro', quienDebe, observacion: observacion || null }, {
      onSuccess: (data) => {
        setNoEntro(null)
        notify.success(quienDebe === 'cliente'
          ? textoNoEntroCliente(Number(data?.redondeo_anulado ?? 0) || 0, formatPrecio)
          : quienDebe === 'chofer'
            ? `Se le cargó a ${t.cobradoPorNombre} en su cuenta de Personal`
            : seDevolvioTodo(t) ? 'Marcada «No entró»: ya se había devuelto todo, nadie la debe' : 'Marcada «No entró»: falta que decida un admin')
      },
      onError: (e: unknown) => notify.error(mensaje(e, 'No se pudo marcar la transferencia')),
    })
  }

  const confirmarAparecio = (motivo: string): void => {
    if (!aparecio) return
    deshacer.mutate({ id: aparecio.id, motivo }, {
      onSuccess: () => {
        setAparecio(null)
        notify.success('La transferencia pasó a «Entró»')
      },
      onError: (e: unknown) => notify.error(mensaje(e, 'No se pudo deshacer')),
    })
  }

  const confirmarDeshacer = (motivo: string): void => {
    if (!aDeshacer) return
    const { id } = aDeshacer
    deshacerEntro.mutate({ id, motivo }, {
      onSuccess: () => {
        setQuieta(q => ({ ...q, marcadas: q.marcadas.filter(t => t.id !== id) }))
        setADeshacer(null)
        sacarAvisoConDeshacer()
        notify.success('La transferencia volvió a «A verificar»')
      },
      onError: (e: unknown) => notify.error(mensaje(e, 'No se pudo deshacer')),
    })
  }

  const barra = useRef<HTMLDivElement>(null)
  useAvisosSobreBarra(barra)

  const recienMarcadas = new Set(quieta.marcadas.map(t => t.id))

  return (
    <section className="bg-white dark:bg-gray-800 rounded-lg p-3 shadow-sm text-sm" aria-label="Transferencias a verificar">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          className="text-left font-medium text-gray-800 dark:text-white"
          onClick={() => { setAbierta(a => !a); setQuieta(NADA_QUIETO) }}
          aria-expanded={abierta}
        >
          {`Transferencias a verificar${data ? ` (${pendientes})` : ''}`}
        </button>
        {abierta && (
          <label className="flex items-center gap-1 text-xs text-gray-500 dark:text-gray-400">
            <input type="checkbox" checked={todas} onChange={e => { setTodas(e.target.checked); setQuieta(NADA_QUIETO) }} />
            Ver también las ya marcadas
          </label>
        )}
      </div>

      {(aviso ?? quieta.aviso) && (
        <div
          role={aviso ? 'alert' : undefined}
          className={`mt-2 flex items-start gap-2 rounded-md p-2 ${aviso
            ? 'bg-amber-50 dark:bg-amber-900/30 text-amber-800 dark:text-amber-200'
            : 'bg-gray-50 dark:bg-gray-700/40 text-gray-600 dark:text-gray-300'}`}
        >
          <AlertTriangle className={`w-4 h-4 mt-0.5 shrink-0 ${aviso ? '' : 'invisible'}`} aria-hidden="true" />
          {/* El texto de cuando se marcó la primera sigue ocupando su lugar, sin verse: el aviso no cambia de alto. */}
          <span className="grid">
            {quieta.aviso && <span className="invisible col-start-1 row-start-1" aria-hidden="true">{quieta.aviso}</span>}
            <span className="col-start-1 row-start-1">{aviso ?? 'Ya no queda ninguna atrasada sin verificar.'}</span>
          </span>
        </div>
      )}

      {abierta && (
        <div className="mt-2 space-y-2">
          {isLoading && <p className="text-xs text-gray-500">Cargando…</p>}
          {error && <p className="text-xs text-red-600">No se pudieron cargar las transferencias a verificar.</p>}
          {data && filas.length === 0 && (
            <p className="text-xs text-gray-500 dark:text-gray-400">No hay transferencias para verificar.</p>
          )}
          {filas.length > 0 && (
            <>
              <FiltrosTransferencias filtro={filtro} onChange={setFiltro} cobradores={quienesCobraron(filas, filtro.cobro)} />
              <label className="flex w-fit items-center gap-2 py-2 pl-1.5 text-gray-700 dark:text-gray-300">
                <input
                  type="checkbox"
                  className="h-5 w-5"
                  checked={todasElegidas}
                  disabled={ocupada || visiblesElegibles.length === 0}
                  onChange={e => elegir(visiblesElegibles.map(t => t.id), e.target.checked)}
                />
                {`Elegir todas (${visiblesElegibles.length})`}
              </label>
              {visibles.length === 0 && (
                <p className="text-xs text-gray-500 dark:text-gray-400">Ninguna coincide con lo que buscás.</p>
              )}
              {visibles.map(t => (
                <FilaTransferencia
                  key={t.id}
                  transferencia={t}
                  esAdmin={esAdmin}
                  recienMarcada={recienMarcadas.has(t.id)}
                  elegida={elegidasIds.has(t.id)}
                  ocupada={ocupada}
                  onElegir={si => elegir([t.id], si)}
                  onEntro={() => marcarEntro(t)}
                  onNoEntro={() => setNoEntro(t)}
                  onAparecio={() => setAparecio(t)}
                  onDeshacer={() => setADeshacer(t)}
                />
              ))}
              <div ref={barra} className="sticky bottom-[var(--bottom-nav-h)] z-10 -mx-3 -mb-3 flex min-h-16 items-center justify-between gap-3 rounded-b-lg border-t bg-white px-3 py-2 dark:border-gray-700 dark:bg-gray-800">
                <p className="text-gray-700 dark:text-gray-300" aria-live="polite">
                  {elegidas.length === 0 ? 'Tildá las que ya viste en el banco.' : (
                    <>
                      <span className="font-medium">{textoElegidas(elegidas)}</span>
                      {noSeVen && <span className="block text-xs text-amber-700 dark:text-amber-300">{noSeVen}</span>}
                    </>
                  )}
                </p>
                <Button
                  size="sm" variant="success" className="shrink-0"
                  onClick={marcarElegidas} disabled={ocupada || elegidas.length === 0} loading={marcarVarias.isPending}
                >
                  {elegidas.length === 0 ? 'Marcar como «Entró»' : `Marcar ${elegidas.length} como «Entró»`}
                </Button>
              </div>
            </>
          )}
        </div>
      )}

      {noEntro && (
        <Suspense fallback={null}>
          <ModalTransferenciaNoEntro
            transferencia={noEntro}
            eligeQuienDebe={accionesTransferencia(noEntro, esAdmin).eligeQuienDebe}
            puedeDeberQuienCobro={accionesTransferencia(noEntro, esAdmin).puedeDeberQuienCobro}
            guardando={marcar.isPending}
            onConfirmar={confirmarNoEntro}
            onClose={() => setNoEntro(null)}
          />
        </Suspense>
      )}

      {aparecio && (
        <Suspense fallback={null}>
          <ModalTransferenciaAparecio
            transferencia={aparecio}
            guardando={deshacer.isPending}
            onConfirmar={confirmarAparecio}
            onClose={() => setAparecio(null)}
          />
        </Suspense>
      )}

      {aDeshacer && (
        <Suspense fallback={null}>
          <ModalDeshacerEntro
            transferencia={aDeshacer}
            guardando={deshacerEntro.isPending}
            onConfirmar={confirmarDeshacer}
            onClose={() => setADeshacer(null)}
          />
        </Suspense>
      )}
    </section>
  )
}
