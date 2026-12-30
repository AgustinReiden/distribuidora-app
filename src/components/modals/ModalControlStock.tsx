/**
 * ModalControlStock
 *
 * Control de stock por planilla:
 *  - Descargar planilla (Excel) filtrando por categoría (admin y encargado).
 *  - Cargar planilla completada para ajustar stock (solo admin). Parsea, matchea
 *    productos por código/nombre, muestra preview de diferencias y aplica via RPC.
 *
 * Regla clave: solo se ajustan los ítems con "Stock Real" cargado en la planilla.
 * Las filas vacías se omiten (no se pisa a 0 un ítem no controlado).
 *
 * #1254: el conteo se aplica como diferencia contra lo que "Tiene que haber" en el
 * depósito (stock + vendido que todavía no salió, ver utils/controlStockDeposito),
 * sobre el stock de ahora. Si en el medio entró o salió mercadería, ese producto no
 * se aplica y se cuenta de nuevo (utils/controlStockPreview). Un conteo que no es un
 * entero ≥ 0, un producto repetido o un código de otro producto traban la carga: se
 * corrige la planilla, no se redondea ni se aplica a medias.
 *
 * Al bajar y al subir se lee el servidor, nunca la lista de la pantalla. Y si algo de
 * lo elegido va en los camiones de hoy, se pregunta si ya salieron (el sistema no sabe
 * la hora): la respuesta viaja en el archivo.
 *
 * #1295: cada planilla se aplica una vez (su "ID de planilla"). Si ya se cargó,
 * se avisa antes de aplicar en vez del aviso de "el stock cambió", que era su
 * propia carga. Lo que se rechazó se cuenta de nuevo con una planilla nueva.
 */
import { useState, useMemo, useRef, useEffect, memo } from 'react';
import { Download, Upload, Loader2, AlertTriangle, CheckCircle2, FileSpreadsheet, X } from 'lucide-react';
import ModalBase from './ModalBase';
import { Button } from '../ui/Button';
import { formatFecha } from './utils';
import { exportControlStock, readControlStockPlanilla, type ControlStockFilaInvalida } from '../../utils/excel';
import { armarPreviewControlStock, type PreviewControlStock } from '../../utils/controlStockPreview';
import { fechaLocalISO } from '../../utils/formatters';
import { QUE_SE_CUENTA, camionesSalieronAl, hayQuePreguntarPorCamiones, type ProductoPlanillaControlStock } from '../../utils/controlStockDeposito';
import { plataDelConteo } from '../../utils/plataDelConteo';
import type { ProductoDB } from '../../types';
import {
  leerPlanillaControlStock,
  useBuscarCargaPreviaPlanilla,
  type AjusteControlStock,
  type AplicarControlStockInput,
  type AplicarControlStockResult,
  type CargaPreviaPlanilla,
} from '../../hooks/queries/useControlStockQuery';

export interface ModalControlStockProps {
  productos: ProductoDB[];
  /** Si el usuario puede cargar la planilla (aplicar ajustes). Solo admin. */
  puedeCargar: boolean;
  /** Aplica los ajustes via RPC. Devuelve el resumen de la sesión. */
  onAplicar: (planilla: AplicarControlStockInput) => Promise<AplicarControlStockResult>;
  aplicando: boolean;
  onClose: () => void;
}

const SIN_CATEGORIA = 'Sin categoría';
const catDe = (p: { categoria?: string | null }): string => (p.categoria || '').trim() || SIN_CATEGORIA;

type Preview = PreviewControlStock & {
  planillaId: string;
  camionesSalieron: boolean;
  /** El día en que se armó: si se aplica otro día, los camiones de hoy ya son otros. */
  vistaEl: string;
  invalidas: ControlStockFilaInvalida[];
  /** La sesión que ya aplicó esta planilla: no se vuelve a aplicar. */
  cargaPrevia: CargaPreviaPlanilla | null;
};

/** Lo que contestó el servidor, con lo que se le mandó: para nombrar cada producto que rechazó. */
interface Resultado extends AplicarControlStockResult {
  mandados: PreviewControlStock['cambios'];
  /** Los que no se mandaron porque se habían movido. */
  recontar: PreviewControlStock['recontar'];
}

const mensajeDe = (e: unknown, generico: string): string => (e instanceof Error && e.message) || generico;

const ModalControlStock = memo(function ModalControlStock({ productos, puedeCargar, onAplicar, aplicando, onClose }: ModalControlStockProps) {
  const categoriasDisponibles = useMemo(() => {
    const set = new Set<string>();
    productos.forEach(p => set.add(catDe(p)));
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [productos]);

  const [categoriasSel, setCategoriasSel] = useState<Set<string>>(() => new Set(categoriasDisponibles));
  const [descargando, setDescargando] = useState(false);
  const [preguntaCamiones, setPreguntaCamiones] = useState(false);
  const [errorDescarga, setErrorDescarga] = useState<string | null>(null);
  const preguntaRef = useRef<HTMLDivElement>(null);
  const descargarRef = useRef<HTMLButtonElement>(null);
  const devolverFoco = useRef(false);

  const [parseando, setParseando] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [resultado, setResultado] = useState<Resultado | null>(null);
  const buscarCargaPrevia = useBuscarCargaPreviaPlanilla();

  const productosFiltrados = useMemo(
    () => productos.filter(p => categoriasSel.has(catDe(p))),
    [productos, categoriasSel]
  );

  // El foco va a la pregunta y no a una respuesta: un Enter de más no contesta. Al contestarla o cancelarla
  // vuelve al botón; si la cerró un cambio de categorías, se queda en la categoría.
  useEffect(() => {
    if (preguntaCamiones) preguntaRef.current?.focus();
    else if (devolverFoco.current) descargarRef.current?.focus();
    devolverFoco.current = false;
  }, [preguntaCamiones]);
  const cerrarPregunta = (): void => {
    devolverFoco.current = preguntaCamiones;
    setPreguntaCamiones(false);
  };

  const elegirCategorias = (elegir: (antes: Set<string>) => Set<string>): void => {
    setCategoriasSel(elegir);
    // La pregunta era por lo elegido antes.
    setPreguntaCamiones(false);
    setErrorDescarga(null);
  };
  const toggleCategoria = (cat: string): void => {
    elegirCategorias(prev => {
      const next = new Set(prev);
      if (next.has(cat)) next.delete(cat); else next.add(cat);
      return next;
    });
  };
  const seleccionarTodas = (): void => elegirCategorias(() => new Set(categoriasDisponibles));
  const seleccionarNinguna = (): void => elegirCategorias(() => new Set());

  // Un producto recién cargado puede traer una categoría que la pantalla todavía no tiene:
  // con todas elegidas entra igual.
  const elegido = (p: ProductoPlanillaControlStock): boolean =>
    categoriasSel.size === categoriasDisponibles.length || categoriasSel.has(catDe(p));

  /** `camionesSalieron` null: todavía no se preguntó. Al contestar se vuelve a leer: pudo pasar un rato. */
  const descargar = async (camionesSalieron: boolean | null): Promise<void> => {
    if (productosFiltrados.length === 0) return;
    setErrorDescarga(null);
    setDescargando(true);
    try {
      const planilla = await leerPlanillaControlStock();
      const elegidos = planilla.productos.filter(elegido);
      if (elegidos.length === 0) throw new Error('No hay productos en esas categorías.');
      if (camionesSalieron === null && hayQuePreguntarPorCamiones(elegidos)) {
        setPreguntaCamiones(true);
        return;
      }
      await exportControlStock({ ...planilla, productos: elegidos }, camionesSalieron ?? true);
      cerrarPregunta();
    } catch (e) {
      setErrorDescarga(mensajeDe(e, 'Intentá de nuevo.'));
    } finally {
      setDescargando(false);
    }
  };

  const handleArchivo = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    setParseError(null);
    setPreview(null);
    setResultado(null);
    setParseando(true);
    try {
      const { planillaId, sucursalId, sucursal, dia, camionesSalieron: respuesta, filas, invalidas } = await readControlStockPlanilla(file);
      if (filas.length === 0 && invalidas.length === 0) {
        setParseError('La planilla no tiene ninguna fila con "Stock Real" cargado.');
        return;
      }
      // Lo que hay ahora: dice qué se movió desde la descarga. Sin señal no se sigue.
      const ahora = await leerPlanillaControlStock();
      if (Number(ahora.sucursal_id) !== sucursalId) {
        setParseError(
          `Esta planilla es de ${sucursal || 'otra sucursal'} y estás en ${ahora.sucursal}: no se aplica nada. ` +
          'Cambiá de sucursal para cargarla.',
        );
        return;
      }
      const camionesSalieron = camionesSalieronAl(fechaLocalISO(new Date(ahora.leida_at)), { dia, camionesSalieron: respuesta });
      // Sin conexión no se sabe: decide la RPC, que la rechaza igual.
      const cargaPrevia = await buscarCargaPrevia(planillaId).catch(() => null);
      setPreview({
        ...armarPreviewControlStock(filas, ahora.productos, camionesSalieron),
        planillaId, camionesSalieron, vistaEl: fechaLocalISO(), invalidas, cargaPrevia,
      });
    } catch (e) {
      setParseError(mensajeDe(e, 'No se pudo leer la planilla.'));
    } finally {
      setParseando(false);
    }
  };

  const cambios = preview?.cambios ?? [];
  const paraAjustar = cambios.filter(c => !c.quedaNegativo).length;
  const recontar = preview?.recontar ?? [];
  const cargaPrevia = preview?.cargaPrevia ?? null;
  const corregir = !!preview && (preview.invalidas.length > 0 || preview.repetidos.length > 0 || preview.codigosDeOtro.length > 0);
  const trabado = corregir || !!cargaPrevia;

  const handleAplicar = async (): Promise<void> => {
    if (!preview || paraAjustar === 0 || trabado) return;
    const ajustes: AjusteControlStock[] = cambios.map(c => ({
      producto_id: String(c.producto.producto_id),
      stock_real: c.stockReal,
      stock_planilla: c.stockPlanilla,
      tiene_que_haber: c.tieneQueHaber,
    }));
    const camionesSalieron = camionesSalieronAl(fechaLocalISO(), { dia: preview.vistaEl, camionesSalieron: preview.camionesSalieron });
    const res = await onAplicar({ planillaId: preview.planillaId, ajustes, camionesSalieron });
    setResultado({ ...res, mandados: cambios, recontar });
    setPreview(null);
  };

  const mandado = (productoId: number) =>
    resultado?.mandados.find(c => String(c.producto.producto_id) === String(productoId));
  const nombreDe = (productoId: number): string => mandado(productoId)?.producto.nombre ?? `Producto ${productoId}`;
  // Los que ya se habían movido al subirla y los que encontró el servidor al aplicar.
  const seMovieron = resultado ? [
    ...resultado.recontar.map(x => ({ id: String(x.producto.producto_id), nombre: x.producto.nombre })),
    ...resultado.rechazados.filter(x => x.motivo === 'se_movio').map(x => ({ id: String(x.producto_id), nombre: nombreDe(x.producto_id) })),
  ] : [];
  const negativos = resultado?.rechazados.filter(x => x.motivo !== 'se_movio') ?? [];

  return (
    <ModalBase
      title="Control de stock"
      onClose={onClose}
      maxWidth="max-w-2xl"
      onEscapeKeyDown={e => {
        // Con la pregunta abierta, Escape la cancela a ella y no a toda la ventana.
        if (!preguntaCamiones) return;
        e.preventDefault();
        if (!descargando) cerrarPregunta();
      }}
    >
      <div className="p-4 space-y-5 max-h-[70vh] overflow-y-auto">
        {/* ── Descargar ── */}
        <section>
          <div className="flex items-center gap-2 mb-2">
            <FileSpreadsheet className="w-5 h-5 text-amber-600" />
            <h3 className="font-medium text-gray-800 dark:text-gray-100">Descargar planilla</h3>
          </div>
          <p className="text-sm text-gray-700 dark:text-gray-200 mb-1">{QUE_SE_CUENTA}</p>
          <p className="text-xs text-gray-500 dark:text-gray-400 mb-2">
            Elegí qué categorías contar; el resto no se toca. Bajá la planilla, contá y subila el mismo día.
          </p>

          <div className="flex items-center gap-3 mb-2 text-xs">
            <Button type="button" onClick={seleccionarTodas} disabled={descargando} variant="ghost" size="sm" className="text-blue-600 dark:text-blue-400 hover:underline">Todas</Button>
            <Button type="button" onClick={seleccionarNinguna} disabled={descargando} variant="ghost" size="sm" className="text-blue-600 dark:text-blue-400 hover:underline">Ninguna</Button>
            <span className="text-gray-400">{categoriasSel.size}/{categoriasDisponibles.length} categorías · {productosFiltrados.length} productos</span>
          </div>

          <div className="max-h-40 overflow-y-auto border rounded-lg dark:border-gray-600 p-2 grid grid-cols-1 sm:grid-cols-2 gap-1">
            {categoriasDisponibles.map(cat => (
              <label key={cat} className="flex items-center gap-2 px-2 py-1 rounded hover:bg-gray-50 dark:hover:bg-gray-700 cursor-pointer">
                <input type="checkbox" checked={categoriasSel.has(cat)} onChange={() => toggleCategoria(cat)} disabled={descargando} className="rounded" />
                <span className="text-sm dark:text-gray-200 truncate">{cat}</span>
              </label>
            ))}
          </div>

          {preguntaCamiones ? (
            <div
              ref={preguntaRef}
              tabIndex={-1}
              role="group"
              aria-labelledby="pregunta-camiones"
              aria-describedby="pregunta-camiones-ayuda"
              className="mt-3 rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-900/20 dark:border-amber-700 p-3 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
            >
              <p id="pregunta-camiones" className="font-medium text-gray-800 dark:text-gray-100">
                ¿Los camiones de hoy ya salieron?
              </p>
              <p id="pregunta-camiones-ayuda" className="text-xs text-gray-600 dark:text-gray-300 mt-0.5 mb-3">
                Si ya salieron, lo que llevan no se cuenta. Si todavía están en el depósito, se cuenta también lo que tienen cargado.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" variant="secondary" size="lg" disabled={descargando} onClick={() => void descargar(true)}>
                  Ya salieron
                </Button>
                <Button type="button" variant="secondary" size="lg" disabled={descargando} onClick={() => void descargar(false)}>
                  Todavía no
                </Button>
                {descargando
                  ? <Loader2 className="w-5 h-5 animate-spin text-amber-600" aria-label="Descargando" />
                  : <Button type="button" variant="ghost" size="lg" onClick={cerrarPregunta}>Cancelar</Button>}
              </div>
            </div>
          ) : (
            <button
              ref={descargarRef}
              type="button"
              onClick={() => void descargar(null)}
              disabled={descargando || productosFiltrados.length === 0}
              className="mt-3 inline-flex items-center gap-2 px-4 py-2 bg-amber-600 text-white rounded-lg hover:bg-amber-700 disabled:bg-gray-400 disabled:cursor-not-allowed font-medium"
            >
              {descargando ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
              Descargar planilla
            </button>
          )}

          {errorDescarga && (
            <div role="alert" className="mt-2 flex items-start gap-2 text-sm text-rose-600 dark:text-rose-300">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              <span><span className="font-medium">No se pudo descargar la planilla.</span> {errorDescarga}</span>
            </div>
          )}
        </section>

        {/* ── Cargar (solo admin) ── */}
        {puedeCargar && (
          <section className="border-t pt-4 dark:border-gray-700">
            <div className="flex items-center gap-2 mb-2">
              <Upload className="w-5 h-5 text-emerald-600" />
              <h3 className="font-medium text-gray-800 dark:text-gray-100">Cargar planilla completada</h3>
            </div>
            <p className="text-xs text-gray-500 dark:text-gray-400 mb-2">
              Sólo se ajusta lo que tiene "Stock Real" cargado; lo vacío no se toca. Se compara con "Tiene que haber":
              lo que se vendió mientras contaban no cambia nada. Si entró o salió mercadería, ese producto no se aplica.
              Cada planilla se aplica una sola vez.
            </p>

            {resultado ? (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 dark:bg-emerald-900/20 dark:border-emerald-700 p-3">
                <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-300 font-medium mb-1">
                  <CheckCircle2 className="w-5 h-5" />
                  {resultado.total_items > 0 ? 'Ajustes aplicados' : 'No se ajustó ningún producto'}
                </div>
                <p className="text-sm text-gray-700 dark:text-gray-200">
                  {resultado.total_items} producto{resultado.total_items === 1 ? '' : 's'} ajustado{resultado.total_items === 1 ? '' : 's'}
                  {' · '}<span className="text-emerald-600">+{resultado.total_altas}</span>
                  {' / '}<span className="text-rose-600">-{resultado.total_bajas}</span>
                </p>
                {resultado.faltante_costo !== undefined && resultado.total_items > 0 && (
                  <p className="text-sm font-medium text-gray-800 dark:text-gray-100 mt-1">
                    {plataDelConteo({ faltante: resultado.faltante_costo, sobrante: resultado.sobrante_costo ?? 0, sin_costo: resultado.sin_costo ?? 0 })}
                  </p>
                )}
                {/* La plata sólo la compensa otro conteo: la edición de stock de la ficha no pasa por ahí. */}
                {resultado.faltante_costo !== undefined && resultado.total_items > 0 && (
                  <p className="text-xs text-gray-600 dark:text-gray-300 mt-1">
                    Si algo quedó mal contado, corregilo con otro conteo y no desde la ficha del producto: así también se corrige la plata.
                  </p>
                )}
                {resultado.movidos_desde_descarga > 0 && (
                  <p className="text-xs text-amber-600 mt-1">
                    En {resultado.movidos_desde_descarga} producto(s) cambiaron las ventas desde la descarga: el ajuste ya lo tiene en cuenta.
                  </p>
                )}
                {resultado.no_encontrados.length > 0 && (
                  <p className="text-xs text-amber-600 mt-1">{resultado.no_encontrados.length} fila(s) no se pudieron asociar a un producto.</p>
                )}
                {seMovieron.length + negativos.length > 0 && (
                  <div className="text-xs text-rose-600 dark:text-rose-300 mt-2 space-y-1">
                    {seMovieron.length > 0 && (
                      <>
                        <p>{seMovieron.length} producto(s) no se ajustaron: entró o salió mercadería desde que bajaste la planilla.</p>
                        <ul className="pl-5 list-disc">
                          {seMovieron.map(x => (
                            <li key={x.id}>{x.nombre}: se movió, volvé a contarlo.</li>
                          ))}
                        </ul>
                      </>
                    )}
                    {negativos.length > 0 && (
                      <>
                        <p>{negativos.length} producto(s) no se ajustaron: falta más que el stock libre, que quedaría negativo.</p>
                        <ul className="pl-5 list-disc">
                          {negativos.map(x => (
                            <li key={x.producto_id}>
                              {nombreDe(x.producto_id)}: se contaron {x.stock_contado}, tenía que haber {mandado(x.producto_id)?.tieneQueHaber ?? '—'} y el stock libre es {x.stock_actual}.
                            </li>
                          ))}
                        </ul>
                      </>
                    )}
                    <p>
                      Esta planilla ya quedó cargada y no se vuelve a aplicar: para ajustarlos,
                      descargá una planilla nueva y volvé a contarlos.
                    </p>
                  </div>
                )}
                <Button type="button" onClick={() => setResultado(null)} variant="ghost" size="sm" className="mt-2 text-blue-600 dark:text-blue-400 hover:underline">
                  Cargar otra planilla
                </Button>
              </div>
            ) : preview ? (
              <div className="space-y-3">
                {!cargaPrevia && (
                  <div className="text-sm text-gray-700 dark:text-gray-200">
                    <span className="font-medium">{paraAjustar}</span> de {cambios.length + preview.sinCambio + recontar.length} productos contados para ajustar.
                    {preview.sinCambio > 0 && <span> {preview.sinCambio} {preview.sinCambio === 1 ? 'dio' : 'dieron'} justo.</span>}
                    {preview.sinAsociar.length > 0 && (
                      <span className="text-amber-600"> {preview.sinAsociar.length} sin asociar.</span>
                    )}
                  </div>
                )}

                {cargaPrevia && (
                  <div className="rounded-lg border border-rose-200 bg-rose-50 dark:bg-rose-900/20 dark:border-rose-700 p-3 text-sm text-rose-700 dark:text-rose-300">
                    <div className="flex items-center gap-2 font-medium mb-1">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      Esta planilla ya se cargó: no se vuelve a aplicar.
                    </div>
                    <p className="text-xs">
                      Se aplicó el {formatFecha(cargaPrevia.fecha)} (control N° {cargaPrevia.id}, {cargaPrevia.total_items} producto(s) ajustado(s)).
                      Cargarla otra vez restaría de nuevo cada diferencia. Para volver a contar, descargá una planilla nueva.
                    </p>
                  </div>
                )}

                {!cargaPrevia && corregir && (
                  <div className="rounded-lg border border-rose-200 bg-rose-50 dark:bg-rose-900/20 dark:border-rose-700 p-3 text-sm text-rose-700 dark:text-rose-300">
                    <div className="flex items-center gap-2 font-medium mb-1">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      Corregí la planilla y volvé a cargarla: no se aplica nada.
                    </div>
                    <ul className="pl-6 list-disc text-xs space-y-0.5">
                      {preview.invalidas.slice(0, 30).map(f => (
                        <li key={`f${f.fila}`}>Fila {f.fila} · {f.codigo || f.nombre || '(sin nombre)'}: {f.motivo}.</li>
                      ))}
                      {preview.codigosDeOtro.map(({ fila, producto }, i) => (
                        <li key={`c${i}`}>
                          «{fila.nombre}» tiene el código {fila.codigo}, que es de «{producto.nombre}».
                        </li>
                      ))}
                      {preview.repetidos.map(r => (
                        <li key={`r${r.producto.producto_id}`}>{r.producto.nombre} está en {r.filas} filas: tiene que estar una sola vez.</li>
                      ))}
                    </ul>
                  </div>
                )}

                {!cargaPrevia && !preview.camionesSalieron && (
                  <div role="status" className="flex items-start gap-2 text-xs text-amber-700 dark:text-amber-300">
                    <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                    <span>
                      Al bajar esta planilla, los camiones de hoy no habían salido: cuenta también lo que llevan.
                      Si salieron antes de contar, bajá una planilla nueva: lo que se llevaron parecería un faltante.
                    </span>
                  </div>
                )}

                {!cargaPrevia && recontar.length > 0 && (
                  <div role="status" className="rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-900/20 dark:border-amber-700 p-3 text-xs text-amber-800 dark:text-amber-200">
                    <p className="font-medium text-sm">
                      Entró o salió mercadería de {recontar.length} producto{recontar.length === 1 ? '' : 's'} desde que bajaste la planilla.
                    </p>
                    <p className="mt-0.5">No se aplican. Bajá una planilla nueva y volvé a contarlos:</p>
                    <ul className="pl-5 list-disc mt-1">
                      {recontar.map(c => (
                        <li key={c.producto.producto_id}>
                          {c.producto.nombre}: tenía que haber {c.tieneQueHaber} y ahora {c.tieneQueHaberAhora}.
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {!cargaPrevia && cambios.length > 0 && (
                  /* Sin alto propio: con dos barras de desplazamiento, una adentro de la otra, se aplicaban ajustes que no se habían visto. */
                  <div className="border rounded-lg dark:border-gray-600 divide-y dark:divide-gray-700">
                    {cambios.map(c => (
                      <div key={c.producto.producto_id} className="px-3 py-2 text-sm">
                        <div className="flex items-start justify-between gap-3">
                          <span className="min-w-0 break-words dark:text-gray-200">{c.producto.nombre}</span>
                          <span className={`shrink-0 font-semibold tabular-nums ${c.diferencia > 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                            {c.diferencia > 0 ? '+' : ''}{c.diferencia}
                          </span>
                        </div>
                        <p className="text-xs text-gray-500 dark:text-gray-400">
                          Tiene que haber {c.tieneQueHaber}, contaste {c.stockReal}.
                          {!c.quedaNegativo && ` El stock pasa de ${c.stockActual} a ${c.stockNuevo}.`}
                        </p>
                        {c.quedaNegativo && (
                          <p className="text-xs text-rose-600 dark:text-rose-300 mt-0.5">
                            No se aplica: el stock libre es {c.stockActual} y quedaría en {c.stockNuevo}. Revisá el conteo.
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {preview.sinAsociar.length > 0 && (
                  <details className="text-xs text-gray-500">
                    <summary className="cursor-pointer">Ver {preview.sinAsociar.length} fila(s) sin asociar</summary>
                    <ul className="mt-1 pl-4 list-disc">
                      {preview.sinAsociar.slice(0, 30).map((u, i) => (
                        <li key={i}>{u.codigo || '(sin código)'} — {u.nombre || '(sin nombre)'} → {u.stockReal}</li>
                      ))}
                    </ul>
                  </details>
                )}

                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    onClick={handleAplicar}
                    disabled={aplicando || paraAjustar === 0 || trabado}
                    loading={aplicando}
                    variant="success"
                    size="md"
                  >
                    {!aplicando && <CheckCircle2 className="w-4 h-4" />}
                    Aplicar ajustes
                  </Button>
                  <Button type="button" onClick={() => setPreview(null)} variant="ghost" size="md" className="gap-1">
                    <X className="w-4 h-4" /> Descartar
                  </Button>
                </div>
              </div>
            ) : (
              <label className="flex flex-col items-center justify-center gap-2 border-2 border-dashed rounded-lg p-6 cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-700/40 dark:border-gray-600">
                {parseando ? (
                  <Loader2 className="w-6 h-6 animate-spin text-gray-400" />
                ) : (
                  <Upload className="w-6 h-6 text-gray-400" />
                )}
                <span className="text-sm text-gray-600 dark:text-gray-300">
                  {parseando ? 'Leyendo planilla...' : 'Hacé clic para elegir el archivo .xlsx'}
                </span>
                <input
                  type="file"
                  accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  className="hidden"
                  onChange={e => { handleArchivo(e.target.files?.[0]); e.target.value = ''; }}
                  disabled={parseando}
                />
              </label>
            )}

            {parseError && (
              <div role="alert" className="mt-2 flex items-start gap-2 text-sm text-rose-600 dark:text-rose-300">
                <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                <span>{parseError}</span>
              </div>
            )}
          </section>
        )}
      </div>

      <div className="flex justify-end p-4 border-t bg-gray-50 dark:bg-gray-800 dark:border-gray-700">
        <button onClick={onClose} className="px-4 py-2 bg-gray-600 text-white rounded-lg hover:bg-gray-700">Cerrar</button>
      </div>
    </ModalBase>
  );
});

export default ModalControlStock;
