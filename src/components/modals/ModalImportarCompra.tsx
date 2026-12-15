/**
 * ModalImportarCompra
 *
 * Permite importar ítems de compra desde un archivo Excel.
 * Mapea código de producto, cantidad, costo unitario y bonificación.
 *
 * #1775: el archivo viene en la medida de la factura (decisión 2 del dueño). La cantidad y el costo
 * son los del papel, y la razón es la de «Unidades por bulto» si la fila la trae; si no, la del
 * renglón cargado a mano (`razonInicial`). La cuenta es la del paquete 3
 * (`utils/renglonUnidadCompra`): lo que no da unidades enteras de stock va en rojo y no se importa.
 */
import { useState, useCallback, useMemo } from 'react';
import type { ChangeEvent, DragEvent } from 'react';
import { X, Upload, FileSpreadsheet, AlertCircle, CheckCircle, Download } from 'lucide-react';
import { Button } from '../ui/Button';
import { useAtrasCierraModal } from '../../hooks/useAtrasCierraModal';
const loadExcelUtils = () => import('../../utils/excel');
import { alicuotaIvaCompra } from '../../utils/condicionIva';
import { validateExcelFile, validateAndSanitizeExcelData, FILE_LIMITS } from '../../utils/fileValidation';
import { esCeldaIlegible, leerEntero, normalizarNumero } from '../../utils/normalizarNumero';
import {
  MAX_RAZON, aplicarPapel, cantidadConRotulo, crearRazon, mismaRazon, motivoConversion, razonDeProducto, tieneRazon,
} from '../../utils/renglonUnidadCompra';
import type { RazonCompra } from '../../utils/renglonUnidadCompra';
import { PieUnidadRenglon } from './ModalCompra.unidad';
import { redondearSQL } from '../../utils/calculations';
import { parsearCantidadExcel } from '../../utils/parsearCantidadExcel';
import { parsearFechaVencimientoExcel } from '../../utils/parsearFechaVencimientoExcel';
import { motivoLineaFueraDeRango } from '../../utils/rangosCompra';
import { formatearFechaVencimiento } from '../../utils/vencimientos';
import type { ProductoDB } from '../../types';
import type { CompraItemForm } from './ModalCompra.reducer';
import { EnCapa } from '../ui/vidrio';

// =============================================================================
// TIPOS
// =============================================================================

export interface CompraImportPreviewItem {
  fila: number;
  codigo: string;
  /** La cantidad de la factura, en su unidad. */
  cantidad: number;
  /** El costo de la celda, en la unidad de la factura, sin redondear. */
  costoUnitario: number;
  bonificacion: number;
  /** La columna «Unidades por bulto», o null si la fila no la trae. */
  unidadesPorBulto: number | null;
  productoId: string | null;
  productoNombre: string | null;
  vencimientoFecha: string | null;
  estado: 'encontrado' | 'no_encontrado';
}

export interface ModalImportarCompraProps {
  productos: ProductoDB[];
  onImportar: (items: CompraItemForm[]) => void;
  onClose: () => void;
  /**
   * La razón con que nace un renglón cargado a mano (D2: equivalencia del proveedor, si no la ficha).
   * Sin decirla, la de la ficha.
   */
  razonInicial?: (producto: ProductoDB) => RazonCompra | null;
  /** Las equivalencias del proveedor todavía no llegaron: importar ya usaría la razón equivocada. */
  cargandoUnidades?: boolean;
}

/** Una fila con lo que entra a la compra: el renglón, y por qué no se puede, si no se puede. */
interface RenglonImportable {
  fila: CompraImportPreviewItem;
  item: CompraItemForm | null;
  motivo: string | null;
}

/** «Unidades por bulto», «u/bulto», «uxb»: no es la cantidad ni el costo. */
function columnaPorBulto(k: string): boolean {
  const palabras = k.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z0-9]+/);
  if (palabras.includes('uxb')) return true;
  return palabras.some(p => p.startsWith('bulto'))
    && palabras.some(p => p === 'u' || p.startsWith('unid'))
    && !palabras.some(p => p === 'costo' || p === 'precio' || p === 'neto');
}

function armarRenglon(
  fila: CompraImportPreviewItem,
  producto: ProductoDB,
  porDefecto: RazonCompra | null,
): CompraItemForm {
  let razon = porDefecto;
  if (fila.unidadesPorBulto !== null) {
    const deColumna = crearRazon(1, fila.unidadesPorBulto, 'bulto');
    // La misma cuenta que ya conocíamos conserva su rótulo («caja»).
    if (!mismaRazon(deColumna, porDefecto)) razon = deColumna;
  }
  const base: CompraItemForm = {
    productoId: fila.productoId!,
    productoNombre: fila.productoNombre || producto.nombre || '',
    productoCodigo: fila.codigo,
    cantidad: fila.cantidad,
    bonificacion: fila.bonificacion,
    // CMP-5 (#1557): el costo es el del Excel. Un 0 se cambiaba en silencio
    // por el costo de la ficha, o quedaba en 0 si el producto no tenía:
    // ahora una fila a costo 0 sin bonificación del 100 % no pasa del
    // parseo (`motivoLineaFueraDeRango`), y la que sí la tiene es un regalo.
    // FRG-1 (#1557): al centavo; con razón, el costo de stock lo calcula `aplicarPapel`.
    costoUnitario: redondearSQL(fila.costoUnitario, 2),
    impuestosInternos: producto.impuestos_internos || 0,
    // Los atributos fiscales salen de la ficha, no de un 21% fijo: el Excel
    // no los trae y hardcodearlos gravaba productos exentos.
    porcentajeIva: alicuotaIvaCompra(producto.condicion_iva, producto.porcentaje_iva),
    condicionIva: producto.condicion_iva ?? 'gravado',
    stockActual: producto.stock || 0,
  };
  const item = razon
    ? aplicarPapel({ ...base, razon, cantidadFactura: fila.cantidad, precioFactura: redondearSQL(fila.costoUnitario, 4) })
    : base;
  // Los lotes son stock: el vencimiento va en unidades de stock.
  return fila.vencimientoFecha
    ? { ...item, vencimientos: [{ fecha: fila.vencimientoFecha, cantidad: item.cantidad }] }
    : item;
}

interface ExcelRow {
  [key: string]: string | number | null | undefined;
}

interface ColumnasMap {
  codigo: string[];
  cantidad: string[];
  costoUnitario: string[];
  bonificacion: string[];
  vencimiento: string[];
}

export default function ModalImportarCompra({
  productos, onImportar, onClose, razonInicial = razonDeProducto, cargandoUnidades = false,
}: ModalImportarCompraProps) {
  // Modal hecho a mano (no pasa por `ui/Dialog`): el «atrás» del teléfono lo cierra (decisión 4 del dueño, #1603).
  useAtrasCierraModal(onClose);
  const [archivo, setArchivo] = useState<File | null>(null);
  const [preview, setPreview] = useState<CompraImportPreviewItem[]>([]);
  const [erroresParseo, setErroresParseo] = useState<string[]>([]);

  const COLUMNAS: ColumnasMap = {
    codigo: ['codigo', 'code', 'sku', 'cod', 'articulo'],
    cantidad: ['cantidad', 'cant', 'qty', 'unidades'],
    costoUnitario: ['costo', 'precio', 'neto', 'costo_unitario', 'costo unitario', 'precio_neto', 'precio neto'],
    // #1471: "gratis" ya no es bonificación: una columna así suele traer UNIDADES
    // sin cargo, y se tomaba como porcentaje. Ver `columnaGratis`.
    bonificacion: ['bonificacion', 'bonif', 'bonus'],
    vencimiento: ['vencimiento', 'vto', 'fecha_vencimiento', 'fecha vencimiento', 'vence']
  };

  // 1557-b11: «Precio de venta» (o PVP, o «precio público») contiene «precio»
  // pero es lo que se le cobra al cliente, no lo que se le paga al proveedor.
  // Tomado como costo inflaba el stock valorizado y el costo promedio.
  // Se miran PALABRAS enteras: «venta» no es «inventario».
  const NO_ES_COSTO = new Set(['venta', 'ventas', 'pvp', 'publico']);
  const columnaDeCosto = (k: string): boolean => {
    const n = k.toLowerCase().trim();
    const palabras = n.normalize('NFD').replace(/[̀-ͯ]/g, '').split(/[^a-z0-9]+/);
    return COLUMNAS.costoUnitario.some(nombre => n.includes(nombre)) && !palabras.some(p => NO_ES_COSTO.has(p));
  };

  const encontrarValor = (fila: ExcelRow, posiblesNombres: string[]): string | number | null | undefined => {
    const esCosto = posiblesNombres === COLUMNAS.costoUnitario;
    for (const nombre of posiblesNombres) {
      // «Unidades por bulto» contiene «unidades», que también nombra la cantidad.
      const key = Object.keys(fila).find(k => k.toLowerCase().trim().includes(nombre) && !columnaPorBulto(k) && (!esCosto || columnaDeCosto(k)));
      if (key && fila[key] !== undefined && fila[key] !== '') return fila[key];
    }
    return null;
  };

  const procesarDatos = (datos: ExcelRow[]): void => {
    const resultados: CompraImportPreviewItem[] = [];
    const erroresTemp: string[] = [];

    // Sin una columna de costo cada fila diría «el costo es 0», que manda a
    // buscar el problema en la fila y no en el archivo: se dice acá, una vez. No
    // se corta el archivo: las filas con bonificación del 100 % (regalos) no
    // llevan costo y entran igual; las demás se rechazan por su costo 0.
    if (datos.length > 0 && !datos.some(fila => Object.keys(fila).some(columnaDeCosto))) {
      erroresTemp.push('No se encontró una columna de costo (por ejemplo "Costo"). Una columna "Precio de venta" no se toma como costo: es lo que se le cobra al cliente, no lo que se le paga al proveedor. Sólo entran las filas con bonificación del 100 %.');
    }

    // gestion-B11: dos columnas que pueden ser el costo («Costo con IVA» y «Costo neto») y se toma
    // la primera sin avisar: cargaba el costo con IVA como si fuera el neto. Se dice cuál se toma.
    const columnasDeCosto = [...new Set(datos.flatMap(fila => Object.keys(fila)))].filter(columnaDeCosto);
    if (columnasDeCosto.length > 1) {
      let elegida = columnasDeCosto[0];
      for (const nombre of COLUMNAS.costoUnitario) {
        const k = columnasDeCosto.find(c => c.toLowerCase().trim().includes(nombre));
        if (k) { elegida = k; break; }
      }
      erroresTemp.push(`Hay más de una columna que parece de costo (${columnasDeCosto.map(c => `"${c}"`).join(', ')}). Se tomó "${elegida}". Si no es la que querés, dejá en el archivo sólo la del costo neto y volvé a subirlo.`);
    }

    datos.forEach((fila, index) => {
      const codigo = encontrarValor(fila, COLUMNAS.codigo);
      if (!codigo) {
        erroresTemp.push(`Fila ${index + 2}: Codigo no encontrado`);
        return;
      }

      const productoExistente = productos.find(
        p => p.codigo?.toLowerCase().trim() === codigo.toString().toLowerCase().trim()
      );

      const cantidad = parsearCantidadExcel(encontrarValor(fila, COLUMNAS.cantidad));
      if (cantidad === null) {
        erroresTemp.push(`Fila ${index + 2} (${codigo}): Cantidad vacia o invalida`);
        return;
      }

      // #1471: la cantidad con decimales se redondeaba en silencio, la bonificación
      // fuera de 0 a 100 (o negativa, que se llevaba a 0) entraba, y el costo
      // negativo también. Ahora la fila se rechaza y se dice por qué.
      const cantidadCruda = normalizarNumero(encontrarValor(fila, COLUMNAS.cantidad));
      // FRG-1 (#1557): un renglón 1:1 entra al centavo, como el escaneo del reducer. Con el costo
      // crudo de la celda (=10000/2400 → 4,1666…) el renglón no cerraba contra su subtotal y la
      // 499 rechazaba la compra entera. Con razón, el precio del papel va a 4 decimales (#1775).
      // B20: una celda que no es un número («1,234,567») no se carga como 0: la fila se rechaza.
      const costoCelda = encontrarValor(fila, COLUMNAS.costoUnitario);
      const bonificacionCelda = encontrarValor(fila, COLUMNAS.bonificacion);
      if (esCeldaIlegible(costoCelda)) {
        erroresTemp.push(`Fila ${index + 2} (${codigo}): el costo «${costoCelda}» no es un número. Escribilo como 1250,50 o 1.250,50`);
        return;
      }
      if (esCeldaIlegible(bonificacionCelda)) {
        erroresTemp.push(`Fila ${index + 2} (${codigo}): la bonificación «${bonificacionCelda}» no es un número`);
        return;
      }
      const costoUnitario = normalizarNumero(costoCelda);
      const bonificacion = normalizarNumero(bonificacionCelda);
      const columnaGratis = Object.keys(fila).find(k => {
        const n = k.toLowerCase();
        return n.includes('gratis') && !n.includes('bonif');
      });
      if (columnaGratis && normalizarNumero(fila[columnaGratis]) !== 0) {
        erroresTemp.push(`Fila ${index + 2} (${codigo}): la columna "gratis" no se importa. La bonificación va en porcentaje, en una columna "Bonificacion%"; las unidades sin cargo, en otra fila con 100 % de bonificación`);
        return;
      }
      const motivo = motivoLineaFueraDeRango({ cantidad: cantidadCruda, costoUnitario: redondearSQL(costoUnitario, 2), bonificacion });
      if (motivo) {
        erroresTemp.push(`Fila ${index + 2} (${codigo}): ${motivo}`);
        return;
      }

      const columnaBulto = Object.keys(fila).find(k => columnaPorBulto(k) && String(fila[k] ?? '').trim() !== '');
      let unidadesPorBulto: number | null = null;
      if (columnaBulto) {
        unidadesPorBulto = leerEntero(fila[columnaBulto]);
        if (unidadesPorBulto === null || unidadesPorBulto < 1 || unidadesPorBulto > MAX_RAZON) {
          erroresTemp.push(`Fila ${index + 2} (${codigo}): las unidades por bulto «${fila[columnaBulto]}» tienen que ser un entero de 1 a ${MAX_RAZON.toLocaleString('es-AR')}`);
          return;
        }
      }

      const vencimientoCrudo = encontrarValor(fila, COLUMNAS.vencimiento);
      const vencimientoFecha = parsearFechaVencimientoExcel(vencimientoCrudo);
      if (vencimientoCrudo && !vencimientoFecha) {
        erroresTemp.push(`Fila ${index + 2} (${codigo}): vencimiento inválido, ignorado`);
      }

      resultados.push({
        fila: index + 2,
        codigo: codigo.toString(),
        cantidad,
        costoUnitario,
        bonificacion,
        unidadesPorBulto,
        productoId: productoExistente?.id || null,
        productoNombre: productoExistente?.nombre || null,
        vencimientoFecha,
        estado: productoExistente ? 'encontrado' : 'no_encontrado'
      });
    });

    setPreview(resultados);
    setErroresParseo(prev => [...prev, ...erroresTemp]);
  };

  const parsearExcel = useCallback(async (file: File): Promise<void> => {
    try {
      const { readExcelFile } = await loadExcelUtils();
      const jsonData = await readExcelFile(file) as ExcelRow[];

      const validation = validateAndSanitizeExcelData(jsonData);
      if (!validation.valid) {
        setErroresParseo([validation.error || 'Error de validacion']);
        return;
      }

      if (validation.warnings) {
        setErroresParseo(validation.warnings);
      }

      procesarDatos((validation.data || jsonData) as ExcelRow[]);
    } catch (err) {
      const error = err as Error;
      setErroresParseo(['Error al leer el archivo: ' + error.message]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [productos]);

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>): void => {
    const file = e.target.files?.[0];
    if (!file) return;

    const validation = validateExcelFile(file);
    if (!validation.valid) {
      setErroresParseo([validation.error || 'Error de validacion']);
      return;
    }

    setArchivo(file);
    setErroresParseo([]);
    parsearExcel(file);
  };

  const handleDrop = useCallback((e: DragEvent<HTMLDivElement>): void => {
    e.preventDefault();
    const file = e.dataTransfer.files[0];
    if (!file) return;

    const validation = validateExcelFile(file);
    if (!validation.valid) {
      setErroresParseo([validation.error || 'Error de validacion']);
      return;
    }

    setArchivo(file);
    setErroresParseo([]);
    parsearExcel(file);
  }, [parsearExcel]);

  // Se arma al mostrar y no al leer el archivo: las equivalencias del proveedor pueden llegar después.
  const renglones = useMemo<RenglonImportable[]>(() => preview.map(fila => {
    const producto = productos.find(p => p.id === fila.productoId);
    if (!fila.productoId || !producto) return { fila, item: null, motivo: null };
    const item = armarRenglon(fila, producto, razonInicial(producto));
    return { fila, item, motivo: motivoConversion(item) };
  }), [preview, productos, razonInicial]);

  const importables = renglones.flatMap(r => (r.item && !r.motivo ? [r.item] : []));
  const enRojo = renglones.filter(r => r.motivo);

  const handleImportar = (): void => {
    if (cargandoUnidades || importables.length === 0) return;
    onImportar(importables);
  };

  const descargarPlantilla = async (): Promise<void> => {
    try {
      const plantilla = [
        { Codigo: 'EJEMPLO001', Cantidad: 10, Costo: 500, 'Bonificacion%': 5.5, Vencimiento: '01/10/2026', 'Unidades por bulto': '' },
        { Codigo: 'EJEMPLO002', Cantidad: 5, Costo: 1200, 'Bonificacion%': 0, Vencimiento: '', 'Unidades por bulto': 12 }
      ];
      const { createTemplate } = await loadExcelUtils();
      await createTemplate(plantilla, 'plantilla_compra', 'Compra');
    } catch (err) {
      const error = err as Error;
      setErroresParseo([`Error al descargar la plantilla: ${error.message || 'Error desconocido'}`]);
    }
  };

  const productosEncontrados = preview.filter(p => p.estado === 'encontrado');
  const productosNoEncontrados = preview.filter(p => p.estado === 'no_encontrado');

  return (
    <EnCapa.Provider value>
      <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[60] p-4">
        <div className="bg-white dark:bg-gray-800 rounded-xl shadow-xl w-full max-w-3xl max-h-[90vh] overflow-hidden flex flex-col">
          {/* Header */}
          <div className="flex items-center justify-between p-4 border-b dark:border-gray-700 shrink-0">
            <div className="flex items-center gap-2">
              <div className="p-2 bg-green-100 dark:bg-green-900/30 rounded-lg">
                <FileSpreadsheet className="w-5 h-5 text-green-600" />
              </div>
              <div>
                <h2 className="text-lg font-semibold text-gray-800 dark:text-white">
                  Importar Items desde Excel
                </h2>
                <p className="text-sm text-gray-500">
                  Agrega items de compra desde un archivo Excel
                </p>
              </div>
            </div>
            <Button onClick={onClose} variant="ghost" size="iconSm" aria-label="Cerrar">
              <X className="w-5 h-5" />
            </Button>
          </div>

          {/* Contenido */}
          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {/* Zona de carga */}
            {!archivo && (
              <div
                onDrop={handleDrop}
                onDragOver={(e) => e.preventDefault()}
                className="border-2 border-dashed border-gray-300 dark:border-gray-600 rounded-xl p-8 text-center hover:border-blue-500 transition-colors"
              >
                <Upload className="w-12 h-12 mx-auto text-gray-400 mb-4" />
                <p className="text-gray-600 dark:text-gray-400 mb-2">
                  Arrastra un archivo Excel aqui o
                </p>
                <label className="inline-block">
                  <input
                    type="file"
                    accept=".xlsx,.xls"
                    onChange={handleFileChange}
                    className="hidden"
                  />
                  <span className="px-4 py-2 bg-blue-600 text-white rounded-lg cursor-pointer hover:bg-blue-700 transition-colors">
                    Seleccionar archivo
                  </span>
                </label>
                <p className="text-xs text-gray-500 mt-4">
                  Formato esperado: Codigo | Cantidad | Costo | Bonificacion
                </p>
                <p className="text-xs text-gray-500 mt-1">
                  Cantidad y costo como en la factura del proveedor. «Unidades por bulto» es opcional.
                </p>
                <p className="text-xs text-gray-400 mt-1">
                  Maximo {FILE_LIMITS.maxSizeMB}MB por archivo
                </p>
              </div>
            )}

            {/* Descargar plantilla */}
            <div className="flex justify-center">
              <Button
                onClick={descargarPlantilla}
                variant="ghost"
                size="sm"
                className="gap-2 text-blue-600 dark:text-blue-400 hover:text-blue-700 dark:hover:text-blue-300"
              >
                <Download className="w-4 h-4" />
                Descargar plantilla de ejemplo
              </Button>
            </div>

            {/* Archivo seleccionado */}
            {archivo && (
              <div className="bg-gray-50 dark:bg-gray-700/50 rounded-lg p-3 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <FileSpreadsheet className="w-5 h-5 text-green-600" />
                  <span className="text-sm font-medium dark:text-white">{archivo.name}</span>
                </div>
                <Button
                  onClick={() => {
                    setArchivo(null);
                    setPreview([]);
                    setErroresParseo([]);
                  }}
                  variant="ghost"
                  size="sm"
                  className="text-red-600 dark:text-red-400 hover:underline"
                >
                  Cambiar archivo
                </Button>
              </div>
            )}

            {/* Errores de parseo */}
            {erroresParseo.length > 0 && (
              <div className="bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-lg p-3">
                <div className="flex items-start gap-2">
                  <AlertCircle className="w-5 h-5 text-yellow-600 flex-shrink-0 mt-0.5" />
                  <div>
                    <p className="text-sm font-medium text-yellow-700 dark:text-yellow-400">
                      Advertencias al procesar:
                    </p>
                    <ul className="text-xs text-yellow-600 dark:text-yellow-500 mt-1 list-disc list-inside">
                      {erroresParseo.slice(0, 5).map((err, i) => (
                        <li key={i}>{err}</li>
                      ))}
                      {erroresParseo.length > 5 && (
                        <li>...y {erroresParseo.length - 5} mas</li>
                      )}
                    </ul>
                  </div>
                </div>
              </div>
            )}

            {/* Preview */}
            {preview.length > 0 && (
              <div className="space-y-4">
                {/* Resumen */}
                <div className="grid grid-cols-2 gap-4">
                  <div className="bg-green-50 dark:bg-green-900/20 rounded-lg p-4 text-center">
                    <p className="text-2xl font-bold text-green-600">{productosEncontrados.length}</p>
                    <p className="text-sm text-green-700 dark:text-green-400">Productos encontrados</p>
                  </div>
                  <div className="bg-red-50 dark:bg-red-900/20 rounded-lg p-4 text-center">
                    <p className="text-2xl font-bold text-red-600">{productosNoEncontrados.length}</p>
                    <p className="text-sm text-red-700 dark:text-red-400">No encontrados</p>
                  </div>
                </div>

                {/* Tabla */}
                <div className="border dark:border-gray-700 rounded-lg overflow-hidden">
                  <div className="max-h-64 overflow-y-auto">
                    <table className="w-full text-sm">
                      <thead className="bg-gray-50 dark:bg-gray-700/50 sticky top-0">
                        <tr>
                          <th className="px-3 py-2 text-left">Codigo</th>
                          <th className="px-3 py-2 text-left">Producto</th>
                          <th className="px-3 py-2 text-right">Cant.</th>
                          <th className="px-3 py-2 text-right">Costo</th>
                          <th className="px-3 py-2 text-right">Bonif.%</th>
                          <th className="px-3 py-2 text-right">Vencimiento</th>
                          <th className="px-3 py-2 text-center">Estado</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y dark:divide-gray-700">
                        {renglones.map(({ fila: item, item: renglon, motivo }, i) => (
                          <tr key={i} className={item.estado === 'no_encontrado' || motivo ? 'bg-red-50 dark:bg-red-900/10' : ''}>
                            <td className="px-3 py-2 font-mono dark:text-gray-300">{item.codigo}</td>
                            <td className="px-3 py-2 dark:text-gray-300">
                              {item.productoNombre || <span className="text-red-500">No encontrado</span>}
                              {renglon && <PieUnidadRenglon item={renglon} index={i} />}
                            </td>
                            <td className="px-3 py-2 text-right dark:text-gray-300">
                              {renglon && tieneRazon(renglon) ? cantidadConRotulo(item.cantidad, renglon.razon) : item.cantidad}
                            </td>
                            <td className="px-3 py-2 text-right font-medium text-blue-600">
                              ${(renglon && tieneRazon(renglon) ? renglon.precioFactura : redondearSQL(item.costoUnitario, 2)).toLocaleString()}
                            </td>
                            <td className="px-3 py-2 text-right dark:text-gray-300">{item.bonificacion ? `${item.bonificacion}%` : '-'}</td>
                            <td className="px-3 py-2 text-right dark:text-gray-300">
                              {item.vencimientoFecha ? formatearFechaVencimiento(item.vencimientoFecha) : '-'}
                            </td>
                            <td className="px-3 py-2 text-center">
                              {item.estado === 'encontrado' && !motivo ? (
                                <CheckCircle className="w-4 h-4 text-green-500 mx-auto" />
                              ) : (
                                <AlertCircle className="w-4 h-4 text-red-500 mx-auto" />
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Lo que no da unidades enteras de stock (#1775) */}
                {enRojo.length > 0 && (
                  <div role="alert" className="bg-red-50 dark:bg-red-900/20 rounded-lg p-3 text-sm text-red-700 dark:text-red-400">
                    <p className="font-medium">
                      <AlertCircle className="w-4 h-4 inline mr-1" />
                      Estas filas no se importan:
                    </p>
                    <ul className="mt-1 list-disc list-inside text-xs">
                      {enRojo.map(r => (
                        <li key={r.fila.fila}>Fila {r.fila.fila} ({r.fila.codigo}): {r.motivo}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {/* No encontrados */}
                {productosNoEncontrados.length > 0 && (
                  <div className="bg-red-50 dark:bg-red-900/20 rounded-lg p-3">
                    <p className="text-sm text-red-700 dark:text-red-400">
                      <AlertCircle className="w-4 h-4 inline mr-1" />
                      Los siguientes codigos no se encontraron y seran ignorados:
                    </p>
                    <div className="flex flex-wrap gap-2 mt-2">
                      {productosNoEncontrados.map((p, i) => (
                        <span key={i} className="px-2 py-1 bg-red-100 dark:bg-red-900/40 text-red-700 dark:text-red-300 rounded text-xs font-mono">
                          {p.codigo}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Footer */}
          <div className="flex gap-3 p-4 border-t dark:border-gray-700 shrink-0">
            <Button type="button" onClick={onClose} variant="secondary" size="md" className="flex-1">
              Cancelar
            </Button>
            {importables.length > 0 && (
              <Button onClick={handleImportar} disabled={cargandoUnidades} variant="success" size="md" className="flex-1">
                <Upload className="w-4 h-4" />
                {cargandoUnidades ? 'Buscando unidades del proveedor…' : `Importar ${importables.length} items`}
              </Button>
            )}
          </div>
        </div>
      </div>
    </EnCapa.Provider>
  );
}
