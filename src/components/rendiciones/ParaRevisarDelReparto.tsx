/**
 * «Para revisar», en Rendiciones: lo que el teléfono de los choferes dejó para que decida una persona.
 *
 * Un cobro que no coincidía con lo que tenía la oficina no es plata hasta que un administrador lo decide. Una corrección que
 * mueve plata la acepta también sólo un administrador, y nunca quien hizo la parada. La parada que el sistema no aceptó la da
 * por resuelta un administrador, y no carga nada. El resto lo resuelve cualquiera de la oficina.
 */
import { useId, useState, type ReactElement, type ReactNode } from 'react'
import { useDecidirDelRepartoMutation, useVueltaDelRepartoQuery, type DecisionDelReparto } from '../../hooks/queries/useVueltaDelRepartoQuery'
import { formatFecha } from '../../utils/formatters'
import { hora, plata } from '../../utils/paradaReparto'
import { boletaHoy, cuantosParaDecidir, metodosEnTexto, noDejado, paradaEnTexto, PORQUE_PARA_REVISAR, PORQUE_SIN_APLICAR, QUE_CORRIGE, telefonosConNoticias } from '../../utils/vueltaDelReparto'
import ModalBase from '../modals/ModalBase'
import { Button } from '../ui/Button'

interface Decision {
  titulo: string
  /** Qué va a pasar. */
  explica: string
  pideMotivo: boolean
  llamar: (motivo: string) => DecisionDelReparto
}
/** Con esto la lista que se miraba ya no vale: hay que volver a mirarla, no insistir. */
const YA_NO_VALE = new Set(['cambio', 'ya_resuelto', 'ya_resuelta'])

function VentanaDecidir({ decision: d, onClose, onListo }: { decision: Decision; onClose: () => void; onListo: () => void }): ReactElement {
  const id = useId()
  const [motivo, setMotivo] = useState('')
  const decidir = useDecidirDelRepartoMutation()
  const error = decidir.error as (Error & { hint?: unknown }) | null
  const vencida = YA_NO_VALE.has(String(error?.hint))
  return (
    <ModalBase title={d.titulo} onClose={onClose} maxWidth="max-w-md">
      <div className="space-y-3 p-4 text-sm text-gray-700 dark:text-gray-300">
        <p>{d.explica}</p>
        {d.pideMotivo && (
          <div>
            <label htmlFor={id} className="mb-1 block font-medium">¿Por qué?</label>
            <textarea id={id} rows={2} maxLength={300} value={motivo} onChange={e => { setMotivo(e.target.value) }}
              className="w-full resize-none rounded-lg border px-3 py-2 dark:border-gray-600 dark:bg-gray-700 dark:text-white" />
          </div>
        )}
        {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-800 dark:bg-red-950 dark:text-red-200">{error.message}</p>}
      </div>
      <div className="flex items-center justify-end gap-2 border-t bg-gray-50 p-4 dark:border-gray-700 dark:bg-gray-800">
        <Button variant="ghost" size="md" onClick={onClose} disabled={decidir.isPending}>{vencida ? 'Volver a mirarla' : 'Cancelar'}</Button>
        <Button variant="primary" size="md" loading={decidir.isPending} disabled={decidir.isPending || vencida || (d.pideMotivo && !motivo.trim())}
          onClick={() => { decidir.mutate(d.llamar(motivo.trim()), { onSuccess: onListo }) }}>Confirmar</Button>
      </div>
    </ModalBase>
  )
}

function Item({ quien, cliente, boletas, fecha, children, botones }: { quien: string | null; cliente: string | null; boletas: number[]; fecha: string; children: ReactNode; botones?: ReactNode }): ReactElement {
  return (
    <li className="border-t border-amber-200 py-3 first:border-t-0 dark:border-amber-900">
      <p className="font-semibold text-gray-900 dark:text-gray-100">{cliente ?? 'Cliente'} <span className="font-normal text-gray-600 dark:text-gray-400">{`${boletas.length ? `· boleta ${boletas.map(b => `#${b}`).join(', ')} ` : ''}· ${quien ?? 'Chofer'} · ${formatFecha(fecha)}`}</span></p>
      <div className="mt-1 space-y-0.5 text-sm text-gray-700 dark:text-gray-300">{children}</div>
      {botones && <div className="mt-2 flex flex-wrap gap-2">{botones}</div>}
    </li>
  )
}
const Aviso = ({ children }: { children: ReactNode }): ReactElement => <p className="font-medium text-amber-800 dark:text-amber-300">{children}</p>
const SOLO_ADMIN = 'Lo decide un administrador.'

export default function ParaRevisarDelReparto({ esAdmin, usuarioId, onResuelto }: { esAdmin: boolean; usuarioId: string | null; onResuelto: () => void }): ReactElement | null {
  const { data: v, isError, refetch } = useVueltaDelRepartoQuery()
  const [decision, setDecision] = useState<Decision | null>(null)
  if (isError && !v) {
    return (
      <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
        No se pudo ver lo que el reparto dejó para revisar. <Button variant="ghost" size="sm" onClick={() => { void refetch() }}>Reintentar</Button>
      </p>
    )
  }
  const telefonos = v ? telefonosConNoticias(v) : []
  const cuantos = v ? cuantosParaDecidir(v) : 0
  const boton = (texto: string, d: Omit<Decision, 'titulo'>): ReactElement => <Button key={texto} variant="secondary" size="sm" onClick={() => { setDecision({ titulo: texto, ...d }) }}>{texto}</Button>
  const sacar = (parada_id: number, explica: string): ReactElement => boton('Sacar de la lista', {
    explica, pideMotivo: true, llamar: m => ({ rpc: 'resolver_parada_pendiente', args: { p_parada_id: parada_id, p_aplicar: false, p_motivo: m } }),
  })

  return (
    <>
      {v && (cuantos > 0 || telefonos.length > 0) && (
        <section aria-label="Para revisar" className="rounded-xl border border-amber-300 bg-amber-50/60 p-4 dark:border-amber-800 dark:bg-amber-950/30">
          <h2 className="text-lg font-bold text-gray-900 dark:text-gray-100">Para revisar{cuantos > 0 && ` (${cuantos})`}</h2>
          {cuantos === 0 && <p className="text-sm text-gray-700 dark:text-gray-300">Del reparto no quedó nada para decidir.</p>}
          <ul>
            {v.cobros_para_revisar.map(c => (
              <Item key={`c${c.id}`} quien={c.cobrado_por_nombre} cliente={c.cliente_nombre} boletas={c.pedido_ids} fecha={c.fecha} botones={esAdmin && (
                <>
                  {boton('Es la misma plata', { explica: `No se suma: los ${plata(c.monto)} que mandó el chofer ya están cargados, o no son un cobro.`, pideMotivo: true, llamar: m => ({ rpc: 'resolver_cobro_para_revisar', args: { p_id: c.id, p_decision: 'descartar', p_motivo: m, p_huella: c.huella } }) })}
                  {boton('Es otra plata', { explica: `Entran ${plata(c.monto)} como un cobro de ${c.cobrado_por_nombre ?? 'el chofer'}, en la caja de ese día. Si esa caja ya cerró, van a la de hoy.`, pideMotivo: true, llamar: m => ({ rpc: 'resolver_cobro_para_revisar', args: { p_id: c.id, p_decision: 'aceptar', p_motivo: m, p_huella: c.huella } }) })}
                </>
              )}>
                <p>{`El chofer mandó ${metodosEnTexto(c.metodos)}${c.referencia ? ` (ref. ${c.referencia})` : ''}. `}<b>Todavía no está en ninguna caja.</b></p>
                <p>{c.motivos.map(m => PORQUE_PARA_REVISAR[m] ?? m).join('. ')}.{c.ya_cargado > 0 && ` Ya hay cargados ${plata(c.ya_cargado)}.`}</p>
                {c.diferencia_caja != null && c.diferencia_caja !== 0 && <Aviso>{`En la caja de ese día ${c.diferencia_caja > 0 ? 'sobraron' : 'faltaron'} ${plata(Math.abs(c.diferencia_caja))}.`}</Aviso>}
                {!esAdmin && <p>{SOLO_ADMIN}</p>}
              </Item>
            ))}
            {v.paradas_rechazadas?.map(p => (
              <Item key={`r${p.id}`} quien={p.chofer_nombre} cliente={p.cliente_nombre} boletas={p.pedido_id == null ? [] : [p.pedido_id]} fecha={p.fecha} botones={esAdmin && boton('Dar por resuelta', {
                explica: 'No se carga nada: ni la entrega ni el cobro. Hacelo si ya lo cargaste a mano o si no corresponde. El chofer lee lo que escribas.',
                pideMotivo: true, llamar: m => ({ rpc: 'resolver_parada_rechazada', args: { p_id: p.id, p_motivo: m } }),
              })}>
                <p><b>El sistema no aceptó esta parada:</b> {p.error.replace(/\.$/, '')}.</p>
                <p>{p.resultado && p.cobro ? `El chofer había puesto: ${paradaEnTexto({ ...p, resultado: p.resultado, cobro: p.cobro }, v.productos)}.` : 'No se entiende qué había puesto: preguntale al chofer.'}{p.nota && ` «${p.nota}»`} <b>No está cargado.</b></p>
                {p.boleta && <p>{`Hoy la boleta está ${boletaHoy(p.boleta)}.`}</p>}
                {p.cobro?.tipo === 'pago' && (p.boleta?.debe ?? 0) > 0 && <Aviso>Si cobró de verdad, cargá el cobro en la boleta antes de darla por resuelta.</Aviso>}
                {!esAdmin && <p>{SOLO_ADMIN}</p>}
              </Item>
            ))}
            {v.correcciones.map(k => {
              const suya = k.chofer_id === usuarioId
              const puede = !suya && (esAdmin || !k.mueve_plata)
              return (
                <Item key={`k${k.id}`} quien={k.chofer_nombre} cliente={k.cliente_nombre} boletas={[k.pedido_id]} fecha={k.fecha} botones={!suya && (
                  <>
                    {puede && boton('Aceptar', {
                      explica: k.despues ? `Queda como dice que fue: ${paradaEnTexto(k.despues, v.productos)}.` : 'La parada se deshace entera: el pedido vuelve a quedar sin entregar y el cobro se anula.',
                      pideMotivo: false, llamar: () => ({ rpc: 'resolver_correccion_parada', args: { p_correccion_id: k.id, p_aceptar: true, p_motivo: null, p_huella: k.huella } }),
                    })}
                    {puede && boton('No aceptar', { explica: 'Queda como estaba. El chofer lee lo que escribas.', pideMotivo: true, llamar: m => ({ rpc: 'resolver_correccion_parada', args: { p_correccion_id: k.id, p_aceptar: false, p_motivo: m, p_huella: k.huella } }) })}
                  </>
                )}>
                  <p><b>{`Pide corregir: ${QUE_CORRIGE[k.motivo]}.`}</b>{k.nota && ` «${k.nota}»`}</p>
                  <p>Había anotado: {paradaEnTexto(k.antes, v.productos)}.</p>
                  <p>{k.despues ? `Dice que fue: ${paradaEnTexto(k.despues, v.productos)}.` : 'Si se acepta, se deshace entera: la entrega y el cobro.'}</p>
                  {k.efectivo_despues < k.efectivo_antes && <Aviso>Baja el efectivo: llamá al cliente antes de aceptar.</Aviso>}
                  {k.cargado_despues > 0 && <Aviso>{`Después de la parada se cargaron ${plata(k.cargado_despues)}: puede ser la misma plata.`}</Aviso>}
                  {suya ? <p>Es una parada tuya: la resuelve otra persona.</p> : !puede && <p>Mueve plata. {SOLO_ADMIN}</p>}
                </Item>
              )
            })}
            {v.entregas_sin_aplicar.map(p => (
              <Item key={`e${p.parada_id}`} quien={p.chofer_nombre} cliente={p.cliente_nombre} boletas={[p.pedido_id]} fecha={p.fecha} botones={(
                <>
                  {boton('Marcar la entrega', { explica: p.resultado === 'entregado' ? `El pedido queda entregado como lo cargó el chofer${p.no_entregado?.length ? `, y se descuenta lo que no dejó: ${noDejado(p.no_entregado, v.productos)}` : ''}.` : 'El pedido queda sin entregar, con el motivo que puso el chofer.', pideMotivo: false, llamar: () => ({ rpc: 'resolver_parada_pendiente', args: { p_parada_id: p.parada_id, p_aplicar: true, p_motivo: null } }) })}
                  {sacar(p.parada_id, 'La entrega no se marca. Hacelo si ya la cargaste a mano o no corresponde.')}
                </>
              )}>
                <p>{p.resultado === 'entregado' ? 'El chofer la entregó' : 'El chofer no la pudo entregar'}, y no se pudo marcar: {(PORQUE_SIN_APLICAR[p.motivo ?? ''] ?? p.detalle ?? 'no se sabe por qué').replace(/\.$/, '')}.</p>
                {(p.no_entregado?.length ?? 0) > 0 && <p>{`No dejó ${noDejado(p.no_entregado, v.productos)}.`}</p>}
                {p.cobro?.estado === 'para_revisar' && <p>También tiene un cobro para revisar.</p>}
              </Item>
            ))}
            {v.cobros_en_hoja.map(p => (
              <Item key={`h${p.parada_id}`} quien={p.chofer_nombre} cliente={p.cliente_nombre} boletas={[p.pedido_id]} fecha={p.fecha} botones={sacar(p.parada_id, 'Hacelo si en la hoja no hay ningún cobro. Si lo hay, cargalo en la boleta y sale solo de esta lista.')}>
                <p>El cobro está en la hoja de papel: falta cargarlo en la boleta.{p.nota && ` «${p.nota}»`}</p>
              </Item>
            ))}
          </ul>
          {telefonos.length > 0 && (
            <ul aria-label="Teléfonos" className="mt-2 border-t border-amber-200 pt-2 text-sm text-gray-700 dark:border-amber-900 dark:text-gray-300">
              {telefonos.map(t => <li key={t.chofer_id}><b>{t.chofer_nombre ?? 'Chofer'}</b>{`: último contacto ${hora(t.ultimo_contacto!)} h · ${t.sin_mandar} sin mandar · ${t.sin_marcar} sin marcar`}</li>)}
            </ul>
          )}
        </section>
      )}
      {decision && <VentanaDecidir decision={decision} onClose={() => { setDecision(null) }} onListo={() => { setDecision(null); onResuelto() }} />}
    </>
  )
}
