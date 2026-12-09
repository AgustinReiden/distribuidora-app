import { useState, useMemo, memo, Suspense } from 'react';
import type { ChangeEvent } from 'react';
import { z } from 'zod';
import ModalBase from './ModalBase';
import { Button } from '../ui/Button';
import NumberInput from '../ui/NumberInput';
import SelectorConAlta from '../productos/SelectorConAlta';
import { useZodValidation } from '../../hooks/useZodValidation';
import { useMarcasQuery, useCatalogoIIQuery } from '../../hooks/queries';
import { tasaEfectivaEncuadre, alicuotaVigente, formatearNominal, II_EFECTIVO_MAXIMO } from '../../utils/impuestosInternos';
import { CANTIDAD_MINIMA_VENTA_MAXIMA, MENSAJE_MINIMO_VENTA_MAXIMO } from '../../utils/minimoVenta';
import {
  STOCK_MAXIMO, PRECIO_MAXIMO, CODIGO_LARGO_MAXIMO,
  MOTIVO_STOCK_MAXIMO, MOTIVO_STOCK_MINIMO_MAXIMO, MOTIVO_PRECIO_MAXIMO, MOTIVO_CODIGO_LARGO,
} from '../../utils/topesProducto';
import { fechaLocalISO, formatPrecio } from '../../utils/formatters';
import {
  calcularCostoFinanciero,
  calcularNetoDesdeTotal,
  calcularMargenPorcentaje,
  calcularPrecioDesdeMargen,
  calcularCostoReal,
  numeroEditable,
  parsePrecio,
  redondear,
} from '../../utils/calculations';
import { numeroConMiles } from '../../utils/normalizarNumero';
import type { CondicionIva, ProductoDB, ProveedorDBExtended } from '../../types';
import { OPCIONES_CONDICION_IVA, claveCondicionIva } from '../../utils/condicionIva';
import { alicuotaIvaVenta } from '../../utils/alicuotaIvaVenta';
import { estadoSubrubro } from '../../utils/subrubroFicha';
import { adicionalConIvaDeCompra, adicionalDeCompra, conAdicionalDeCompra, costoEditadoEnFicha } from '../../utils/costoFinalProducto';
import { tipoParaCostoDeProducto } from '../../utils/letraComprobante';
import { lazyWithReload } from '../../utils/lazyWithReload';
import { soloLoCambiado } from '../../utils/fichaProductoCambios';
import { codigoParaGuardar } from '../../utils/codigoProducto';
import { RegistroIlegiblesContext, useRegistroIlegibles } from '../../hooks/useRegistroIlegibles';
import { AvisoCamposEnRojo } from '../ui/AvisoCamposEnRojo';
import { VENTA_DE_A_MAXIMA, errorMinimoNoMultiplo } from '../../utils/ventaDeA';
import { CampoNumero } from '../ui/CampoNumero';
import { ETIQUETA_COMPRA_MAXIMA, erroresRazon, hayErroresRazon, leerRazon, razonATexto } from '../../utils/razonCompra';

// Lazy: solo hace falta al editar, y arrastra la query de grupos de precio.
const ProductoCondicionesMayoristas = lazyWithReload(() => import('../productos/ProductoCondicionesMayoristas'));

// Lazy por lo mismo: solo hace falta al editar, y arrastra la query de lotes.
const ProductoLotes = lazyWithReload(() => import('../productos/ProductoLotes'));
// Medidas para repartir costos de compra (mig 278): u. por pallet, separador...
const ProductoMedidas = lazyWithReload(() => import('../productos/ProductoMedidas'));
// El desglose del costo de la última compra: arrastra la compra y su motor.
const ProductoUltimaCompra = lazyWithReload(() => import('../productos/ProductoUltimaCompra'));

// Schema CO-LOCADO a propósito (no en lib/schemas.ts): si viviera en ese chunk
// compartido, un deploy podía dejar la versión vieja cacheada en el PWA y
// desincronizarla de la UI de este modal (ver ModalCambioProducto.tsx para el
// incidente que motivó la regla). Co-locado, la validación viaja siempre en
// el mismo chunk que este componente.
// mig 177: distingue "no gravado" de "0% gravado". La BD tiene un CHECK de
// coherencia (si no es gravado, la alícuota debe ser 0). Duplicada de
// lib/schemas.ts (condicionIvaSchema) a propósito, por la misma razón que el
// resto del schema: nada de este modal puede depender del chunk compartido.
const condicionIvaSchema = z
  .enum(['gravado', 'exento', 'no_gravado'], { error: 'Condición de IVA inválida' })
  .default('gravado')

// eslint-disable-next-line react-refresh/only-export-components
export const modalProductoSchema = z.object({
  nombre: z
    .string()
    .min(1, { message: 'El nombre es obligatorio' })
    .transform(val => val.trim())
    .refine(val => val.length >= 2, { message: 'El nombre debe tener al menos 2 caracteres' }),

  codigo: z.string().refine(v => v.trim().length <= CODIGO_LARGO_MAXIMO, { message: MOTIVO_CODIGO_LARGO }).optional(),
  categoria: z.string().optional(),
  // Subrubro (mig 270): hijo del rubro elegido; '' / null = sin subrubro.
  subcategoria_id: z.string().optional().nullable(),

  stock: z.coerce
    .number({ error: 'El stock debe ser un número' })
    .int({ message: 'El stock debe ser un número entero' })
    .nonnegative({ message: 'El stock no puede ser negativo' })
    .max(STOCK_MAXIMO, { message: MOTIVO_STOCK_MAXIMO }),

  // Vacío (null) usa el mínimo de siempre (10); 0 apaga la alerta (CAT-13). No es
  // lo mismo: vaciar el campo no puede guardar 0 (L3, #1603).
  stock_minimo: z.preprocess(
    v => (v === '' || v === undefined ? null : v),
    z.coerce.number().int().nonnegative().max(STOCK_MAXIMO, { message: MOTIVO_STOCK_MINIMO_MAXIMO }).nullable(),
  ),

  // Mínimo de venta del producto (mig 147). 0 / undefined = sin mínimo; el
  // modal lo normaliza a null antes de guardar (la columna exige > 0).
  cantidad_minima_venta: z.coerce
    .number({ error: 'El mínimo de venta debe ser un número' })
    .int({ message: 'El mínimo de venta debe ser un número entero' })
    .nonnegative({ message: 'El mínimo de venta no puede ser negativo' })
    // La base lo frena con un CHECK (> 0 y hasta 99.999.999): se valida acá antes.
    .max(CANTIDAD_MINIMA_VENTA_MAXIMA, { message: MENSAJE_MINIMO_VENTA_MAXIMO })
    .optional()
    .nullable(),

  // Se vende de a N (#1774). 0, 1 o vacío = de a 1: el modal lo normaliza a null (la columna
  // pide de 2 a 99.999.999).
  venta_de_a: z.coerce
    .number({ error: 'La venta de a N debe ser un número' })
    .int({ message: 'La venta de a N es un número entero' })
    .nonnegative({ message: 'La venta de a N no puede ser negativa' })
    .max(VENTA_DE_A_MAXIMA, { message: 'La venta de a N va hasta 99.999.999' })
    .optional()
    .nullable(),

  porcentaje_iva: z.coerce.number().min(0).max(100).default(21),
  condicion_iva: condicionIvaSchema,
  costo_sin_iva: z.coerce.number().nonnegative().optional(),
  costo_con_iva: z.coerce.number().nonnegative().optional(),
  // Tasa efectiva sobre el neto, de 0 a 9900 (99 % nominal): el CHECK de la base (mig 511).
  // La ficha la deriva del encuadre, pero así un valor fuera de rango no llega al 23514.
  impuestos_internos: z.coerce.number().nonnegative().max(II_EFECTIVO_MAXIMO, { message: 'El impuesto interno no puede superar el 9900 %' }).optional(),
  // Encuadre de impuestos internos (mig 277). '' / null = sin definir.
  ii_encuadre_id: z.string().optional().nullable(),
  precio_sin_iva: z.coerce.number().nonnegative().optional(),

  precio: z.coerce
    .number({ error: 'El precio debe ser un número' })
    .positive({ message: 'El precio debe ser mayor a 0' })
    .max(PRECIO_MAXIMO, { message: MOTIVO_PRECIO_MAXIMO }),

  // Cuántas unidades de venta hacen 1 fardo/bulto.
  // Ej: si vendés "medio fardo" como 1 unidad, acá poné 2.
  // Permite decimales (0.5) por si alguien vende "doble fardo" como 1 unidad.
  unidades_de_venta_por_fardo: z.coerce
    .number({ error: 'Debe ser un número' })
    .positive({ message: 'Debe ser mayor a 0' })
    .optional(),

  // Etiqueta del bulto: FARDO, CAJA, PACK, BULTO...
  // Solo se persiste con valor cuando hay unidades_de_venta_por_fardo.
  // Sin unidades, el form normaliza la etiqueta a undefined antes de mandar.
  etiqueta_bulto: z
    .string()
    .trim()
    .max(20, { message: 'Máximo 20 caracteres' })
    .optional(),

  // Unidades sueltas (botellas, paquetes) que trae UNA unidad de stock (mig XXX,
  // #950). Lo usan las barras de regalo de las promos de fracción. Entero > 0;
  // vacío = no cargado (el modal lo manda como null).
  unidades_por_bulto: z.coerce
    .number({ error: 'Debe ser un número' })
    .int({ message: 'Debe ser un número entero' })
    .positive({ message: 'Debe ser mayor a 0' })
    .optional()
    .nullable()
}).superRefine((v, ctx) => {
  // D1 de #1774 (decisión del dueño, 08/12): el mínimo de venta es múltiplo de la venta de a N. Es
  // el CHECK productos_minimo_multiplo_del_paso: acá en rojo y con su motivo, no con el 23514.
  const error = errorMinimoNoMultiplo(Number(v.cantidad_minima_venta) || null, Number(v.venta_de_a) || null);
  if (error) ctx.addIssue({ code: 'custom', path: ['cantidad_minima_venta'], message: error });
})

// =============================================================================
// TYPES
// =============================================================================

/** Datos del formulario de producto */
export interface ProductoFormData {
  id?: string;
  nombre: string;
  codigo: string;
  categoria: string;
  /** Subrubro (mig 270), hijo de la categoría elegida. '' = sin subrubro. */
  subcategoria_id?: string | null;
  /** FK a `marcas` (mig 158). '' = sin marca. Ortogonal a la categoría. */
  marca_id?: string | null;
  /**
   * Nombres tipeados con "+ Nueva categoría" / "+ Nueva marca". Sólo viajan en
   * el guardado: el container los crea antes que el producto
   * (`useAsegurarCatalogo`) y mandan sobre lo elegido en la lista.
   */
  categoria_nueva?: string;
  marca_nueva?: string;
  /**
   * Subrubro tipeado con "+ Nuevo subrubro" (mig 270). Lo crea el container, como
   * hijo del rubro de `categoria` (o de `categoria_nueva`), antes que el producto.
   */
  subrubro_nuevo?: string;
  proveedor_id: string;
  /**
   * Saldo de stock. Opcional porque en una edición se OMITE si el admin no lo
   * tocó: `undefined` llega al update como "no tocar este campo".
   */
  stock?: number | string;
  /** Stock que la ficha vio al abrirse; viaja solo si el admin lo cambió (CAS). */
  stock_esperado?: number;
  /** Alerta de reposición. `null` = sin cargar, usa 10; 0 = sin alerta (`stockMinimo.ts`). */
  stock_minimo: number | null;
  /**
   * Mínimo de unidades que hay que pedir de este producto (mig 147).
   * `null`/`undefined` = sin mínimo. No confundir con `stock_minimo`.
   */
  cantidad_minima_venta?: number | null;
  /** Se vende de a N (#1774). `null`/`undefined`/0/1 = de a 1. */
  venta_de_a?: number | null;
  porcentaje_iva: number;
  /** Condición frente al IVA (mig 177). Va siempre en par con porcentaje_iva. */
  condicion_iva: CondicionIva;
  costo_sin_iva: number | string;
  costo_con_iva: number | string;
  /** DERIVADO del encuadre (mig 277): se muestra, no se tipea. */
  impuestos_internos: number | string;
  /** Encuadre de impuestos internos (mig 277). '' = sin definir. */
  ii_encuadre_id: string;
  precio_sin_iva: number | string;
  precio: number | string;
  /** Costo real canónico (neto + imp. internos si FC; pagado si ZZ) — calculado al guardar */
  costo_real?: number | null;
  /** Costo promedio ponderado (valuación/CMV, mig 127) — solo se envía si el admin lo corrige */
  costo_promedio?: number | null;
  /** Cuántas unidades de venta hacen 1 fardo/bulto (ej: 2 = vendés medio fardo) */
  unidades_de_venta_por_fardo?: number | null;
  /** Etiqueta del bulto: FARDO, CAJA, PACK, BULTO... */
  etiqueta_bulto?: string;
  /**
   * Unidades sueltas que trae UNA unidad de stock (mig XXX, #950): Manaos 3L = 6,
   * Placer 500 = 12, papas = 1. `undefined`/`null` = no cargado.
   */
  unidades_por_bulto?: number | null;
  /** «Se compra en…» (mig 591, #1775): `compra_unidades_factura` de la factura son `compra_unidades_stock` de stock. null las dos = 1:1. */
  compra_unidades_factura?: number | null;
  compra_unidades_stock?: number | null;
  /** El rótulo de la unidad de la factura. null = sin rótulo. */
  compra_etiqueta?: string | null;
}

/** Validation errors map */
type ValidationErrors = Record<string, string | undefined>;

/** Categoria object or string */
export interface CategoriaOption {
  id?: string;
  nombre: string;
}

/** Props del componente ModalProducto */
export interface ModalProductoProps {
  /** Producto a editar (null para nuevo) */
  producto: ProductoDB | null;
  /** Categorías disponibles (can be strings or objects) */
  categorias: string[] | CategoriaOption[];
  /** Subrubros disponibles (mig 270); `rubro` es el NOMBRE del rubro padre. */
  subrubros?: Array<{ id: string; nombre: string; rubro: string }>;
  /**
   * Nombres de `categorias` que son fila de la tabla (la lista `categorias` también
   * trae rubros que sólo existen como texto de producto, #763). Sin eso no se les
   * puede colgar un subrubro. undefined = todos son fila.
   */
  rubrosConFila?: string[];
  /**
   * Nombres de las filas de `categorias` desactivadas (CAT-11). Un rubro del producto que no
   * está en `categorias` y tampoco acá es un texto suelto sin fila (#763), no uno desactivado
   * (L8, #1603). undefined = no se sabe: se rotula como desactivado.
   */
  rubrosDesactivados?: string[];
  /** Proveedores disponibles para el desplegable */
  proveedores?: ProveedorDBExtended[];
  /** Callback al guardar */
  onSave: (data: ProductoFormData) => void | Promise<void>;
  /** Callback al cerrar */
  onClose: () => void;
  /** Indica si está guardando */
  guardando: boolean;
  /** Habilita corregir a mano el costo promedio (solo admin) */
  esAdmin?: boolean;
  /**
   * Abre el modal de condición mayorista con este producto preseleccionado.
   * Lo resuelve el container: cierra la ficha y abre el otro modal, en vez de
   * anidar dos modales (el de adentro pelea con el focus trap del de afuera).
   */
  onCrearCondicionMayorista?: () => void;
}

/** Helper to get category name */
const getCategoryName = (cat: string | CategoriaOption): string => {
  return typeof cat === 'string' ? cat : cat.nombre;
};

const ModalProducto = memo(function ModalProducto({ producto, categorias, subrubros = [], rubrosConFila, rubrosDesactivados, proveedores = [], onSave, onClose, guardando, esAdmin = false, onCrearCondicionMayorista }: ModalProductoProps) {
  // B20: los campos de número en rojo frenan el guardado.
  const ilegibles = useRegistroIlegibles();
  // Zod validation hook
  const { errors, validate, clearFieldError, hasAttemptedSubmit: intentoGuardar } = useZodValidation(modalProductoSchema);
  const errores = errors as ValidationErrors;

  // Semántica fiscal del producto: la da la última compra registrada (mig 111).
  // Sin compras todavía → se asume FC. Manda en TODOS los cálculos de costo:
  // en ZZ lo pagado es el costo final (ya incluye IVA e II, nada se suma encima).
  // Una factura B o C cuesta lo pagado igual que una ZZ (mig 293): sin esto la
  // ficha le recalculaba el costo con IVA como a una A (#1253).
  const tipoCompra: 'ZZ' | 'FC' = tipoParaCostoDeProducto(producto?.ultimo_tipo_compra);
  // Lo que la última compra le sumó al costo por encima de neto + II: flete,
  // pallets y demás cargos prorrateados (utils/costoFinalProducto). Entra en el
  // costo final y en los dos márgenes; sin él la ficha mostraba un costo más
  // bajo que el de la compra.
  const adicionalCompra = adicionalDeCompra(producto, tipoCompra);
  // 1593-b1 (#1593, decisión del dueño del 19/11): la compra deja el costo con IVA
  // ya compuesto (neto + II + cargos y flete netos, más el IVA de cada uno). Esto es
  // lo que tiene por encima de neto + IVA + II: corregir el neto lo conserva.
  const adicionalConIva = adicionalConIvaDeCompra(producto, tipoCompra);

  const { data: marcas = [] } = useMarcasQuery();
  const { data: catalogoII } = useCatalogoIIQuery();
  const encuadresII = catalogoII?.encuadres ?? [];
  const alicuotasII = catalogoII?.alicuotas ?? [];

  const [form, setForm] = useState<ProductoFormData>(producto ? {
    id: producto.id,
    nombre: producto.nombre || '',
    codigo: producto.codigo || '',
    categoria: producto.categoria || '',
    subcategoria_id: producto.subcategoria_id || '',
    marca_id: producto.marca_id || '',
    proveedor_id: producto.proveedor_id || '',
    stock: producto.stock ?? '',
    stock_minimo: producto.stock_minimo ?? null,
    cantidad_minima_venta: producto.cantidad_minima_venta ?? undefined,
    venta_de_a: producto.venta_de_a ?? undefined,
    // Atributo fiscal del producto: preservar el real (ej: 10.5) en vez de resetear a 21.
    // Un exento sin porcentaje (una importación) no es 21: manda la condición (#1380).
    porcentaje_iva: alicuotaIvaVenta(producto),
    condicion_iva: producto.condicion_iva ?? 'gravado',
    costo_sin_iva: producto.costo_sin_iva ?? '',
    costo_con_iva: producto.costo_con_iva ?? '',
    impuestos_internos: producto.impuestos_internos ?? '',
    ii_encuadre_id: producto.ii_encuadre_id != null ? String(producto.ii_encuadre_id) : '',
    precio_sin_iva: producto.precio_sin_iva ?? '',
    precio: producto.precio ?? '',
    // ProductoDB usa `?: T | null`; el form usa `?: T`. Mapeo explícito null → undefined.
    unidades_de_venta_por_fardo: producto.unidades_de_venta_por_fardo ?? undefined,
    etiqueta_bulto: producto.etiqueta_bulto ?? undefined,
    unidades_por_bulto: producto.unidades_por_bulto ?? undefined,
    compra_unidades_factura: producto.compra_unidades_factura ?? null,
    compra_unidades_stock: producto.compra_unidades_stock ?? null,
    compra_etiqueta: producto.compra_etiqueta ?? null
  } : {
    nombre: '',
    codigo: '',
    categoria: '',
    subcategoria_id: '',
    marca_id: '',
    proveedor_id: '',
    stock: '',
    stock_minimo: 10,
    cantidad_minima_venta: undefined,
    venta_de_a: undefined,
    porcentaje_iva: 21,
    condicion_iva: 'gravado',
    costo_sin_iva: '',
    costo_con_iva: '',
    impuestos_internos: '',
    ii_encuadre_id: '',
    precio_sin_iva: '',
    precio: '', // precio_con_iva (precio final al cliente)
    unidades_de_venta_por_fardo: undefined,
    etiqueta_bulto: undefined,
    unidades_por_bulto: undefined,
    compra_unidades_factura: null,
    compra_unidades_stock: null,
    compra_etiqueta: null
  });
  // «Se compra en…» se tipea como texto (CampoNumero) y se lee al guardar con el mismo lector que
  // decide el rojo (`razonCompra`).
  const [compraTexto, setCompraTexto] = useState(() =>
    razonATexto(producto?.compra_unidades_factura, producto?.compra_unidades_stock, producto?.compra_etiqueta));
  const erroresCompra = erroresRazon(compraTexto);
  // El formulario como se abrió: en la edición se guarda sólo lo que cambió (#1561,
  // FRG-5). Sin esto, guardar un cambio de subrubro volvía el precio y los costos a
  // los de la apertura si una compra o un aumento masivo los cambió en el medio.
  const [formInicial] = useState<ProductoFormData>(form);

  // Las unidades por bulto/fardo (de la boleta) y las sueltas por unidad de stock (B20: dejaron el
  // `type="number"`). Vaciar las de la boleta también limpia la etiqueta: sola no tiene sentido y
  // antes generaba un guardado bloqueado.
  const cambiarUnidadesFardo = (n: number | undefined): void => {
    setForm(f => ({ ...f, unidades_de_venta_por_fardo: n, ...(n ? {} : { etiqueta_bulto: undefined }) }));
    if (intentoGuardar && errores.unidades_de_venta_por_fardo) clearFieldError('unidades_de_venta_por_fardo');
  };
  const cambiarUnidadesPorBulto = (n: number | undefined): void => {
    setForm(f => ({ ...f, unidades_por_bulto: n }));
    if (intentoGuardar && errores.unidades_por_bulto) clearFieldError('unidades_por_bulto');
  };
  // null = eligiendo de la lista; un string = escribiendo una nueva.
  const [categoriaNueva, setCategoriaNueva] = useState<string | null>(null);
  const [subrubroNuevo, setSubrubroNuevo] = useState<string | null>(null);
  const [marcaNueva, setMarcaNueva] = useState<string | null>(null);

  // ── Costo promedio (valuación, mig 127) ───────────────────────────────────
  // Solo lectura por defecto: lo recalculan las compras, y desde la mig 407
  // también editar o anular una (#1251, #1252). El admin puede corregirlo a mano
  // para sanear distorsiones. Solo se persiste si se corrigió.
  const [corrigiendoCpp, setCorrigiendoCpp] = useState<boolean>(false);
  const [cppValor, setCppValor] = useState<string>(
    // Con coma: el CPP tiene 4 decimales, y con punto «125.125» se leería ciento veinticinco mil
    // (el punto seguido de tres dígitos es de miles, #1560). Cancelar la corrección usa lo mismo.
    numeroEditable(producto?.costo_promedio)
  );
  const [cppEditado, setCppEditado] = useState<boolean>(false);

  // ── Márgenes (solo UI, bidireccionales con el precio final) ───────────────
  // Lógica del negocio (mig 123):
  //   · MARGEN BRUTO = precio final − costo total (desembolso): la plata que
  //     saliste a pagar vs la cobrada. % = markup sobre el costo total.
  //   · MARGEN NETO  = precio neto (precio/1+IVA%) − costo final (neto + II +
  //     cargos de la compra). Es el margen fiscal FC. % = markup sobre el costo final.
  // Editar cualquiera de los dos % recalcula el precio final (y el otro %).
  //
  // El costo total DEBE respetar el tipo de la última compra (mig 111): en ZZ
  // lo pagado ya es todo (no se le suma IVA ni II encima). Usar la fórmula FC
  // en un producto ZZ inflaba el denominador 21% → el % de margen bruto salía
  // negativo aunque el monto fuera positivo, y al guardar persistía un
  // costo_con_iva inflado.

  /** Costo total (desembolso) y costo final (neto + II + cargos de la compra) desde el form. */
  const costosDesdeForm = (f: ProductoFormData) => ({
    costoTotal: conAdicionalDeCompra(
      calcularCostoFinanciero(f.costo_sin_iva, f.porcentaje_iva, f.impuestos_internos, tipoCompra),
      adicionalConIva,
    ),
    costoReal: conAdicionalDeCompra(calcularCostoReal(f.costo_sin_iva, f.impuestos_internos, tipoCompra), adicionalCompra),
  });

  const margenesDesdeForm = (f: ProductoFormData): { bruto: string; neto: string } => {
    const { costoTotal, costoReal } = costosDesdeForm(f);
    const precioFinal = parsePrecio(String(f.precio));
    const precioNeto = calcularNetoDesdeTotal(f.precio, f.porcentaje_iva, 0);
    return {
      bruto: costoTotal > 0 && precioFinal > 0
        ? calcularMargenPorcentaje(precioFinal, costoTotal).toFixed(1) : '',
      neto: costoReal > 0 && precioNeto > 0
        ? calcularMargenPorcentaje(precioNeto, costoReal).toFixed(1) : '',
    };
  };

  // Inicialización lazy desde el producto (el modal se remonta al abrir).
  const [margenBruto, setMargenBruto] = useState<string>(() => margenesDesdeForm(form).bruto);
  const [margenNeto, setMargenNeto] = useState<string>(() => margenesDesdeForm(form).neto);

  // Recalcula los campos derivados a partir del form:
  //  - costo_con_iva (costo total): FC = neto + IVA + II · ZZ = lo pagado
  //    (mismo criterio que el RPC de compras, mig 111). Este valor SE PERSISTE.
  //  - precio_sin_iva (precio neto) HACIA ATRÁS desde el precio final. OJO: la
  //    VENTA no discrimina imp. internos (no somos agente, mig 122): el precio
  //    neto es precio / (1 + IVA%), sin II. El II solo afecta el costo.
  const recalcularTotales = (nuevoForm: ProductoFormData): ProductoFormData => {
    // Con lo que sumó la compra (1593-b1): sin esto, cualquier cambio de la ficha
    // le borraba los cargos al costo con IVA al guardar.
    const costoTotal = conAdicionalDeCompra(
      calcularCostoFinanciero(nuevoForm.costo_sin_iva, nuevoForm.porcentaje_iva, nuevoForm.impuestos_internos, tipoCompra),
      adicionalConIva,
    );
    const precioNeto = calcularNetoDesdeTotal(nuevoForm.precio, nuevoForm.porcentaje_iva, 0);
    return {
      ...nuevoForm,
      costo_con_iva: costoTotal ? costoTotal.toFixed(2) : '',
      precio_sin_iva: precioNeto ? precioNeto.toFixed(2) : ''
    };
  };

  const aplicarForm = (nuevoForm: ProductoFormData): void => {
    const conTotales = recalcularTotales(nuevoForm);
    setForm(conTotales);
    const margenes = margenesDesdeForm(conTotales);
    setMargenBruto(margenes.bruto);
    setMargenNeto(margenes.neto);
  };

  // Cambios de costo/atributos fiscales: el precio final se mantiene, se
  // recalculan derivados y ambos márgenes.
  const handleCostoSinIvaChange = (valor: string): void => aplicarForm({ ...form, costo_sin_iva: valor });
  // El encuadre define la tasa (mig 277). La ficha calcula con la MISMA tasa
  // que la base le va a poner al guardar —el espejo de `derivar_ii_producto`—,
  // porque el costo real y el costo promedio inicial se calculan acá: si la
  // ficha costeara con otra tasa, el producto nacería con un costo que no
  // coincide con su propio impuesto interno.
  // Volver a "sin definir" no toca la tasa: la base conserva la heredada.
  const handleEncuadreChange = (encuadreId: string): void => {
    const tasa = tasaEfectivaEncuadre(encuadreId, fechaLocalISO(), alicuotasII);
    aplicarForm({
      ...form,
      ii_encuadre_id: encuadreId,
      ...(tasa === null ? {} : { impuestos_internos: tasa }),
    });
  };
  const encuadreElegido = encuadresII.find(e => e.id === form.ii_encuadre_id);
  const alicuotaElegida = alicuotaVigente(form.ii_encuadre_id, fechaLocalISO(), alicuotasII);
  const tasaIIMostrada = parseFloat(String(form.impuestos_internos)) || 0;
  // La condición y la alícuota se eligen juntas: cambiar a exento/no gravado
  // pone la tasa en 0, que es lo que después hereda la venta.
  const handleCondicionIvaChange = (clave: string): void => {
    const opcion = OPCIONES_CONDICION_IVA.find(o => o.clave === clave);
    if (!opcion) return;
    aplicarForm({ ...form, condicion_iva: opcion.condicion, porcentaje_iva: opcion.porcentaje });
  };

  // Cambio de PRECIO FINAL (lo edita el usuario) → recalcula neto + márgenes.
  const handlePrecioChange = (valor: string): void => {
    aplicarForm({ ...form, precio: valor });
    if (intentoGuardar && errores.precio) {
      clearFieldError('precio');
    }
  };

  // Margen BRUTO editado → precio final = costo total × (1 + %).
  const handleMargenBrutoChange = (valor: string): void => {
    setMargenBruto(valor);
    const { costoTotal } = costosDesdeForm(form);
    if (costoTotal > 0 && valor.trim() !== '' && !Number.isNaN(parseFloat(valor))) {
      const precioFinal = calcularPrecioDesdeMargen(costoTotal, valor);
      aplicarForm({ ...form, precio: precioFinal.toFixed(2) });
      setMargenBruto(valor); // preservar lo tipeado (aplicarForm lo pisa con el derivado)
      if (intentoGuardar && errores.precio) clearFieldError('precio');
    }
  };

  // Margen NETO editado → precio neto = costo real × (1 + %) → precio final = neto × (1 + IVA%).
  const handleMargenNetoChange = (valor: string): void => {
    setMargenNeto(valor);
    const { costoReal } = costosDesdeForm(form);
    if (costoReal > 0 && valor.trim() !== '' && !Number.isNaN(parseFloat(valor))) {
      const precioNeto = calcularPrecioDesdeMargen(costoReal, valor);
      const iva = parseFloat(String(form.porcentaje_iva)) || 0;
      const precioFinal = precioNeto * (1 + iva / 100);
      aplicarForm({ ...form, precio: precioFinal.toFixed(2) });
      setMargenNeto(valor); // preservar lo tipeado
      if (intentoGuardar && errores.precio) clearFieldError('precio');
    }
  };

  const handleFieldChange = (field: keyof ProductoFormData, value: string | number | null): void => {
    setForm({ ...form, [field]: value });
    if (intentoGuardar && errores[field]) {
      clearFieldError(field);
    }
  };

  // ── Stock: saldo vivo, no campo del form ─────────────────────────────────
  // Lo mueven los pedidos y las compras mientras la ficha está abierta. Se
  // manda SOLO si el admin lo cambió a mano, y con el valor que vio al abrir.
  const esEdicion = Boolean(producto);
  const stockOriginal = Number(producto?.stock ?? 0);
  const stockCambiado = esEdicion && Number(form.stock) !== stockOriginal;

  // Un rubro desactivado ya no se ofrece para productos nuevos (CAT-11, #1596), pero
  // el producto que ya lo tiene lo sigue mostrando: sin esta opción el select caía
  // en "Sin categoría" y parecía que la ficha lo había perdido.
  const opcionesCategoria = useMemo(() => {
    const base = categorias.map(cat => ({ valor: getCategoryName(cat), texto: getCategoryName(cat) }));
    const propia = producto?.categoria;
    if (propia && !base.some(o => o.valor === propia)) {
      const sinFila = rubrosDesactivados !== undefined && !rubrosDesactivados.includes(propia);
      base.push({ valor: propia, texto: sinFila ? `${propia} (no es un rubro de la lista)` : `${propia} (desactivada)` });
    }
    return base;
  }, [categorias, producto?.categoria, rubrosDesactivados]);

  const subrubrosDelRubro = subrubros
    .filter(s => s.rubro === form.categoria)
    .sort((a, b) => a.nombre.localeCompare(b.nombre));

  // Qué se puede hacer en el campo Subrubro: ver utils/subrubroFicha. Crear
  // categorías es sólo de admin (RLS mt_categorias_insert).
  // Un rubro desactivado SÍ es una fila de `categorias` (sólo se oculta, CAT-11 de
  // #1596): contarlo, o el campo quedaba deshabilitado con «este rubro todavía no
  // está cargado», que no es verdad.
  const rubrosConFilaFicha = useMemo(
    () => (rubrosConFila && rubrosDesactivados ? [...rubrosConFila, ...rubrosDesactivados] : rubrosConFila),
    [rubrosConFila, rubrosDesactivados],
  );
  const estadoSub = estadoSubrubro({
    rubro: form.categoria || '',
    rubroNuevo: categoriaNueva,
    rubrosConFila: rubrosConFilaFicha,
    cantidadSubrubros: subrubrosDelRubro.length,
    puedeCrear: esAdmin,
  });
  const subrubroEscrito = estadoSub.visible && !estadoSub.deshabilitado && estadoSub.puedeCrear && subrubroNuevo?.trim()
    ? subrubroNuevo
    : '';

  // D1 de #1774: el mínimo que no es múltiplo de la venta de a N va en rojo en vivo, con su motivo, y
  // no se guarda (el schema lo repite al guardar).
  const errorMinimoPaso = errorMinimoNoMultiplo(Number(form.cantidad_minima_venta) || null, Number(form.venta_de_a) || null);

  const handleSubmit = (): void => {
    if (ilegibles.hay || errorMinimoPaso || hayErroresRazon(erroresCompra)) return;
    // La etiqueta es accesoria al fardo: sin unidades configuradas no tiene
    // sentido persistirla. Normalizar acá hace de defensa en profundidad por
    // si la UI dejó pasar un valor (ej. autocompletado del browser).
    const razonCompra = leerRazon(compraTexto);
    const formNormalizado: ProductoFormData = {
      ...(form.unidades_de_venta_por_fardo ? form : { ...form, etiqueta_bulto: undefined }),
      compra_unidades_factura: razonCompra.unidadesFactura,
      compra_unidades_stock: razonCompra.unidadesStock,
      compra_etiqueta: razonCompra.etiqueta,
    };
    const result = validate(formNormalizado);
    if (result.success) {
      // `costo_real` lo fija la compra, con el flete y los cargos adentro. La
      // ficha lo reescribe sólo si se tocó el costo (neto o tasa de II) —y aun
      // así conserva lo que sumó la compra— o si el producto no tiene uno.
      // Antes lo recalculaba como neto + II en CADA guardado: cambiar un
      // subrubro o un precio le borraba el flete al costo de reposición.
      const costoReal = costosDesdeForm(formNormalizado).costoReal;
      const grabarCostoReal = !producto
        || !(Number(producto.costo_real) > 0)
        || costoEditadoEnFicha(producto, formNormalizado);
      // CPP: solo se persiste si el admin lo corrigió a mano (undefined = no tocar).
      const cppCorregido = cppEditado && corrigiendoCpp
        ? (parsePrecio(cppValor) > 0 ? parsePrecio(cppValor) : null)
        : undefined;
      const guardado: ProductoFormData = {
        ...formNormalizado,
        // Antes el nombre nuevo iba directo a `categoria` como texto, y como
        // nadie creaba la fila en `categorias` el producto quedaba sin
        // `categoria_id`. Ahora viaja aparte y lo crea el container.
        categoria_nueva: categoriaNueva?.trim() ? categoriaNueva : undefined,
        marca_nueva: marcaNueva?.trim() ? marcaNueva : undefined,
        subrubro_nuevo: subrubroEscrito || undefined,
        // '' es la opción "sin marca" del select; la columna es una FK y no
        // acepta string vacío.
        marca_id: formNormalizado.marca_id || null,
        // Solo vale si el rubro sigue siendo el del subrubro elegido (o se
        // tipeó un rubro nuevo, que todavía no tiene subrubros).
        // Un subrubro nuevo manda sobre el elegido: lo resuelve el container.
        subcategoria_id: !subrubroEscrito
          && estadoSub.visible && !estadoSub.deshabilitado
          && subrubrosDelRubro.some(s => s.id === formNormalizado.subcategoria_id) && !categoriaNueva?.trim()
          ? formNormalizado.subcategoria_id || null
          : null,
        // 0 / vacío significan "sin mínimo": la columna es NULL, no 0 (el CHECK
        // de la mig 147 exige > 0).
        cantidad_minima_venta: Number(formNormalizado.cantidad_minima_venta) > 0
          ? Number(formNormalizado.cantidad_minima_venta)
          : null,
        // De a 1 es lo de siempre: 0, 1 y vacío se guardan NULL (el CHECK pide de 2 en adelante).
        venta_de_a: Number(formNormalizado.venta_de_a) > 1 ? Number(formNormalizado.venta_de_a) : null,
        // Vacío = "no cargado": la columna es NULL, no 0 (CHECK > 0, mig XXX).
        unidades_por_bulto: Number(formNormalizado.unidades_por_bulto) > 0
          ? Number(formNormalizado.unidades_por_bulto)
          : null,
        // CAT-12 (#1596): vaciar el campo es "borrar", no "no tocar". Un `undefined` acá
        // no se escribía (`updateProducto` lo toma como "no tocar") y la ficha decía
        // "Producto actualizado" con el valor viejo todavía en la base. Mismo criterio
        // para la etiqueta, que se vacía junto con las unidades o sola.
        unidades_de_venta_por_fardo: Number(formNormalizado.unidades_de_venta_por_fardo) > 0
          ? Number(formNormalizado.unidades_de_venta_por_fardo)
          : null,
        etiqueta_bulto: formNormalizado.etiqueta_bulto?.trim() ? formNormalizado.etiqueta_bulto : '',
        id: producto?.id,
        ...(grabarCostoReal ? { costo_real: costoReal > 0 ? costoReal : null } : {}),
        ...(cppCorregido !== undefined ? { costo_promedio: cppCorregido } : {}),
        // El stock es un saldo vivo, no un campo de la ficha: entre que se
        // abre el modal y se guarda, el preventista pudo haber vendido. Si el
        // admin no lo tocó, no viaja (undefined = "no tocar"). Si lo tocó,
        // viaja con el valor esperado para que el update aborte si el saldo
        // cambió en el medio, en vez de pisar las ventas.
        ...(esEdicion
          ? (stockCambiado
              ? { stock_esperado: stockOriginal }
              : { stock: undefined })
          : {}),
      };
      onSave(esEdicion
        ? soloLoCambiado(guardado, formInicial, formNormalizado, {
            categoriaNueva: !!categoriaNueva?.trim(),
            subrubroNuevo: !!subrubroEscrito,
            marcaNueva: !!marcaNueva?.trim(),
          })
        : guardado);
      return;
    }
    // Validación falló: scrollear al primer mensaje de error inline para que sea visible
    // (el body del modal tiene overflow-y-auto y el error puede quedar fuera del viewport).
    requestAnimationFrame(() => {
      const firstErrorMsg = document.querySelector<HTMLElement>('p.text-red-500');
      firstErrorMsg?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  };

  const inputClass = (field: string): string => `w-full px-3 py-2 border rounded-lg ${errores[field] ? 'border-red-500 bg-red-50' : ''}`;

  // El costo total que se muestra y contra el que se mide el margen bruto: el
  // costo con IVA tal como lo deja la compra (1593-b1: ya trae los cargos y su
  // IVA) o como lo recalcula la ficha al corregir el neto.
  const costoTotalMostrado = parsePrecio(String(form.costo_con_iva));

  const claveActualIva = claveCondicionIva(form.condicion_iva, form.porcentaje_iva);

  return (
<RegistroIlegiblesContext.Provider value={ilegibles.registro}>
    <ModalBase title={producto ? 'Editar Producto' : 'Nuevo Producto'} onClose={onClose} maxWidth="max-w-lg">
      <div className="p-4 space-y-4 max-h-[70vh] overflow-y-auto">
        {/* Informacion basica */}
        <div className="grid grid-cols-2 gap-4">
          <div className="col-span-2 sm:col-span-1">
            <label className="block text-sm font-medium mb-1">Codigo</label>
            <input
              type="text"
              value={form.codigo || ''}
              onChange={(e: ChangeEvent<HTMLInputElement>) => handleFieldChange('codigo', e.target.value)}
              // Se guarda sin los espacios de los bordes (1561-b1): se muestra así al salir.
              onBlur={(e) => {
                const limpio = codigoParaGuardar(e.target.value) ?? ''
                if (limpio !== e.target.value) handleFieldChange('codigo', limpio)
              }}
              className={inputClass('codigo')}
              placeholder="SKU o codigo interno"
            />
            {errores.codigo && <p className="text-red-500 text-xs mt-1">{errores.codigo}</p>}
          </div>
          <div className="col-span-2 sm:col-span-1">
            <label className="block text-sm font-medium mb-1">Stock *</label>
            <NumberInput
              integer
              min={0}
              max={STOCK_MAXIMO}
              motivoMax={MOTIVO_STOCK_MAXIMO}
              emptyValue={0}
              value={Number(form.stock) || 0}
              onChange={(n) => handleFieldChange('stock', n)}
              commitOnChange
              className={inputClass('stock')}
            />
            {errores.stock && <p className="text-red-500 text-xs mt-1">{errores.stock}</p>}
            {esEdicion && (
              <p className="text-xs text-gray-500 mt-1">
                {stockCambiado
                  ? `Ajuste manual: ${stockOriginal} → ${Number(form.stock) || 0}. Si entra una venta antes de guardar, el ajuste se rechaza y hay que rehacerlo.`
                  : 'Lo mueven solos las compras y los pedidos. Guardar la ficha no lo toca salvo que lo edites acá.'}
              </p>
            )}
          </div>
        </div>

        {/* Los dos mínimos, juntos y con la diferencia explícita: uno mira el
            depósito (cuándo reponer), el otro mira la venta (cuánto es lo
            menos que se puede pedir). Se confundían por el nombre parecido. */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium mb-1">Stock mínimo de seguridad</label>
            <NumberInput
              integer
              min={0}
              max={STOCK_MAXIMO}
              motivoMax={MOTIVO_STOCK_MINIMO_MAXIMO}
              value={form.stock_minimo}
              onChange={(n) => handleFieldChange('stock_minimo', n)}
              onVaciar={() => handleFieldChange('stock_minimo', null)}
              commitOnChange
              className={inputClass('stock_minimo')}
              placeholder="10"
            />
            {errores.stock_minimo && <p className="text-red-500 text-xs mt-1">{errores.stock_minimo}</p>}
            <p className="text-xs text-gray-500 mt-1">
              Alerta de reposición: avisa cuando el stock llega a este valor o baja de él. Vacío = 10. 0 = sin alerta para este producto. No bloquea ventas.
            </p>
          </div>

          <div>
            <label className="block text-sm font-medium mb-1">Mínimo de venta (por pedido)</label>
            <NumberInput
              integer
              min={0}
              emptyValue={0}
              value={form.cantidad_minima_venta ?? 0}
              onChange={(n) => handleFieldChange('cantidad_minima_venta', n > 0 ? n : 0)}
              commitOnChange
              aria-label="Mínimo de venta (por pedido)"
              aria-invalid={errorMinimoPaso ? true : undefined}
              className={errorMinimoPaso ? 'w-full px-3 py-2 border rounded-lg border-red-500 bg-red-50' : inputClass('cantidad_minima_venta')}
              placeholder="0"
            />
            {(errorMinimoPaso ?? errores.cantidad_minima_venta) && (
              <p role="alert" className="text-red-500 text-xs mt-1">{errorMinimoPaso ?? errores.cantidad_minima_venta}</p>
            )}
            <p className="text-xs text-gray-500 mt-1">
              Lo menos que se puede pedir de este sabor. Bloquea el pedido en la app y en el bot. 0 = sin mínimo.
            </p>
          </div>

          <div>
            <label htmlFor="producto-venta-de-a" className="block text-sm font-medium mb-1">Se vende de a</label>
            <NumberInput
              id="producto-venta-de-a"
              integer
              min={0}
              max={VENTA_DE_A_MAXIMA}
              motivoMax="La venta de a N va hasta 99.999.999"
              emptyValue={0}
              value={form.venta_de_a ?? 0}
              onChange={(n) => handleFieldChange('venta_de_a', n > 0 ? n : 0)}
              commitOnChange
              className={inputClass('venta_de_a')}
              placeholder="1"
            />
            {errores.venta_de_a && <p className="text-red-500 text-xs mt-1">{errores.venta_de_a}</p>}
            <p className="text-xs text-gray-500 mt-1">
              Con 3, el pedido lleva 3, 6, 9… y el + y el − del carrito van de a 3. El mínimo tiene que ser múltiplo. Vacío o 1 = de a una.
            </p>
          </div>
        </div>

        <div>
          <label className="block text-sm font-medium mb-1">Nombre *</label>
          <input
            type="text"
            value={form.nombre}
            onChange={(e: ChangeEvent<HTMLInputElement>) => handleFieldChange('nombre', e.target.value)}
            className={inputClass('nombre')}
          />
          {errores.nombre && <p className="text-red-500 text-xs mt-1">{errores.nombre}</p>}
        </div>

        <SelectorConAlta
          sustantivo="categoría"
          opciones={opcionesCategoria}
          valor={form.categoria || ''}
          onValor={(categoria) => { setForm({ ...form, categoria, subcategoria_id: '' }); setSubrubroNuevo(null); }}
          nuevo={categoriaNueva}
          onNuevo={setCategoriaNueva}
        />

        {/* Subrubro (mig 270): cascada rubro -> subrubro. Se ve siempre que haya un
            rubro elegido; qué se puede hacer adentro lo decide estadoSubrubro. */}
        {estadoSub.visible && (
          <div>
            <div className="flex justify-between items-center gap-2 mb-1">
              <label htmlFor="producto-subcategoria" className="block text-sm font-medium">Subrubro</label>
              {!estadoSub.deshabilitado && estadoSub.puedeCrear && estadoSub.puedeElegir && (
                <button
                  type="button"
                  onClick={() => setSubrubroNuevo(subrubroNuevo === null ? '' : null)}
                  className="text-sm text-blue-600 hover:text-blue-700"
                >
                  {subrubroNuevo === null ? '+ Nuevo subrubro' : 'Elegir subrubro existente'}
                </button>
              )}
            </div>
            {estadoSub.deshabilitado ? (
              <>
                <select id="producto-subcategoria" disabled value="" className="w-full px-3 py-2 border rounded-lg bg-gray-100 text-gray-500">
                  <option value="">Sin subrubro</option>
                </select>
                <p className="text-xs text-gray-500 mt-1">{estadoSub.motivo}</p>
              </>
            ) : (estadoSub.puedeCrear && (!estadoSub.puedeElegir || subrubroNuevo !== null)) ? (
              <>
                <input
                  id="producto-subcategoria"
                  type="text"
                  value={subrubroNuevo ?? ''}
                  onChange={(e: ChangeEvent<HTMLInputElement>) => setSubrubroNuevo(e.target.value)}
                  className="w-full px-3 py-2 border rounded-lg uppercase"
                  placeholder="Escribí un subrubro nuevo (opcional)"
                />
                <p className="text-xs text-gray-500 mt-1">
                  Se crea al guardar el producto, dentro del rubro elegido. Si ya existe, se usa el que está.
                </p>
              </>
            ) : (
              <select
                id="producto-subcategoria"
                value={form.subcategoria_id || ''}
                onChange={(e: ChangeEvent<HTMLSelectElement>) => setForm({ ...form, subcategoria_id: e.target.value })}
                className="w-full px-3 py-2 border rounded-lg"
              >
                <option value="">Sin subrubro</option>
                {subrubrosDelRubro.map(s => (
                  <option key={s.id} value={s.id}>{s.nombre}</option>
                ))}
              </select>
            )}
          </div>
        )}

        {/* Marca (mig 158). Independiente de la categoría: un producto es
            Manaos (marca) y gaseosas (categoría). La usan los objetivos por
            marca, así que un producto nuevo sin marca queda fuera de esa
            medición. */}
        <SelectorConAlta
          sustantivo="marca"
          opciones={marcas.filter(m => m.activa).map(m => ({ valor: m.id, texto: m.nombre }))}
          valor={form.marca_id || ''}
          onValor={(marca_id) => setForm({ ...form, marca_id })}
          nuevo={marcaNueva}
          onNuevo={setMarcaNueva}
        />

        {/* Proveedor */}
        {proveedores.length > 0 && (
          <div>
            <label className="block text-sm font-medium mb-1">Proveedor</label>
            <select
              value={form.proveedor_id || ''}
              onChange={(e: ChangeEvent<HTMLSelectElement>) => setForm({ ...form, proveedor_id: e.target.value })}
              className="w-full px-3 py-2 border rounded-lg"
            >
              <option value="">Sin proveedor</option>
              {proveedores.map(prov => (
                <option key={prov.id} value={prov.id}>{prov.nombre}</option>
              ))}
            </select>
          </div>
        )}

        {/* Bulto / Fardo: cuántas unidades de venta hacen un fardo y cómo lo llamamos */}
        {/* La etiqueta es accesoria al fardo: si no hay unidades configuradas, */}
        {/* la etiqueta queda deshabilitada y no se persiste. */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-sm font-medium mb-1">Unidades por bulto/fardo</label>
            {/* B20 (D17): un NumberInput (era `type="number"`): la tecla del punto es la coma y lo
                que no se entiende no se guarda. */}
            <NumberInput
              min={0}
              value={form.unidades_de_venta_por_fardo ?? null}
              onChange={(n) => cambiarUnidadesFardo(n)}
              onVaciar={() => cambiarUnidadesFardo(undefined)}
              className={inputClass('unidades_de_venta_por_fardo')}
              placeholder="ej. 2"
            />
            <p className="text-xs text-gray-500 mt-1">
              Cuántas unidades de venta hacen 1 fardo. Si 1 unidad = medio fardo, poné 2.
            </p>
            {errores.unidades_de_venta_por_fardo && (
              <p className="text-red-500 text-xs mt-1">{errores.unidades_de_venta_por_fardo}</p>
            )}
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">Etiqueta del bulto</label>
            <input
              type="text"
              value={form.unidades_de_venta_por_fardo ? (form.etiqueta_bulto ?? '') : ''}
              onChange={(e: ChangeEvent<HTMLInputElement>) => {
                setForm({
                  ...form,
                  etiqueta_bulto: e.target.value === '' ? undefined : e.target.value.toUpperCase()
                })
                if (intentoGuardar && errores.etiqueta_bulto) {
                  clearFieldError('etiqueta_bulto');
                }
              }}
              disabled={!form.unidades_de_venta_por_fardo}
              className={`${inputClass('etiqueta_bulto')} uppercase disabled:bg-gray-100 disabled:cursor-not-allowed`}
              placeholder={form.unidades_de_venta_por_fardo ? 'FARDO' : 'Configura unidades primero'}
              maxLength={20}
            />
            <p className="text-xs text-gray-500 mt-1">FARDO, CAJA, PACK, BULTO...</p>
            {errores.etiqueta_bulto && (
              <p className="text-red-500 text-xs mt-1">{errores.etiqueta_bulto}</p>
            )}
          </div>
        </div>

        {/* Unidades sueltas por unidad de stock (mig XXX, #950): no es lo mismo que */}
        {/* "unidades por bulto/fardo" de arriba (eso es la aclaración de la boleta). */}
        <div>
          <label htmlFor="producto-unidades-por-bulto" className="block text-sm font-medium mb-1">
            Unidades sueltas por unidad de stock
          </label>
          {/* B20 (D17): un NumberInput entero (era `type="number"`): una coma no es una cantidad.
              Sin commitOnChange: confirma al salir, así lo que no se entiende vuelve a lo que había. */}
          <NumberInput
            id="producto-unidades-por-bulto"
            integer
            value={form.unidades_por_bulto ?? null}
            onChange={(n) => cambiarUnidadesPorBulto(n)}
            onVaciar={() => cambiarUnidadesPorBulto(undefined)}
            className={inputClass('unidades_por_bulto')}
            placeholder="ej. 6"
          />
          <p className="text-xs text-gray-500 mt-1">
            Cuántas botellas o paquetes sueltos trae 1 unidad de stock: Manaos 3L = 6, Placer 500 = 12, papas = 1.
            Lo usan los regalos de las promos: se descuenta 1 unidad de stock cada esa cantidad regalada.
          </p>
          {errores.unidades_por_bulto && (
            <p className="text-red-500 text-xs mt-1">{errores.unidades_por_bulto}</p>
          )}
        </div>


        {/* «Se compra en…» (#1775): la unidad de la factura cuando no es la de stock. */}
        <fieldset className="border rounded-lg p-3" aria-labelledby="producto-se-compra-en">
          <legend id="producto-se-compra-en" className="px-1 text-sm font-medium">Se compra en…</legend>
          <div className="flex flex-wrap items-start gap-2 text-sm">
            <div className="w-24">
              <CampoNumero
                id="producto-compra-unidades-factura"
                aria-label="Unidades de la factura"
                entero
                value={compraTexto.unidadesFactura}
                onChange={(t) => setCompraTexto(c => ({ ...c, unidadesFactura: t }))}
                motivo={erroresCompra.unidadesFactura ?? null}
                className={inputClass('compra_unidades_factura')}
                placeholder="1"
              />
            </div>
            <span className="pt-2">de la factura son</span>
            <div className="w-24">
              <CampoNumero
                id="producto-compra-unidades-stock"
                aria-label="Unidades de stock"
                entero
                value={compraTexto.unidadesStock}
                onChange={(t) => setCompraTexto(c => ({ ...c, unidadesStock: t }))}
                motivo={erroresCompra.unidadesStock ?? null}
                className={inputClass('compra_unidades_stock')}
                placeholder="12"
              />
            </div>
            <span className="pt-2">de stock</span>
          </div>
          <div className="mt-2">
            <label htmlFor="producto-compra-etiqueta" className="block text-xs font-medium mb-1 text-gray-600">
              Rótulo de la unidad de la factura (opcional)
            </label>
            <input
              id="producto-compra-etiqueta"
              type="text"
              value={compraTexto.etiqueta}
              onChange={(e: ChangeEvent<HTMLInputElement>) => setCompraTexto(c => ({ ...c, etiqueta: e.target.value }))}
              className={`w-full px-3 py-2 border rounded-lg ${erroresCompra.etiqueta ? 'border-red-500 bg-red-50' : ''}`}
              placeholder="caja"
              maxLength={ETIQUETA_COMPRA_MAXIMA + 10}
            />
            {erroresCompra.etiqueta && <p className="text-red-500 text-xs mt-1">{erroresCompra.etiqueta}</p>}
          </div>
          <p className="text-xs text-gray-500 mt-2">
            Para productos que el proveedor factura en otra unidad que la que stockeás: «1 de la factura son 12 de stock»
            (caja de 12 facturada, stock en unidades) o «12 de la factura son 1 de stock». Vacío = 1 a 1. Una equivalencia del proveedor lo pisa.
          </p>
        </fieldset>

        {/* Seccion de IVA */}
        <div className="border-t pt-4">
          <h3 className="text-sm font-semibold text-gray-700 mb-3">Configuracion Impositiva</h3>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium mb-1 text-gray-600">Condición IVA</label>
              <select
                value={claveActualIva}
                onChange={(e: ChangeEvent<HTMLSelectElement>) => handleCondicionIvaChange(e.target.value)}
                className="w-full px-3 py-2 border rounded-lg text-sm"
              >
                {/* Un par legacy que no esté en la lista se muestra tal cual en
                    vez de dejar el select en blanco mintiendo sobre el valor. */}
                {!OPCIONES_CONDICION_IVA.some(o => o.clave === claveActualIva) && (
                  <option value={claveActualIva}>{form.porcentaje_iva}% (sin clasificar)</option>
                )}
                {OPCIONES_CONDICION_IVA.map(opt => (
                  <option key={opt.clave} value={opt.clave}>{opt.label}</option>
                ))}
              </select>
              <p className="text-xs text-gray-500 mt-1">
                {form.condicion_iva === 'gravado'
                  ? 'Se aplica solo sobre el neto'
                  : 'Sin IVA: la venta de este producto no lo discrimina'}
              </p>
            </div>
            <div>
              <label htmlFor="ficha-ii-encuadre" className="block text-xs font-medium mb-1 text-gray-600">Imp. internos (encuadre)</label>
              <select
                id="ficha-ii-encuadre"
                value={form.ii_encuadre_id}
                onChange={(e: ChangeEvent<HTMLSelectElement>) => handleEncuadreChange(e.target.value)}
                className="w-full px-3 py-2 border rounded-lg text-sm"
              >
                <option value="">Sin definir</option>
                {encuadresII
                  .filter(e => e.activo || e.id === form.ii_encuadre_id)
                  .map(e => (
                    <option key={e.id} value={e.id}>{e.nombre}</option>
                  ))}
              </select>
              {/* La tasa no se tipea: sale del encuadre. Con "sin definir" se
                  muestra la heredada, que es la que la base conserva. */}
              <p className="text-xs text-gray-500 mt-1">
                {encuadreElegido
                  ? `${alicuotaElegida ? formatearNominal(alicuotaElegida.tasa_nominal) : 'Sin alícuota vigente'} nominal · ${String(tasaIIMostrada).replace('.', ',')}% sobre el neto`
                  : tasaIIMostrada > 0
                    ? `Sin definir · conserva ${String(tasaIIMostrada).replace('.', ',')}% sobre el neto`
                    : 'Sin definir'}
              </p>
              {encuadreElegido?.criterio && (
                <p className="text-xs text-gray-400 mt-0.5">{encuadreElegido.criterio}</p>
              )}
            </div>
          </div>
        </div>

        {/* Seccion de Costos */}
        <div className="border-t pt-4">
          <h3 className="text-sm font-semibold text-gray-700 mb-3">Costos (compra)</h3>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs font-medium mb-1 text-gray-600">Costo Neto</label>
              <NumberInput
                min={0}
                emptyValue={0}
                value={parsePrecio(form.costo_sin_iva)}
                onChange={(n) => handleCostoSinIvaChange(String(n))}
                commitOnChange
                className="w-full px-3 py-2 border rounded-lg text-sm"
                placeholder="0.00"
              />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1 text-gray-600">Imp. Internos ($)</label>
              <input
                type="text"
                value={numeroConMiles(redondear(parsePrecio(form.costo_sin_iva) * ((parseFloat(String(form.impuestos_internos)) || 0) / 100), 2))}
                readOnly
                className="w-full px-3 py-2 border rounded-lg text-sm bg-gray-100"
              />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1 text-gray-600">
                Costo final (reposición){producto?.ultimo_tipo_compra ? ` (últ. ${producto.ultimo_tipo_compra})` : ''}
              </label>
              <input
                type="text"
                value={numeroConMiles(redondear(costosDesdeForm(form).costoReal, 2))}
                readOnly
                className="w-full px-3 py-2 border-2 border-blue-300 rounded-lg text-sm bg-blue-50 font-semibold"
                title="Costo unitario final de la última compra: neto + imp. internos (si FC) + flete y cargos prorrateados. La base para fijar precios."
              />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1 text-gray-600">
                {tipoCompra === 'ZZ' ? 'Costo total (lo pagado)' : 'Costo total (con IVA)'}
                {adicionalCompra !== 0 ? ' + cargos' : ''}
              </label>
              <input
                type="text"
                value={costoTotalMostrado ? numeroConMiles(redondear(costoTotalMostrado, 2)) : ''}
                readOnly
                className="w-full px-3 py-2 border rounded-lg text-sm bg-gray-100"
                placeholder="0.00"
              />
            </div>
          </div>
          <p className="text-xs text-gray-500 mt-2">
            {tipoCompra === 'ZZ'
              ? 'Última compra ZZ: el costo es lo pagado (sin add-on de II)'
              : 'Costo final = neto + imp. internos'}
            {adicionalCompra !== 0
              ? ` + ${formatPrecio(adicionalCompra)} por unidad que sumó la última compra (flete, pallets y demás cargos prorrateados, y el ajuste del imp. interno declarado, si lo hubo).`
              : '.'}
            {tipoCompra === 'ZZ' ? '' : ' El IVA es crédito fiscal, no costo.'}
          </p>

          {/* De dónde sale el costo final: la compra que lo fijó, abierta por
              cargo. Solo en edición, como los lotes. */}
          {producto?.id && (
            <Suspense fallback={null}>
              <ProductoUltimaCompra
                productoId={String(producto.id)}
                costoFinalFicha={Number(producto.costo_real) > 0 ? Number(producto.costo_real) : null}
              />
            </Suspense>
          )}

          {/* Costo promedio ponderado (valuación/CMV, mig 127). Solo en edición:
              un producto nuevo arranca con CPP = costo real. */}
          {producto && (
            <div className="mt-3 p-3 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg">
              <div className="flex items-end gap-3">
                <div className="flex-1">
                  <label className="block text-xs font-medium mb-1 text-amber-800 dark:text-amber-200">
                    Costo promedio (valuación)
                  </label>
                  <NumberInput
                    min={0}
                    emptyValue={0}
                    value={parsePrecio(cppValor)}
                    onChange={(n) => { setCppValor(String(n)); setCppEditado(true); }}
                    commitOnChange
                    disabled={!corrigiendoCpp}
                    className="w-full px-3 py-2 border rounded-lg text-sm font-semibold disabled:bg-amber-100/60 dark:disabled:bg-amber-900/30 disabled:cursor-not-allowed"
                    placeholder="—"
                  />
                </div>
                {esAdmin && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="md"
                    onClick={() => {
                      if (corrigiendoCpp) {
                        // Cancelar: volver al valor original sin persistir
                        setCppValor(numeroEditable(producto?.costo_promedio));
                        setCppEditado(false);
                      }
                      setCorrigiendoCpp(!corrigiendoCpp);
                    }}
                    className="border text-amber-800 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-900/40"
                  >
                    {corrigiendoCpp ? 'Cancelar' : 'Corregir'}
                  </Button>
                )}
              </div>
              <p className="text-xs text-amber-700 dark:text-amber-300 mt-1">
                {corrigiendoCpp
                  ? '⚠ Esto reescribe la valuación de TODO el stock actual y el CMV de las próximas ventas. Usalo solo para corregir distorsiones.'
                  : 'Promedio ponderado de las compras: valúa el stock y el CMV de reportes. Lo recalcula cada compra, y también editarla o anularla.'}
              </p>
            </div>
          )}
        </div>

        {/* Seccion de Precios de Venta */}
        <div className="border-t pt-4">
          <h3 className="text-sm font-semibold text-gray-700 mb-3">Precios de Venta</h3>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium mb-1 text-gray-600">Precio Final (con IVA + Imp.Int.) *</label>
              <NumberInput
                min={0}
                max={PRECIO_MAXIMO}
                motivoMax={MOTIVO_PRECIO_MAXIMO}
                emptyValue={0}
                value={parsePrecio(form.precio)}
                onChange={(n) => handlePrecioChange(String(n))}
                commitOnChange
                className={`w-full px-3 py-2 border rounded-lg font-semibold ${errores.precio ? 'border-red-500 bg-red-50' : ''}`}
                placeholder="0.00"
              />
              {errores.precio && <p className="text-red-500 text-xs mt-1">{errores.precio}</p>}
            </div>
            <div>
              <label className="block text-xs font-medium mb-1 text-gray-600">Precio Neto (calculado)</label>
              <input
                type="text"
                value={form.precio_sin_iva ? numeroConMiles(Number(form.precio_sin_iva)) : ''}
                readOnly
                className="w-full px-3 py-2 border rounded-lg bg-gray-100"
                placeholder="0.00"
              />
            </div>
          </div>

          {/* Márgenes bruto y neto: markup sobre costo, bidireccionales con el precio final */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-3">
            {/* MARGEN BRUTO: precio final − costo total (con IVA + II) */}
            <div className="p-3 bg-gray-50 dark:bg-gray-900 border rounded-lg">
              <p className="text-xs font-semibold text-gray-700 dark:text-gray-200 mb-2">
                Margen BRUTO
                {(costoTotalMostrado > 0 && parsePrecio(String(form.precio)) > 0) && (
                  <span className="ml-2 text-blue-700 dark:text-blue-300">
                    ${(parsePrecio(String(form.precio)) - costoTotalMostrado).toFixed(2)}
                  </span>
                )}
              </p>
              <div className="relative">
                <NumberInput
                  sinMiles
                  value={parsePrecio(margenBruto)}
                  emptyValue={0}
                  onChange={(n) => handleMargenBrutoChange(String(n))}
                  commitOnChange
                  disabled={costoTotalMostrado <= 0}
                  className="w-full px-3 py-2 pr-7 border rounded-lg disabled:bg-gray-100 disabled:cursor-not-allowed"
                  placeholder="0.0"
                />
                <span className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm">%</span>
              </div>
              <p className="text-xs text-gray-500 mt-1">
                Precio final − costo total (con IVA + II{adicionalCompra !== 0 ? ' + cargos de la compra' : ''}). Markup s/ costo total.
              </p>
            </div>

            {/* MARGEN NETO: precio neto − costo final (neto + II + cargos de la compra) */}
            <div className="p-3 bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-800 rounded-lg">
              <p className="text-xs font-semibold text-emerald-800 dark:text-emerald-200 mb-2">
                Margen NETO
                {(() => {
                  const costoReal = costosDesdeForm(form).costoReal;
                  const precioNeto = parsePrecio(String(form.precio_sin_iva));
                  return costoReal > 0 && precioNeto > 0 ? (
                    <span className="ml-2">${(precioNeto - costoReal).toFixed(2)}</span>
                  ) : null;
                })()}
              </p>
              <div className="relative">
                <NumberInput
                  sinMiles
                  value={parsePrecio(margenNeto)}
                  emptyValue={0}
                  onChange={(n) => handleMargenNetoChange(String(n))}
                  commitOnChange
                  disabled={costosDesdeForm(form).costoReal <= 0}
                  className="w-full px-3 py-2 pr-7 border rounded-lg disabled:bg-gray-100 disabled:cursor-not-allowed"
                  placeholder="0.0"
                />
                <span className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm">%</span>
              </div>
              <p className="text-xs text-emerald-700 dark:text-emerald-300 mt-1">
                Precio neto − costo final (neto + II{adicionalCompra !== 0 ? ' + cargos de la compra' : ''}). Markup s/ costo final. Es el margen real si vendés FC.
              </p>
            </div>
          </div>

          {/* Informativo: margen sobre el costo promedio (valuación). Los márgenes
              editables de arriba siguen sobre reposición: esa es la base de pricing. */}
          {(() => {
            const cpp = parsePrecio(cppValor);
            const precioNeto = parsePrecio(String(form.precio_sin_iva));
            if (!(producto && cpp > 0 && precioNeto > 0)) return null;
            return (
              <p className="text-xs text-amber-700 dark:text-amber-300 mt-2">
                Margen s/ costo promedio: {calcularMargenPorcentaje(precioNeto, cpp).toFixed(1)}%
                (${(precioNeto - cpp).toFixed(2)} por unidad — el que verás en reportes hasta agotar el stock valuado).
              </p>
            );
          })()}

          <p className="text-xs text-gray-500 mt-2">
            {/* `?? 21`, no `|| 21`: con la alícuota en 0 (exento / no gravado) el
                precio final NO lleva IVA y decir "21%" acá era mentira. */}
            * {form.condicion_iva === 'gravado'
              ? `El precio final incluye IVA (${form.porcentaje_iva ?? 21}%). El neto se calcula hacia atrás.`
              : 'Producto sin IVA: el precio final es el neto.'}
            {' '}La venta no discrimina imp. internos (no somos agente): el II solo integra el costo.
            Editá cualquiera de los dos márgenes o el precio final indistintamente.
          </p>
        </div>

        {/* Condiciones mayoristas de ESTE producto, con su margen. Solo en
            edición: sin id no hay a qué grupo pertenecer todavía. Los costos
            salen del form, así el margen se mueve mientras editás el costo. */}
        {/* porcentajeIva sale de `alicuotaIvaVenta`, no de `|| 21` ni de `?? 21`:
            con la alícuota en 0 (exento / no gravado) el margen mayorista se
            calculaba dividiendo el precio por 1,21 y salía ~21 puntos peor que el
            real, y un exento sin porcentaje caía al 21 de `?? 21` (#1380). */}
        {/* Vencimientos por lote (migs 223/224). Solo en edición: un producto
            que todavía no existe no tiene stock ni lotes. El stock sale del
            form y no del producto, así la "bolsa sin vencimiento" se mueve
            mientras el admin corrige el stock arriba. */}
        {producto?.id && (
          <Suspense fallback={null}>
            <ProductoLotes
              productoId={Number(producto.id)}
              stock={Number(form.stock) || 0}
            />
          </Suspense>
        )}

        {/* Medidas para repartir costos (mig 278). Solo en edición, como los
            lotes: se guardan contra el id del producto. */}
        {producto?.id && (
          <Suspense fallback={null}>
            <ProductoMedidas productoId={producto.id} />
          </Suspense>
        )}

        {producto?.id && (
          <Suspense fallback={null}>
            <ProductoCondicionesMayoristas
              productoId={producto.id}
              precioLista={parsePrecio(String(form.precio))}
              costoTotal={costosDesdeForm(form).costoTotal}
              costoReal={costosDesdeForm(form).costoReal}
              porcentajeIva={alicuotaIvaVenta({ condicion_iva: form.condicion_iva, porcentaje_iva: Number(form.porcentaje_iva) })}
              puedeEditar={esAdmin}
              onCrearCondicion={onCrearCondicionMayorista}
            />
          </Suspense>
        )}
      </div>
      {/* N4/T2: dice por qué está frenado el Guardar y lleva al campo en rojo. */}
      <AvisoCamposEnRojo className="mb-2" />
      <div className="flex justify-end space-x-3 p-4 border-t bg-gray-50">
        {/* El footer (bg-gray-50) no tiene dark:bg, así que sigue claro en modo
            oscuro: el className pisa también dark:text/dark:hover para que
            siga siendo texto oscuro sobre fondo claro, como el <button> original. */}
        <Button variant="ghost" size="md" onClick={onClose} className="text-gray-700 hover:bg-gray-200 dark:text-gray-700 dark:hover:bg-gray-200">Cancelar</Button>
        <Button variant="primary" size="md" onClick={handleSubmit} disabled={guardando || ilegibles.hay || !!errorMinimoPaso || hayErroresRazon(erroresCompra)} loading={guardando}>Guardar</Button>
      </div>
    </ModalBase>
    </RegistroIlegiblesContext.Provider>
  );
});

export default ModalProducto;
