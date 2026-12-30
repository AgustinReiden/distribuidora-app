import { useState, useMemo, useRef } from 'react';
import type { ChangeEvent, ReactNode } from 'react';
import {
  Package, Edit2, Trash2, Search, Minus,
  ChevronLeft, ChevronRight, AlertTriangle, PowerOff, Power,
} from 'lucide-react';
import { formatPrecio } from '../../utils/formatters';
import { costoCanonicoUnitario } from '../../utils/costoCanonico';
import { calcularMargenPorcentaje } from '../../utils/calculations';
import CargandoContenido from '../ui/CargandoContenido';
import { SkeletonTable, SkeletonListItem } from '../ui/Skeleton';
import QueryErrorState from '../layout/QueryErrorState';
import Paginacion from '../layout/Paginacion';
import ProductosViewHeader from '../productos/ProductosViewHeader';
import ProductoToolbar from '../productos/ProductoToolbar';
import ProductosTabs, { PANEL_PRODUCTOS_ID } from '../productos/ProductosTabs';
import type { TabProductos } from '../productos/ProductosTabs';
import type { ResumenCondicion } from '../../utils/resumenCondicionesProducto';
import { cn } from '../../lib/utils';
import MenuAcciones, { type AccionDeMenu } from '../ui/MenuAcciones';
import { esProductoOperativo } from '../../utils/productosOperativos';
import type { ProductoDB, ProveedorDBExtended } from '../../types';
import { stockBajo, stockMinimoEfectivo } from '../../utils/stockMinimo';
import { buscarProductos } from '../../utils/buscarEntidades';

const ITEMS_PER_PAGE = 20;

// =============================================================================
// INTERFACES DE PROPS
// =============================================================================

export interface VistaProductosProps {
  productos: ProductoDB[];
  /** Subrubros (mig 270) con el nombre de su rubro, para el filtro secundario. */
  subrubros?: Array<{ id: string; nombre: string; rubro: string }>;
  productosStockBajo: ProductoDB[];
  proveedores?: ProveedorDBExtended[];
  loading: boolean;
  /** La query de productos falló tras agotar los reintentos (isError). */
  error?: boolean;
  onRetry?: () => void;
  isAdmin: boolean;
  /**
   * Sólo los que no tienen precio de venta. Vive en la dirección (`?filtro=sin-precio`) y no en un
   * estado de acá porque el aviso de la campanita abre la pantalla con el filtro puesto.
   */
  soloSinPrecio?: boolean;
  onSoloSinPrecioChange?: (activo: boolean) => void;
  /** Cambia cada vez que se llega desde un aviso de la campanita; null si se llegó de otra forma. */
  llegadaDesdeAviso?: string | null;
  /** admin o encargado: habilita stock bajo + control de stock (Excel). */
  puedeControlarStock?: boolean;
  /**
   * Costo y margen de cada producto (puedeVerCostoProducto: admin y encargado, #776, #974).
   * Sin el permiso no se dibuja nada: ni la columna ni la línea de la tarjeta.
   */
  puedeVerCosto?: boolean;
  /**
   * Precio de venta (puedeVerPrecioVenta: todos menos depósito, #999). Sin el
   * permiso no se dibuja ni la columna, ni la línea de la tarjeta, ni la alerta
   * de "sin precio" (que sin precio marcaría todos los productos).
   */
  puedeVerPrecio?: boolean;
  /** Pestaña activa. Vive en la URL para que el link viejo pueda apuntar acá. */
  vista?: TabProductos;
  onVistaChange?: (vista: TabProductos) => void;
  /** Panel de condiciones mayoristas; lo monta el container (lazy). */
  panelCondiciones?: ReactNode;
  /** Solo admin ve las condiciones (puedeAccederCondicionesMayoristas). */
  puedeVerCondiciones?: boolean;
  /** productoId → mejor precio mayorista, para el chip de la lista. */
  resumenCondiciones?: Map<string, ResumenCondicion>;
  /** Condiciones cargadas, para el contador de la pestaña. */
  contadorCondiciones?: number;
  onNuevoProducto: () => void;
  onEditarProducto: (producto: ProductoDB) => void;
  onEliminarProducto: (id: string) => void;
  /** Sólo admin (puedeDesactivarProducto): el container decide, la vista obedece. */
  puedeDesactivar?: boolean;
  /** Desactiva o reactiva (según `producto.activo`) tras confirmar. */
  onToggleActivoProducto?: (producto: ProductoDB) => void;
  onBajaStock?: (producto: ProductoDB) => void;
  onVerHistorialMermas?: () => void;
  onActualizacionMasivaPrecios?: () => void;
  onMinimoVentaMasivo?: () => void;
  /** Carga masiva de la venta de a N por categoría (#1774). */
  onVentaDeAMasivo?: () => void;
  onGestionarCategorias?: () => void;
  onGestionarMarcas?: () => void;
  onCambioProducto?: () => void;
  onControlStock?: () => void;
  onVerAjustesStock?: () => void;
  onAbrirStockBajo?: () => void;
  /** Arma el PDF de la lista de precios. Sin handler (sin permiso), no hay botón. */
  onListaPrecios?: () => void;
  /** El PDF de la lista se está armando. */
  generandoListaPrecios?: boolean;
}

/** Detalle completo de las condiciones de un producto, para el `title`. */
function detalleCondiciones(resumen: ResumenCondicion): string {
  return resumen.condiciones
    .map(c => (c.combinaCon.length > 0
      ? `${c.nombre} — suma con ${c.combinaCon.join(', ')}`
      : `${c.nombre} — solo este producto`))
    .join('\n');
}

/**
 * Chips bajo el precio: el mayorista más barato, con qué condición y con
 * cuántos sabores más suma, y el mínimo de venta.
 *
 * Nada de esto se veía en la lista: para saber si un sabor estaba configurado
 * había que abrir su ficha, y para saber con qué se combinaba había que ir
 * además al panel de condiciones a buscar el grupo.
 */
function ChipsPrecio({
  producto,
  resumen,
  className,
  detallado = false,
}: {
  producto: ProductoDB;
  resumen?: ResumenCondicion;
  className?: string;
  /** En mobile hay lugar para el nombre completo; en la tabla no. */
  detallado?: boolean;
}) {
  const minimo = Number(producto.cantidad_minima_venta) || 0;
  if (!resumen && minimo <= 0) return null;

  const combina = resumen?.totalCombinaCon ?? 0;

  return (
    <div className={cn('flex flex-col gap-0.5 mt-0.5', className)}>
      <div className={cn('flex items-center gap-2 flex-wrap', className)}>
        {resumen && (
          <span
            className="text-[11px] text-indigo-700 dark:text-indigo-300 tabular-nums"
            title={detalleCondiciones(resumen)}
          >
            may. {formatPrecio(resumen.precioDesde)} desde {resumen.cantidadDesde}u
            {combina > 0 && ` · +${combina} ${combina === 1 ? 'sabor' : 'sabores'}`}
          </span>
        )}
        {minimo > 0 && (
          <span
            className="text-[11px] text-amber-700 dark:text-amber-400 tabular-nums"
            title="Mínimo de venta por pedido"
          >
            mín. {minimo}
          </span>
        )}
      </div>

      {/* Sin hover no hay tooltip: en mobile el nombre de la condición va a la vista. */}
      {detallado && resumen && (
        <span className="text-[11px] text-stone-500 dark:text-gray-400">
          {resumen.condiciones.map(c => c.nombre).join(' · ')}
        </span>
      )}
    </div>
  );
}

/**
 * Costo unitario y margen de un producto, para la columna del admin (#776).
 *
 * El costo es la cascada canónica (`costoCanonicoUnitario`, espejo de
 * `costo_valuacion`): promedio → real → sin IVA + II. Nunca `costo_real`
 * suelto, que es reposición y no valuación (#511). La cascada devuelve 0 cuando
 * no hay ningún término cargado; eso es "sin costo" (`null`), no un costo de
 * $0 con margen calculado.
 *
 * El margen es `calcularMargenPorcentaje` (markup sobre el costo) contra el
 * precio SIN IVA (`precio_sin_iva`), igual que la línea "Margen s/ costo
 * promedio" de ModalProducto, que es el que se ve en los reportes: el costo
 * canónico no lleva IVA, y contra el precio final el margen de un producto con
 * IVA salía inflado ~21 %. `null` (se ve "—") si falta el precio sin IVA.
 */
function costoYMargen(producto: ProductoDB): { costo: number | null; margen: number | null } {
  const costo = costoCanonicoUnitario(null, producto);
  if (!(costo > 0)) return { costo: null, margen: null };
  const precioNeto = Number(producto.precio_sin_iva);
  return { costo, margen: precioNeto > 0 ? calcularMargenPorcentaje(precioNeto, costo) : null };
}

/** Margen con un decimal; negativo (precio bajo el costo) en color de alerta. */
function TextoMargen({ margen }: { margen: number | null }) {
  if (margen === null) return <span>—</span>;
  const texto = `${margen.toFixed(1)}%`;
  if (margen >= 0) return <span>{texto}</span>;
  // `text-red-600` y no `rose`: alto contraste le da un rojo propio legible en
  // claro y en oscuro (high-contrast.css); a un `rose` lo pisa con el texto plano.
  return (
    <span className="font-semibold text-red-600 dark:text-red-400" title="Precio por debajo del costo">
      {texto}
    </span>
  );
}

/** Celda de la tabla: costo arriba, margen abajo y chico, como los chips del precio. */
function CeldaCostoMargen({ producto }: { producto: ProductoDB }) {
  const { costo, margen } = costoYMargen(producto);
  return (
    <td className="px-4 py-3 text-right tabular-nums">
      {costo === null ? (
        <span className="text-xs text-stone-500 dark:text-gray-400">sin costo</span>
      ) : (
        <>
          <span className="text-sm text-stone-700 dark:text-gray-300">{formatPrecio(costo)}</span>
          <div className="mt-0.5 text-[11px] text-stone-500 dark:text-gray-400">
            <TextoMargen margen={margen} />
          </div>
        </>
      )}
    </td>
  );
}

/** Línea de la tarjeta del celular, debajo del precio y el stock. */
function LineaCostoMargen({ producto }: { producto: ProductoDB }) {
  const { costo, margen } = costoYMargen(producto);
  return (
    <p className="mt-1 text-xs text-stone-500 dark:text-gray-400 tabular-nums">
      {costo === null ? 'Costo: sin costo' : (
        <>
          Costo: {formatPrecio(costo)} · Margen: <TextoMargen margen={margen} />
        </>
      )}
    </p>
  );
}

/** Marca de un producto desactivado: se ve en la fila y en la tarjeta. */
function BadgeInactivo() {
  return (
    <span className="ml-2 inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-stone-200 dark:bg-gray-600 text-stone-700 dark:text-gray-200 border border-stone-300 dark:border-gray-500">
      Inactivo
    </span>
  );
}

/**
 * Lo que va en el menú ⋮ de un producto: todo menos Editar, que queda a la vista.
 * Baja de stock (si hay stock), Desactivar o Reactivar (sólo si el rol puede: el
 * container lo pasa a admin) y, al final y en rojo, Borrar.
 */
function accionesDelMenu(
  producto: ProductoDB,
  {
    onBajaStock,
    onToggleActivo,
    onEliminar,
  }: {
    onBajaStock?: (producto: ProductoDB) => void;
    onToggleActivo?: (producto: ProductoDB) => void;
    onEliminar: (id: string) => void;
  },
): AccionDeMenu[] {
  const acciones: AccionDeMenu[] = [];
  if (onBajaStock && producto.stock > 0) {
    acciones.push({
      id: 'baja',
      label: 'Baja de stock',
      icon: Minus,
      onSelect: () => onBajaStock(producto),
      ariaLabel: `Baja de stock ${producto.nombre}`,
    });
  }
  if (onToggleActivo) {
    const operativo = esProductoOperativo(producto);
    acciones.push({
      id: 'activo',
      label: operativo ? 'Desactivar' : 'Reactivar',
      icon: operativo ? PowerOff : Power,
      onSelect: () => onToggleActivo(producto),
      ariaLabel: `${operativo ? 'Desactivar' : 'Reactivar'} ${producto.nombre}`,
      ayuda: operativo ? 'Deja de ofrecerse, conserva el historial' : 'Vuelve a ofrecerse',
    });
  }
  acciones.push({
    id: 'borrar',
    label: 'Borrar',
    icon: Trash2,
    onSelect: () => onEliminar(producto.id),
    ariaLabel: `Eliminar ${producto.nombre}`,
    peligro: true,
  });
  return acciones;
}

export default function VistaProductos({
  productos,
  subrubros = [],
  productosStockBajo,
  proveedores = [],
  loading,
  error,
  onRetry,
  isAdmin,
  soloSinPrecio = false,
  onSoloSinPrecioChange,
  llegadaDesdeAviso = null,
  puedeControlarStock = false,
  puedeVerCosto = false,
  puedeVerPrecio = true,
  vista = 'productos',
  onVistaChange,
  panelCondiciones,
  puedeVerCondiciones = false,
  resumenCondiciones,
  contadorCondiciones,
  onNuevoProducto,
  onEditarProducto,
  onEliminarProducto,
  puedeDesactivar = false,
  onToggleActivoProducto,
  onBajaStock,
  onVerHistorialMermas,
  onActualizacionMasivaPrecios,
  onMinimoVentaMasivo,
  onVentaDeAMasivo,
  onGestionarCategorias,
  onGestionarMarcas,
  onCambioProducto,
  onControlStock,
  onVerAjustesStock,
  onAbrirStockBajo,
  onListaPrecios,
  generandoListaPrecios = false,
}: VistaProductosProps) {
  const [busqueda, setBusqueda] = useState<string>('');
  const [filtroCategoria, setFiltroCategoria] = useState<string>('todas');
  const [filtroSubrubro, setFiltroSubrubro] = useState<string>('');
  const [mostrarSoloStockBajo, setMostrarSoloStockBajo] = useState<boolean>(false);
  const [mostrarSoloConCondicion, setMostrarSoloConCondicion] = useState<boolean>(false);
  // Los desactivados se conservan por su historial pero no estorban: ocultos
  // salvo que se pida verlos (desde acá es de donde se reactivan). El chip
  // muestra SOLO los inactivos, como los demás chips filtran: sumados a la lista
  // quedaban mezclados en orden alfabético entre cientos y no se encontraban.
  const [verInactivos, setVerInactivos] = useState<boolean>(false);
  const [paginaActual, setPaginaActual] = useState(1);
  const categoriasScrollRef = useRef<HTMLDivElement>(null);
  // Sin permiso para ver precios (depósito) el filtro no aplica: ninguno trae precio.
  const mostrarSoloSinPrecio = soloSinPrecio && puedeVerPrecio;
  const [sinPrecioAnterior, setSinPrecioAnterior] = useState(mostrarSoloSinPrecio);
  if (sinPrecioAnterior !== mostrarSoloSinPrecio) {
    setSinPrecioAnterior(mostrarSoloSinPrecio);
    setPaginaActual(1);
  }
  // El aviso puede llegar con una búsqueda o los inactivos a la vista, y tiene que mostrar los que
  // avisó: suelta los demás filtros. El botón del cartel no: cuenta lo que se está viendo.
  const [llegadaAnterior, setLlegadaAnterior] = useState(llegadaDesdeAviso);
  if (llegadaAnterior !== llegadaDesdeAviso) {
    setLlegadaAnterior(llegadaDesdeAviso);
    if (llegadaDesdeAviso !== null) {
      setPaginaActual(1);
      setBusqueda('');
      setFiltroCategoria('todas');
      setFiltroSubrubro('');
      setMostrarSoloStockBajo(false);
      setMostrarSoloConCondicion(false);
      setVerInactivos(false);
    }
  }

  // Un producto sin precio de venta no se puede vender (el backend lo rechaza,
  // mig 139). Se muestra bien visible para que se cargue el precio: el caso real
  // fue un alta por movimiento entre sucursales que lo creó en $0 sin que nadie
  // lo notara durante días.
  const cantidadInactivos = useMemo(
    () => productos.filter(p => !esProductoOperativo(p)).length,
    [productos],
  );
  const productosBase = useMemo(
    (): ProductoDB[] => productos.filter(p => esProductoOperativo(p) !== verInactivos),
    [productos, verInactivos],
  );

  // El chip cuenta también lo que se vende y está en cero con la alerta apagada.
  const idsParaReponer = useMemo(() => new Set(productosStockBajo.map(p => p.id)), [productosStockBajo]);

  const productosSinPrecio = useMemo(
    (): ProductoDB[] => (puedeVerPrecio ? productosBase.filter(p => !(Number(p.precio) > 0)) : []),
    [productosBase, puedeVerPrecio],
  );

  // Obtener categorías únicas
  const categorias = useMemo((): string[] => {
    const catsSet = new Set<string>(productosBase.map(p => p.categoria).filter((c): c is string => Boolean(c)));
    return ['todas', ...Array.from(catsSet).sort()];
  }, [productosBase]);

  // Filtrar productos
  const productosFiltrados = useMemo((): ProductoDB[] => {
    // Como conjunto: la tabla conserva su orden.
    const encontrados = new Set(buscarProductos(productosBase, busqueda));
    return productosBase.filter((p: ProductoDB) => {
      const matchBusqueda = encontrados.has(p);

      const matchCategoria = filtroCategoria === 'todas' || p.categoria === filtroCategoria;
      const matchSubrubro = !filtroSubrubro || p.subcategoria_id === filtroSubrubro;

      const matchStockBajo = !mostrarSoloStockBajo || stockBajo(p.stock, p.stock_minimo) || idsParaReponer.has(p.id);

      const matchSinPrecio = !mostrarSoloSinPrecio || !(Number(p.precio) > 0);

      const matchCondicion = !mostrarSoloConCondicion || !!resumenCondiciones?.has(String(p.id));

      return matchBusqueda && matchCategoria && matchSubrubro && matchStockBajo && matchSinPrecio && matchCondicion;
    });
  }, [productosBase, busqueda, filtroCategoria, filtroSubrubro, mostrarSoloStockBajo, idsParaReponer, mostrarSoloSinPrecio, mostrarSoloConCondicion, resumenCondiciones]);

  // Pagination
  const totalPaginas = Math.ceil(productosFiltrados.length / ITEMS_PER_PAGE);
  // Si la lista se achica (se borró el último de la última página) la página
  // guardada puede quedar más allá del final: se recorta en vez de mostrar una
  // página vacía y sin control para volver.
  const pagina = Math.min(paginaActual, Math.max(1, totalPaginas));
  const productosPaginados = useMemo(() => {
    const inicio = (pagina - 1) * ITEMS_PER_PAGE;
    return productosFiltrados.slice(inicio, inicio + ITEMS_PER_PAGE);
  }, [productosFiltrados, pagina]);

  const handleBusqueda = (e: ChangeEvent<HTMLInputElement>) => { setBusqueda(e.target.value); setPaginaActual(1); };
  const handleCategoria = (cat: string) => { setFiltroCategoria(cat); setFiltroSubrubro(''); setPaginaActual(1); };
  const subrubrosDelFiltro = useMemo(
    () => (filtroCategoria === 'todas' ? [] : subrubros.filter(s => s.rubro === filtroCategoria)),
    [subrubros, filtroCategoria],
  );
  const handleStockBajoToggle = () => { setMostrarSoloStockBajo(!mostrarSoloStockBajo); setPaginaActual(1); };
  const handleSinPrecioToggle = () => { onSoloSinPrecioChange?.(!mostrarSoloSinPrecio); };
  // Las categorías cambian con el chip: un rubro elegido puede no tener
  // inactivos (o sólo tenerlos), así que el filtro de rubro vuelve a "todas".
  const handleInactivosToggle = () => {
    setVerInactivos(!verInactivos); setFiltroCategoria('todas'); setFiltroSubrubro(''); setPaginaActual(1);
  };
  const handleCondicionToggle = () => { setMostrarSoloConCondicion(!mostrarSoloConCondicion); setPaginaActual(1); };

  const proveedoresMap = useMemo(() => {
    return new Map(proveedores.map(p => [p.id, p.nombre]));
  }, [proveedores]);

  // Color de la pill de stock — alineado con la paleta de Pedidos (rose/amber/orange/emerald).
  const getStockColor = (producto: ProductoDB): string => {
    const stockMinimo = stockMinimoEfectivo(producto.stock_minimo);
    if (producto.stock === 0) return 'bg-rose-100 dark:bg-rose-900/30 text-rose-700 dark:text-rose-300';
    if (stockBajo(producto.stock, producto.stock_minimo)) return 'bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300';
    if (producto.stock < stockMinimo * 2) return 'bg-orange-100 dark:bg-orange-900/30 text-orange-700 dark:text-orange-300';
    return 'bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300';
  };

  const tabs = puedeVerCondiciones && onVistaChange ? (
    <ProductosTabs
      value={vista}
      onChange={onVistaChange}
      contadorCondiciones={contadorCondiciones}
    />
  ) : null;

  // Las condiciones reemplazan al catálogo entero: comparten el selector de
  // arriba, pero el buscador y los filtros de producto no aplican ahí.
  if (vista === 'condiciones' && puedeVerCondiciones) {
    return (
      <div className="space-y-4">
        {tabs}
        <div id={PANEL_PRODUCTOS_ID}>{panelCondiciones}</div>
      </div>
    );
  }

  return (
    <div className="space-y-4" id={PANEL_PRODUCTOS_ID}>
      {tabs}

      {/* Header con título dinámico + toolbar */}
      <ProductosViewHeader
        busqueda={busqueda}
        categoriaSeleccionada={filtroCategoria}
        mostrarSoloStockBajo={mostrarSoloStockBajo}
        totalCount={productosFiltrados.length}
        loading={loading}
        actions={
          <ProductoToolbar
            isAdmin={isAdmin}
            puedeControlarStock={puedeControlarStock}
            productosStockBajoCount={productosStockBajo.length}
            onGestionarCategorias={onGestionarCategorias}
            onGestionarMarcas={onGestionarMarcas}
            onCambioProducto={onCambioProducto}
            onActualizacionMasivaPrecios={onActualizacionMasivaPrecios}
            onMinimoVentaMasivo={onMinimoVentaMasivo}
            onVentaDeAMasivo={onVentaDeAMasivo}
            onControlStock={onControlStock}
            onVerAjustesStock={onVerAjustesStock}
            onVerHistorialMermas={onVerHistorialMermas}
            onAbrirStockBajo={onAbrirStockBajo}
            onListaPrecios={onListaPrecios}
            generandoListaPrecios={generandoListaPrecios}
            onNuevoProducto={onNuevoProducto}
          />
        }
      />

      {/* Alerta: productos sin precio de venta — no se pueden vender */}
      {productosSinPrecio.length > 0 && (
        <div className="flex items-start gap-3 p-3 rounded-xl border border-rose-300 dark:border-rose-800/60 bg-rose-50 dark:bg-rose-900/20">
          <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" aria-hidden="true" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-rose-800 dark:text-rose-200">
              {productosSinPrecio.length === 1
                ? '1 producto pendiente de carga de precio de venta'
                : `${productosSinPrecio.length} productos pendientes de carga de precio de venta`}
            </p>
            <p className="text-xs text-rose-700 dark:text-rose-300 mt-0.5">
              No se pueden vender hasta que cargues el precio.
            </p>
          </div>
          <button
            type="button"
            onClick={handleSinPrecioToggle}
            className="shrink-0 px-3 py-1.5 rounded-lg text-xs font-medium bg-white dark:bg-gray-800 text-rose-700 dark:text-rose-300 border border-rose-300 dark:border-rose-700/60 hover:bg-rose-100 dark:hover:bg-rose-900/30 transition-colors"
            aria-pressed={mostrarSoloSinPrecio}
          >
            {mostrarSoloSinPrecio ? 'Ver todos' : 'Ver cuáles'}
          </button>
        </div>
      )}

      {/* El filtro puesto y ninguno pendiente: el cartel de arriba no está, y sin éste la lista
          quedaba vacía y sin salida. */}
      {mostrarSoloSinPrecio && productosSinPrecio.length === 0 && !loading && !error && (
        <div className="flex items-center gap-3 p-3 rounded-xl border border-stone-200 dark:border-gray-700 bg-white dark:bg-gray-800">
          <p className="flex-1 min-w-0 text-sm text-stone-700 dark:text-gray-200">
            {verInactivos ? 'No hay productos sin precio entre los inactivos.' : 'No hay productos sin precio.'}
          </p>
          <button
            type="button"
            onClick={handleSinPrecioToggle}
            className="shrink-0 px-3 py-1.5 rounded-lg text-xs font-medium bg-white dark:bg-gray-800 text-stone-700 dark:text-gray-200 border border-stone-300 dark:border-gray-600 hover:bg-stone-100 dark:hover:bg-gray-700 transition-colors"
          >
            Ver todos
          </button>
        </div>
      )}

      {/* Búsqueda — full width */}
      <div className="relative w-full">
        <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-stone-400 dark:text-gray-500 w-4 h-4" aria-hidden="true" />
        <input
          type="text"
          value={busqueda}
          onChange={handleBusqueda}
          className="w-full h-10 pl-10 pr-3 rounded-lg border border-stone-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-sm text-stone-700 dark:text-white placeholder:text-stone-400 focus:outline-none focus:ring-2 focus:ring-blue-500/40 focus:border-blue-400"
          placeholder="Buscar por nombre o código…"
          aria-label="Buscar productos"
        />
      </div>

      {/* Filtros de categoría — carrusel horizontal con flechas */}
      {categorias.length > 1 && (
        <div className="relative flex items-center gap-2" role="group" aria-label="Filtrar por categoría">
          <button
            type="button"
            onClick={() => categoriasScrollRef.current?.scrollBy({ left: -200, behavior: 'smooth' })}
            className="hidden sm:flex absolute left-0 top-1/2 -translate-y-1/2 z-10 items-center justify-center w-8 h-8 bg-white/95 dark:bg-gray-800 rounded-full shadow-warm border border-stone-200 dark:border-gray-700 hover:bg-stone-50 dark:hover:bg-gray-700"
            aria-label="Scroll categorías a la izquierda"
          >
            <ChevronLeft className="w-4 h-4 text-stone-600 dark:text-gray-300" />
          </button>
          <div
            ref={categoriasScrollRef}
            className="flex gap-1.5 overflow-x-auto scroll-smooth sm:px-10 py-1 scrollbar-hide flex-1"
          >
            {categorias.map(cat => (
              <button
                key={cat}
                onClick={() => handleCategoria(cat)}
                className={cn(
                  'shrink-0 px-3 py-2 rounded-lg text-sm font-medium transition-colors',
                  filtroCategoria === cat
                    ? 'bg-blue-600 text-white shadow-warm'
                    : 'bg-stone-100 dark:bg-gray-700 text-stone-700 dark:text-gray-300 hover:bg-stone-200 dark:hover:bg-gray-600',
                )}
                aria-pressed={filtroCategoria === cat}
              >
                {cat === 'todas' ? 'Todas' : cat}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => categoriasScrollRef.current?.scrollBy({ left: 200, behavior: 'smooth' })}
            className="hidden sm:flex absolute right-0 top-1/2 -translate-y-1/2 z-10 items-center justify-center w-8 h-8 bg-white/95 dark:bg-gray-800 rounded-full shadow-warm border border-stone-200 dark:border-gray-700 hover:bg-stone-50 dark:hover:bg-gray-700"
            aria-label="Scroll categorías a la derecha"
          >
            <ChevronRight className="w-4 h-4 text-stone-600 dark:text-gray-300" />
          </button>
        </div>
      )}

      {/* Subrubros del rubro elegido (mig 270) */}
      {subrubrosDelFiltro.length > 0 && (
        <div className="flex gap-1.5 overflow-x-auto py-1 scrollbar-hide" role="group" aria-label="Filtrar por subrubro">
          {[{ id: '', nombre: 'Todos los subrubros' }, ...subrubrosDelFiltro].map(sr => (
            <button
              key={sr.id || 'todos'}
              type="button"
              onClick={() => { setFiltroSubrubro(sr.id); setPaginaActual(1); }}
              className={cn(
                'shrink-0 px-3 py-1.5 rounded-full text-xs font-medium transition-colors',
                filtroSubrubro === sr.id
                  ? 'bg-blue-600 text-white'
                  : 'bg-stone-100 dark:bg-gray-700 text-stone-700 dark:text-gray-300 hover:bg-stone-200 dark:hover:bg-gray-600',
              )}
              aria-pressed={filtroSubrubro === sr.id}
            >
              {sr.nombre}
            </button>
          ))}
        </div>
      )}

      {/* Toggles de filtro — chips discretos */}
      {(productosStockBajo.length > 0 || !!resumenCondiciones?.size || cantidadInactivos > 0) && (
        <div className="flex items-center justify-end gap-2 flex-wrap">
          {!!resumenCondiciones?.size && (
            <button
              type="button"
              onClick={handleCondicionToggle}
              className={cn(
                'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium transition-colors',
                mostrarSoloConCondicion
                  ? 'bg-indigo-100 dark:bg-indigo-900/30 text-indigo-800 dark:text-indigo-200 border border-indigo-300 dark:border-indigo-700/50'
                  : 'bg-white dark:bg-gray-800 text-stone-600 dark:text-gray-300 border border-stone-200 dark:border-gray-700 hover:bg-stone-50 dark:hover:bg-gray-700/50',
              )}
              aria-pressed={mostrarSoloConCondicion}
            >
              <span
                className={cn(
                  'inline-block w-1.5 h-1.5 rounded-full',
                  mostrarSoloConCondicion ? 'bg-indigo-500' : 'bg-stone-300 dark:bg-gray-600',
                )}
                aria-hidden="true"
              />
              {mostrarSoloConCondicion ? 'Mostrando solo con condición mayorista' : 'Ver solo con condición mayorista'}
            </button>
          )}
          {cantidadInactivos > 0 && (
            <button
              type="button"
              onClick={handleInactivosToggle}
              className={cn(
                'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium transition-colors',
                verInactivos
                  ? 'bg-stone-200 dark:bg-gray-600 text-stone-800 dark:text-gray-100 border border-stone-400 dark:border-gray-500'
                  : 'bg-white dark:bg-gray-800 text-stone-600 dark:text-gray-300 border border-stone-200 dark:border-gray-700 hover:bg-stone-50 dark:hover:bg-gray-700/50',
              )}
              aria-pressed={verInactivos}
            >
              <span
                className={cn(
                  'inline-block w-1.5 h-1.5 rounded-full',
                  verInactivos ? 'bg-stone-600 dark:bg-gray-300' : 'bg-stone-300 dark:bg-gray-600',
                )}
                aria-hidden="true"
              />
              Ver inactivos ({cantidadInactivos})
            </button>
          )}
          {productosStockBajo.length > 0 && (
            <button
              type="button"
              onClick={handleStockBajoToggle}
              className={cn(
                'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium transition-colors',
                mostrarSoloStockBajo
                  ? 'bg-amber-100 dark:bg-amber-900/30 text-amber-800 dark:text-amber-200 border border-amber-300 dark:border-amber-700/50'
                  : 'bg-white dark:bg-gray-800 text-stone-600 dark:text-gray-300 border border-stone-200 dark:border-gray-700 hover:bg-stone-50 dark:hover:bg-gray-700/50',
              )}
              aria-pressed={mostrarSoloStockBajo}
            >
              <span
                className={cn(
                  'inline-block w-1.5 h-1.5 rounded-full',
                  mostrarSoloStockBajo ? 'bg-amber-500' : 'bg-stone-300 dark:bg-gray-600',
                )}
                aria-hidden="true"
              />
              {mostrarSoloStockBajo ? 'Mostrando solo stock bajo' : 'Ver solo stock bajo'}
            </button>
          )}
        </div>
      )}

      {/* Tabla de productos */}
      {loading ? (
        <CargandoContenido>
          <div className="hidden md:block"><SkeletonTable rows={5} columns={7} /></div>
          <div className="md:hidden">
            <SkeletonListItem />
            <SkeletonListItem />
            <SkeletonListItem />
            <SkeletonListItem />
          </div>
        </CargandoContenido>
      ) : error ? <QueryErrorState onRetry={onRetry} /> : mostrarSoloSinPrecio && productosSinPrecio.length === 0 ? null : productosFiltrados.length === 0 ? (
        <div className="text-center py-12 text-stone-500 dark:text-gray-400">
          <Package className="w-12 h-12 mx-auto mb-3 opacity-50" aria-hidden="true" />
          <p>{busqueda || filtroCategoria !== 'todas' ? 'No se encontraron productos' : 'No hay productos'}</p>
        </div>
      ) : (
        <>
          {/* Tabla — desktop */}
          <div className="hidden md:block bg-white dark:bg-gray-800 border border-stone-200 dark:border-gray-700 rounded-xl shadow-warm overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full" role="table">
                <thead className="bg-stone-50/70 dark:bg-gray-700/50 border-b border-stone-200 dark:border-gray-700">
                  <tr>
                    <th scope="col" className="px-4 py-3 text-left text-[11px] font-semibold text-stone-500 dark:text-gray-400">Código</th>
                    <th scope="col" className="px-4 py-3 text-left text-[11px] font-semibold text-stone-500 dark:text-gray-400">Producto</th>
                    <th scope="col" className="px-4 py-3 text-left text-[11px] font-semibold text-stone-500 dark:text-gray-400">Categoría</th>
                    <th scope="col" className="px-4 py-3 text-left text-[11px] font-semibold text-stone-500 dark:text-gray-400">Proveedor</th>
                    {puedeVerPrecio && <th scope="col" className="px-4 py-3 text-right text-[11px] font-semibold text-stone-500 dark:text-gray-400">Precio</th>}
                    {/* Una sola columna, costo arriba y margen abajo: con los tres botones de
                        Acciones la tabla del admin ya va justa en un max-w-7xl, y dos
                        columnas más la mandaban al scroll horizontal. */}
                    {puedeVerCosto && <th scope="col" className="px-4 py-3 text-right text-[11px] font-semibold text-stone-500 dark:text-gray-400">Costo / margen</th>}
                    <th scope="col" className="px-4 py-3 text-right text-[11px] font-semibold text-stone-500 dark:text-gray-400">Stock</th>
                    {isAdmin && <th scope="col" className="px-4 py-3 text-right text-[11px] font-semibold text-stone-500 dark:text-gray-400">Acciones</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-200 dark:divide-gray-700">
                  {productosPaginados.map(producto => (
                    <tr key={producto.id} className="hover:bg-stone-50/70 dark:hover:bg-gray-700/40 transition-colors">
                      <td className="px-4 py-3 text-stone-500 dark:text-gray-400 text-sm font-mono tabular-nums">
                        {producto.codigo || '-'}
                      </td>
                      <td className="px-4 py-3">
                        <span className="font-medium text-stone-800 dark:text-white">{producto.nombre}</span>
                        {!esProductoOperativo(producto) && <BadgeInactivo />}
                      </td>
                      <td className="px-4 py-3">
                        <span className={producto.categoria ? 'px-2 py-0.5 bg-stone-100 dark:bg-gray-700 rounded-full text-xs text-stone-700 dark:text-gray-300' : 'text-stone-400 dark:text-gray-500 text-xs'}>
                          {producto.categoria || 'Sin categoría'}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-sm text-stone-600 dark:text-gray-400">
                        {producto.proveedor_id ? (proveedoresMap.get(producto.proveedor_id) || '-') : '-'}
                      </td>
                      {puedeVerPrecio && <td className="px-4 py-3 text-right tabular-nums">
                        {Number(producto.precio) > 0 ? (
                          <span className="font-semibold text-blue-700 dark:text-blue-300">
                            {formatPrecio(producto.precio)}
                          </span>
                        ) : (
                          <span
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold bg-rose-100 dark:bg-rose-900/30 text-rose-700 dark:text-rose-300 border border-rose-300 dark:border-rose-700/50"
                            title="No se puede vender hasta cargar el precio de venta"
                          >
                            <AlertTriangle className="w-3 h-3" aria-hidden="true" />
                            Sin precio
                          </span>
                        )}
                        <ChipsPrecio
                          producto={producto}
                          resumen={resumenCondiciones?.get(String(producto.id))}
                          className="justify-end"
                        />
                      </td>}
                      {puedeVerCosto && <CeldaCostoMargen producto={producto} />}
                      <td className="px-4 py-3 text-right">
                        <span className={`inline-flex items-center justify-center px-2.5 py-0.5 rounded-full text-sm font-semibold tabular-nums ${getStockColor(producto)}`}>
                          {producto.stock}
                        </span>
                      </td>
                      {isAdmin && (
                        <td className="px-4 py-3 text-right">
                          <div className="flex justify-end items-center gap-1">
                            <button
                              onClick={() => onEditarProducto(producto)}
                              className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md text-xs font-medium bg-blue-50 dark:bg-blue-900/15 text-blue-700 dark:text-blue-300 border border-blue-200/70 dark:border-blue-800/40 hover:bg-blue-100 dark:hover:bg-blue-900/25 hover:border-blue-300 transition-[transform,background-color,border-color]"
                              title="Editar"
                              aria-label={`Editar ${producto.nombre}`}
                            >
                              <Edit2 className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>Editar</span>
                            </button>
                            <MenuAcciones
                              etiqueta={`Más acciones para ${producto.nombre}`}
                              acciones={accionesDelMenu(producto, {
                                onBajaStock,
                                onToggleActivo: puedeDesactivar ? onToggleActivoProducto : undefined,
                                onEliminar: onEliminarProducto,
                              })}
                            />
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Cards — mobile */}
          <div className="grid gap-3 md:hidden">
            {productosPaginados.map(producto => {
              const enStockBajo = stockBajo(producto.stock, producto.stock_minimo);
              const proveedorNombre = producto.proveedor_id ? proveedoresMap.get(producto.proveedor_id) : null;
              return (
                <div
                  key={producto.id}
                  className="bg-white dark:bg-gray-800 border border-stone-200 dark:border-gray-700 rounded-xl p-4 shadow-warm hover:shadow-warm-md transition-shadow"
                >
                  <div className="flex justify-between items-start gap-3">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        {producto.codigo && (
                          <span className="px-1.5 py-0.5 bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 rounded text-xs font-mono font-semibold tabular-nums">
                            #{producto.codigo}
                          </span>
                        )}
                        <h3 className="font-semibold text-stone-800 dark:text-white truncate">
                          {producto.nombre}
                        </h3>
                        {!esProductoOperativo(producto) && <BadgeInactivo />}
                      </div>
                      {producto.categoria && (
                        <p className="text-sm text-stone-600 dark:text-gray-400 mt-1">
                          {producto.categoria}
                        </p>
                      )}
                      {proveedorNombre && (
                        <p className="text-xs text-stone-500 dark:text-gray-500 mt-0.5">
                          {proveedorNombre}
                        </p>
                      )}
                      <div className="flex items-center gap-4 mt-2 text-sm flex-wrap">
                        {puedeVerPrecio && <span className="text-stone-800 dark:text-gray-200">
                          <span className="text-stone-500 dark:text-gray-400">Precio:</span>{' '}
                          {Number(producto.precio) > 0 ? (
                            <span className="font-semibold text-blue-700 dark:text-blue-300 tabular-nums">
                              {formatPrecio(producto.precio)}
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold bg-rose-100 dark:bg-rose-900/30 text-rose-700 dark:text-rose-300 border border-rose-300 dark:border-rose-700/50">
                              <AlertTriangle className="w-3 h-3" aria-hidden="true" />
                              Sin precio
                            </span>
                          )}
                        </span>}
                        <span
                          className={cn(
                            'tabular-nums',
                            enStockBajo
                              ? 'text-rose-600 dark:text-rose-400 font-semibold'
                              : 'text-stone-800 dark:text-gray-200',
                          )}
                        >
                          <span className="text-stone-500 dark:text-gray-400">Stock:</span> {producto.stock}
                        </span>
                      </div>
                      {puedeVerPrecio && <ChipsPrecio
                        producto={producto}
                        resumen={resumenCondiciones?.get(String(producto.id))}
                        detallado
                      />}
                      {puedeVerCosto && <LineaCostoMargen producto={producto} />}
                    </div>
                  </div>
                  {isAdmin && (
                    <div className="flex items-center justify-between gap-1.5 mt-3 pt-3 border-t border-stone-200 dark:border-gray-700">
                      <button
                        onClick={() => onEditarProducto(producto)}
                        className="inline-flex items-center gap-1.5 h-9 px-3 rounded-md text-sm font-medium bg-blue-50 text-blue-700 border border-blue-200/70 hover:bg-blue-100 transition-colors dark:bg-blue-900/15 dark:text-blue-300 dark:border-blue-800/40"
                        title="Editar"
                        aria-label={`Editar ${producto.nombre}`}
                      >
                        <Edit2 className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Editar</span>
                      </button>
                      <MenuAcciones
                        etiqueta={`Más acciones para ${producto.nombre}`}
                        acciones={accionesDelMenu(producto, {
                          onBajaStock,
                          onToggleActivo: puedeDesactivar ? onToggleActivoProducto : undefined,
                          onEliminar: onEliminarProducto,
                        })}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}

      <Paginacion
        paginaActual={pagina}
        totalPaginas={totalPaginas}
        onPageChange={setPaginaActual}
        totalItems={productosFiltrados.length}
        itemsLabel="productos"
      />
    </div>
  );
}
