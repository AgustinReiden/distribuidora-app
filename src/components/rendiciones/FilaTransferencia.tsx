/** Un renglón de «Transferencias a verificar»: el tilde, los datos y los botones que van para quien mira. */
import { Button } from '../ui/Button'
import { formatPrecio } from '../../utils/formatters'
import {
  accionesTransferencia,
  textoCargoSinAjustar,
  textoDias,
  textoEstadoTransferencia,
  textoRedondeoAnulado,
  type TransferenciaAVerificar,
} from '../../utils/transferenciasAVerificar'
import { puedeDeshacerEntro, puedeElegirse, textoEntroDeshecho } from '../../utils/transferenciasEnBloque'

export interface FilaTransferenciaProps {
  transferencia: TransferenciaAVerificar
  esAdmin: boolean
  /** Se marcó «Entró» recién, en esta pantalla: queda en su lugar, con su botón apagado. */
  recienMarcada: boolean
  elegida: boolean
  /** Hay una marca viajando: ningún botón ni tilde responde. */
  ocupada: boolean
  onElegir: (elegida: boolean) => void
  onEntro: () => void
  onNoEntro: () => void
  onAparecio: () => void
  onDeshacer: () => void
}

function fechaCorta(iso: string): string {
  return iso.split('-').reverse().join('/')
}

export default function FilaTransferencia({
  transferencia: t, esAdmin, recienMarcada, elegida, ocupada, onElegir, onEntro, onNoEntro, onAparecio, onDeshacer,
}: FilaTransferenciaProps) {
  const acciones = accionesTransferencia(t, esAdmin)
  const quedaEntro = recienMarcada && t.estado === 'entro'
  const deshacerEntro = puedeDeshacerEntro(t, esAdmin)
  const quien = t.marcadaPorNombre ?? (quedaEntro ? 'recién marcada' : null)
  const redondeoAnulado = textoRedondeoAnulado(t.redondeoAnulado, formatPrecio)
  const cargoSinAjustar = textoCargoSinAjustar(t.cargoSinAjustar, formatPrecio)
  const deshecho = textoEntroDeshecho(t)
  const hayBotones = acciones.entro || acciones.noEntro || acciones.deshacer || quedaEntro || deshacerEntro
  return (
    <div
      className={`flex border rounded-lg p-2 ${quedaEntro ? 'bg-green-50 dark:bg-green-900/20' : ''} ${
        t.vencida && t.estado !== 'entro' ? 'border-amber-400 dark:border-amber-600' : 'dark:border-gray-700'}`}
    >
      {/* La columna del tilde está siempre: sin ella, los datos se correrían al marcar. */}
      <div className="w-8 shrink-0">
        {puedeElegirse(t, esAdmin) && (
          <label className="-m-2 flex h-11 w-10 cursor-pointer items-center justify-center">
            <input
              type="checkbox"
              className="h-5 w-5"
              aria-label={`Elegir la transferencia de ${t.clienteNombre}, ${formatPrecio(t.monto)}`}
              checked={elegida}
              disabled={ocupada}
              onChange={e => onElegir(e.target.checked)}
            />
          </label>
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <span className="font-medium text-gray-800 dark:text-white">{formatPrecio(t.monto)}</span>
          <span className={`text-xs ${t.vencida ? 'text-amber-700 dark:text-amber-300 font-medium' : 'text-gray-500 dark:text-gray-400'}`}>
            {`${fechaCorta(t.fecha)} · ${textoDias(t.dias)}`}
          </span>
        </div>
        <p className="text-gray-700 dark:text-gray-300">{`${t.clienteNombre} · cobró ${t.cobradoPorNombre}`}</p>
        <p className="text-xs text-gray-500 dark:text-gray-400">
          {[
            t.pedidos.length > 0 ? `Boleta${t.pedidos.length > 1 ? 's' : ''} ${t.pedidos.map(p => `#${p}`).join(', ')}` : 'A cuenta',
            t.referencia ? `Ref. ${t.referencia}` : null,
            t.montoVivo !== t.monto ? `Sigue cobrado: ${formatPrecio(t.montoVivo)}` : null,
            t.montoDevuelto && t.estado === 'a_verificar' ? `Devolvió ${formatPrecio(t.montoDevuelto)}: si entró, queda a su favor` : null,
          ].filter(Boolean).join(' · ')}
        </p>
        <p className="text-xs text-gray-600 dark:text-gray-300">
          {[textoEstadoTransferencia(t), quien, t.observacion].filter(Boolean).join(' · ')}
        </p>
        {deshecho && <p className="text-xs text-gray-600 dark:text-gray-300">{deshecho}</p>}
        {redondeoAnulado && <p className="text-xs text-gray-600 dark:text-gray-300">{redondeoAnulado}</p>}
        {cargoSinAjustar && <p className="text-xs text-amber-700 dark:text-amber-300">{cargoSinAjustar}</p>}
        {t.cobradoPorMi && !esAdmin && t.estado === 'a_verificar' && (
          <p className="text-xs text-gray-500 dark:text-gray-400">La cobraste vos: la marca otro encargado o un admin.</p>
        )}
        {hayBotones && (
          <div className="mt-2 flex gap-2">
            {(acciones.entro || quedaEntro) && (
              <Button size="sm" variant="success" onClick={onEntro} disabled={ocupada || quedaEntro}>Entró</Button>
            )}
            {acciones.noEntro && (
              <Button size="sm" variant="danger" onClick={onNoEntro} disabled={ocupada}>No entró</Button>
            )}
            {acciones.deshacer && (
              <Button size="sm" variant="secondary" onClick={onAparecio} disabled={ocupada}>Apareció la plata</Button>
            )}
            {deshacerEntro && (
              <Button size="sm" variant="secondary" onClick={onDeshacer} disabled={ocupada}>Deshacer</Button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
