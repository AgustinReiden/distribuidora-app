/**
 * «Copiar las de <mes anterior>» (auditoría 10-6): la lista de lo que se va a crear, editable, antes
 * de guardar. Se guarda todo junto o nada (`copiar_metas_preventista`).
 *
 * Lo tipeado y lo sacado van aparte de la lista: si la lista se vuelve a leer (un guardado que falló,
 * algo que cambió) no se pierde. Lo tipeado va atado a la versión de la meta: si otra persona la cambió,
 * el número era para otra cosa y se vuelve a ver el suyo.
 */
import { useRef, useState } from 'react';
import { AlertCircle, Check, Trash2 } from 'lucide-react';
import ModalBase from './ModalBase';
import { Button } from '../ui/Button';
import NumberInput from '../ui/NumberInput';
import { AvisoCamposEnRojo } from '../ui/AvisoCamposEnRojo';
import { RegistroIlegiblesContext, useRegistroIlegibles } from '../../hooks/useRegistroIlegibles';
import { useCopiarMetasPreventistaMutation } from '../../hooks/queries';
import { useSucursal } from '../../contexts/SucursalContext';
import { useNotification } from '../../contexts/NotificationContext';
import { moverMes, nombreMes, type CopiaMetas, type MetaACopiar } from '../../utils/copiaMetas';

export interface ModalCopiarMetasProps {
  /** Mes destino, 'YYYY-MM-01'. */
  periodo: string;
  copia: CopiaMetas;
  onClose: () => void;
}

export default function ModalCopiarMetas({ periodo, copia, onClose }: ModalCopiarMetasProps) {
  const { currentSucursalId } = useSucursal();
  const notify = useNotification();
  const copiarMut = useCopiarMetasPreventistaMutation();
  // Los campos de número en rojo frenan el guardado.
  const ilegibles = useRegistroIlegibles();
  const [valores, setValores] = useState<Record<string, number>>({});
  const [sacadas, setSacadas] = useState<Set<number>>(() => new Set());
  const [error, setError] = useState('');
  // El segundo toque puede llegar antes de que el botón se apague.
  const enviando = useRef(false);

  const mes = nombreMes(periodo);
  const filas = copia.aCopiar.filter(m => !sacadas.has(m.origenId));
  const clave = (m: MetaACopiar): string => `${m.origenId}|${m.version ?? ''}`;

  const guardar = async (): Promise<void> => {
    if (ilegibles.hay || enviando.current || filas.length === 0 || currentSucursalId == null) return;
    enviando.current = true;
    setError('');
    try {
      const { creadas, ya_estaban: yaEstaban } = await copiarMut.mutateAsync({
        sucursalId: currentSucursalId,
        periodo,
        metas: filas.map(m => ({ origenId: m.origenId, valorObjetivo: valores[clave(m)] ?? m.valor, version: m.version })),
      });
      const cargadas = creadas === 1 ? `Se cargó 1 objetivo para ${mes}` : `Se cargaron ${creadas} objetivos para ${mes}`;
      notify.success(yaEstaban > 0 ? `${cargadas}. ${yaEstaban} ya estaban y no se tocaron.` : `${cargadas}.`);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudieron guardar los objetivos');
    } finally {
      enviando.current = false;
    }
  };

  return (
    <RegistroIlegiblesContext.Provider value={ilegibles.registro}>
      {/* Cerrar en medio del guardado escondía el rechazo; cerrar sin guardar perdía lo corregido. */}
      <ModalBase
        title={`Copiar las de ${nombreMes(moverMes(periodo, -1))}`}
        onClose={onClose}
        maxWidth="max-w-2xl"
        guardando={copiarMut.isPending}
        hayCambios={sacadas.size > 0 || Object.keys(valores).length > 0}
      >
        <div className="p-4 space-y-3">
          <p className="text-sm text-gray-600 dark:text-gray-300">
            Se van a cargar para {mes} {periodo.slice(0, 4)}. Cambiá un número o sacá las que no van; hasta que no
            guardes, no se crea nada.
          </p>

          {filas.length === 0 ? (
            <p className="text-sm text-gray-500 dark:text-gray-400">No queda nada para copiar.</p>
          ) : (
            <ul className="border dark:border-gray-600 rounded-lg divide-y dark:divide-gray-700">
              {filas.map(m => {
                const nombre = `${m.persona} · ${m.etiqueta}`;
                const dePlata = m.tipo === 'facturacion';
                return (
                  <li key={m.origenId} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                    <span className="flex-1 min-w-40 text-sm dark:text-white">
                      {nombre}
                      {m.aviso && <span className="block text-xs text-amber-700 dark:text-amber-300">{m.aviso}</span>}
                    </span>
                    <span className="flex items-center gap-1.5 ml-auto">
                      <span className="text-xs text-gray-500 dark:text-gray-400">
                        {dePlata ? '$' : m.tipo === 'unidades' ? 'u' : 'clientes'}
                      </span>
                      <NumberInput
                        value={valores[clave(m)] ?? m.valor}
                        onChange={v => setValores(prev => ({ ...prev, [clave(m)]: v }))}
                        commitOnChange
                        integer={!dePlata}
                        min={dePlata ? 0.01 : 1}
                        motivoMin="Tiene que ser mayor que 0"
                        motivoVacio="Poné el objetivo o sacala"
                        aria-label={`Objetivo de ${nombre}`}
                        className="w-32 px-3 py-2 border rounded-lg bg-white dark:bg-gray-700 dark:border-gray-600 dark:text-white text-sm text-right"
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="iconSm"
                        onClick={() => setSacadas(prev => new Set(prev).add(m.origenId))}
                        disabled={copiarMut.isPending}
                        aria-label={`Sacar ${nombre}`}
                        title="Sacar de la copia"
                        className="text-red-500 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20"
                      >
                        <Trash2 className="w-4 h-4" />
                      </Button>
                    </span>
                  </li>
                );
              })}
            </ul>
          )}

          {copia.noSeCopian.length > 0 && (
            <div>
              <h3 id="metas-no-se-copian" className="text-sm font-semibold dark:text-white mb-1">No se copian</h3>
              <ul aria-labelledby="metas-no-se-copian" className="text-sm space-y-1 text-gray-600 dark:text-gray-400">
                {copia.noSeCopian.map(m => (
                  <li key={m.origenId}>
                    {m.persona} · {m.etiqueta}: {m.motivo}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {error && (
            <div role="alert" className="flex items-start gap-2 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg text-sm text-red-700 dark:text-red-300">
              <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <AvisoCamposEnRojo />
          <Button
            type="button"
            variant="primary"
            size="md"
            onClick={guardar}
            disabled={filas.length === 0 || copiarMut.isPending || ilegibles.hay}
            loading={copiarMut.isPending}
            className="w-full gap-1.5"
          >
            {!copiarMut.isPending && <Check className="w-4 h-4" />}
            {filas.length === 1 ? 'Guardar 1 meta' : `Guardar ${filas.length} metas`}
          </Button>
        </div>

        <div className="p-4 border-t dark:border-gray-600 flex justify-end">
          <Button type="button" variant="ghost" size="md" onClick={onClose} disabled={copiarMut.isPending}>
            Cerrar
          </Button>
        </div>
      </ModalBase>
    </RegistroIlegiblesContext.Provider>
  );
}
