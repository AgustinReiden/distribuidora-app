import { useState, memo, useRef, useMemo, useEffect, Suspense } from 'react';
import { z } from 'zod';
import { Loader2, MapPin, CreditCard, Clock, Tag, FileText, Users, LocateFixed, AlertCircle, Percent, Plus, Trash2, Lock } from 'lucide-react';
import ModalBase from './ModalBase';
import { Button } from '../ui/Button';
import NumberInput from '../ui/NumberInput';
import FranjasHorariasEditor from '../ui/FranjasHorariasEditor';
import DiasAtencionSelector from '../ui/DiasAtencionSelector';
import { AddressAutocomplete } from '../AddressAutocomplete';
import { useZodValidation } from '../../hooks/useZodValidation';
import { usePreventistasQuery, useZonasEstandarizadasQuery, useCategoriasQuery, useProductosQuery, useClientesQuery, usePreventistaZonasQuery, useDueniosZonasQuery } from '../../hooks/queries';
import { useAuthData } from '../../contexts/AuthDataContext';
import { zonaSugeridaParaAlta, preventistasAlCambiarZona, asignacionFueraDeZona, zonasDelPreventista, textoAvisoFueraDeZona, type AsignacionFueraDeZona } from '../../utils/zonasPreventista';
import { chequearCoordenadaEnZona } from '../../utils/zonaCentroide';
import { formatDistancia } from '../../utils/geo';
import { mensajeDuplicado, type MensajeDuplicado, type VeredictoDuplicadoRPC } from '../../utils/duplicadoCliente';
import { lazyWithReload } from '../../utils/lazyWithReload';
import { errorDeDocumento } from './utils';
import { rubrosParaDescuento } from '../../utils/rubrosParaDescuento';
import { avisoMarcasDelCliente } from '../../utils/montoMinimo';

// La confirmación del aviso de duplicado se renderiza ADENTRO de este modal:
// como hermano en el container quedaría detrás del overlay de Radix y fallaría
// en silencio.
const ModalConfirmacion = lazyWithReload(() => import('./ModalConfirmacion'));
import { useGeolocationCapture } from '../../hooks/useGeolocationCapture';
import { useReverseGeocoding } from '../../hooks/useReverseGeocoding';
import {
  formatCuitInput,
  formatDniInput,
  dniToStorageFormat,
  extractDniFromStorage,
  detectDocumentType,
  formatPrecio
} from '../../utils/formatters';
import {
  serializarFranjas,
  validarFranjas,
  convertirHorarioInicial,
} from '../../utils/horariosCliente';
import type { FranjaHoraria } from '../../utils/horariosCliente';
import type { ClienteDB, TipoComprobanteVenta } from '../../types';
import { RegistroIlegiblesContext, useRegistroIlegibles } from '../../hooks/useRegistroIlegibles';
import { AvisoCamposEnRojo } from '../ui/AvisoCamposEnRojo';
import { useClavesDeRenglones } from '../../hooks/useClavesDeRenglones';
import { useCambiosDesdeApertura } from '../../hooks/useCambiosDesdeApertura';

// Schema CO-LOCADO a propósito (no en lib/schemas.ts): si viviera en ese chunk
// compartido, un deploy podía dejar la versión vieja cacheada en el PWA y
// desincronizarla de la UI de este modal (ver ModalCambioProducto.tsx para el
// incidente que motivó la regla). Co-locado, la validación viaja siempre en
// el mismo chunk que este componente.
// eslint-disable-next-line react-refresh/only-export-components
export const modalClienteSchema = z.object({
  tipo_documento: z.enum(['CUIT', 'DNI']).default('CUIT'),

  numero_documento: z
    .string()
    .transform(val => val.replace(/\D/g, ''))
    .refine(
      (val) => {
        // La validación depende del tipo_documento que no está disponible aquí
        // Se valida por longitud: 11 para CUIT, 7-8 para DNI
        return val.length === 0 || val.length === 11 || (val.length >= 7 && val.length <= 8)
      },
      { message: 'Documento inválido' }
    ),

  razonSocial: z
    .string()
    .min(1, { message: 'La razón social es obligatoria' })
    .transform(val => val.trim())
    .refine(val => val.length >= 2, { message: 'La razón social debe tener al menos 2 caracteres' }),

  nombreFantasia: z
    .string()
    .min(1, { message: 'El nombre de fantasía es obligatorio' })
    .transform(val => val.trim())
    .refine(val => val.length >= 2, { message: 'El nombre de fantasía debe tener al menos 2 caracteres' }),

  direccion: z
    .string()
    .min(1, { message: 'La dirección es obligatoria' })
    .transform(val => val.trim())
    .refine(val => val.length >= 5, { message: 'La dirección debe tener al menos 5 caracteres' }),

  aclaracionDireccion: z.string().optional(),

  telefono: z
    .string()
    .refine(val => !val || val.replace(/\D/g, '').length >= 8, {
      message: 'El teléfono debe tener al menos 8 dígitos'
    })
    .optional(),

  latitud: z.number()
    .min(-90, { message: 'La latitud debe estar entre -90 y 90' })
    .max(90, { message: 'La latitud debe estar entre -90 y 90' })
    .nullable()
    .optional(),
  longitud: z.number()
    .min(-180, { message: 'La longitud debe estar entre -180 y 180' })
    .max(180, { message: 'La longitud debe estar entre -180 y 180' })
    .nullable()
    .optional(),
  contacto: z.string().optional(),
  zona_id: z.string().optional().nullable(),
  horarios_atencion: z.string().optional(),
  rubro: z.string().optional(),
  notas: z.string().optional(),
  limiteCredito: z.coerce.number().nonnegative().default(0),
  diasCredito: z.coerce.number().int().nonnegative().default(30),
  descuentoPorcentaje: z.coerce.number().min(0).max(100).default(0)
})

/** Tipo de documento del cliente */
export type TipoDocumento = 'CUIT' | 'DNI';

/** Datos del formulario de cliente */
export interface ClienteFormData {
  tipo_documento: TipoDocumento;
  numero_documento: string;
  razonSocial: string;
  nombreFantasia: string;
  direccion: string;
  aclaracionDireccion: string;
  latitud: number | null;
  longitud: number | null;
  /** place_id de Google del lugar elegido en el autocompletado (mig 151). */
  place_id: string | null;
  telefono: string;
  contacto: string;
  /** FK a tabla zonas. Cadena vacía representa "sin zona". */
  zona_id: string;
  horarios_atencion: string;
  /** Días que abre, bitmask Lunes→Domingo. null = abre todos (mig 140). */
  dias_atencion: string | null;
  /** @deprecated (mig 140) ya no se edita; el horario canónico es horarios_atencion. */
  horario_entrega: string;
  /** "No atiende con horario fijo" (mig 157): silencia el pedido de horario al cargar pedidos. */
  sin_horario_fijo: boolean;
  rubro: string;
  notas: string;
  limiteCredito: number;
  diasCredito: number;
  descuentoPorcentaje: number;
  /**
   * FC = se le factura (emisión externa), ZZ = sin factura, VB = cliente de consumo
   * interno (empresa propia): único que puede recibir vales blancos. Default de pedidos.
   * Sólo un admin puede poner o sacar 'VB' (trigger clientes_vb_solo_admin).
   */
  tipoFacturaDefault: TipoComprobanteVenta;
  /** Descuentos por categoría (override del general). Porcentaje entero. */
  descuentosPorCategoria: Array<{ categoria: string; porcentaje: number }>;
  preventista_ids: string[];
  /**
   * "Solo administradores" (mig 214). Excluyente con `preventista_ids`: si esta
   * en true el cliente no lleva asignaciones, y la base las borra igual al
   * marcarlo. Solo admin lo edita.
   */
  reservado_admin: boolean;
  /**
   * #1656 (decisión del dueño D4a): sus pedidos no tienen compra mínima / no pagan cargo de
   * envío. Dos marcas por separado; sólo las cambia el admin (`trg_clientes_excepciones_solo_admin`).
   */
  sinCompraMinima: boolean;
  sinCargoEnvio: boolean;
}

/** Datos para guardar cliente */
export interface ClienteSaveData extends ClienteFormData {
  id?: string;
  cuit: string;
  /**
   * El usuario vio el aviso de duplicado y confirmó que es otro comercio
   * (mig 250). Sólo levanta los AVISOS; un bloqueo duro no se confirma.
   */
  duplicadoConfirmado?: boolean;
}

/** Resultado de selección de dirección */
export interface AddressSelectResult {
  direccion: string;
  latitud: number;
  longitud: number;
  placeId?: string | null;
  /** Google ubico la calle pero no la altura: la coordenada es aproximada. */
  sinAltura?: boolean;
}

/** Props del componente ModalCliente */
export interface ModalClienteProps {
  /** Cliente a editar (null para nuevo) */
  cliente: (ClienteDB & { tipo_documento?: TipoDocumento }) | null;
  /** Callback al guardar */
  onSave: (data: ClienteSaveData) => void | Promise<void>;
  /**
   * Guard de duplicados (mig 250). Se llama antes de `onSave`: si bloquea, el
   * modal muestra el motivo y no guarda; si avisa, pide confirmación explícita
   * acá adentro y recién entonces guarda con `duplicadoConfirmado`.
   *
   * Es opcional para no romper a los callers que todavía no lo pasan, pero el
   * alta real siempre lo trae: `createCliente` vuelve a llamar al guard como
   * última línea de defensa, así que sin esto un aviso frena el alta con un
   * mensaje en vez de una pregunta.
   */
  onVerificarDuplicado?: (data: ClienteSaveData) => Promise<VeredictoDuplicadoRPC>;
  /** Callback al cerrar */
  onClose: () => void;
  /** Indica si está guardando */
  guardando: boolean;
  /** Si el usuario es admin (puede editar crédito) */
  isAdmin?: boolean;
  /**
   * Edición restringida (preventista editando un cliente existente): solo
   * permite tocar razón social, dirección, teléfono, contacto, rubro,
   * horarios de atención y notas. El resto se muestra deshabilitado.
   * El container debe enviar únicamente esos campos en el patch.
   */
  edicionRestringida?: boolean;
}

// Las zonas ahora vienen de la tabla `zonas` via useZonasEstandarizadasQuery

// Opciones predefinidas de rubros
const RUBROS_OPCIONES = [
  'Gimnasio',
  'Bar',
  'Kiosco',
  'Restaurante',
  'Supermercado',
  'Almacén',
  'Hotel',
  'Club',
  'Panadería',
  'Cafetería',
  'Otro'
];

const ModalCliente = memo(function ModalCliente({ cliente, onSave, onVerificarDuplicado, onClose, guardando, isAdmin = false, edicionRestringida = false }: ModalClienteProps) {
  // B20: los campos de número en rojo frenan el guardado.
  const ilegibles = useRegistroIlegibles();
  // Ref para scroll a errores
  const formRef = useRef<HTMLDivElement>(null);
  // Guard de duplicados (mig 250): `bloqueo` es el motivo que impide guardar,
  // `confirmacion` es el aviso que el usuario puede levantar.
  const [verificandoDuplicado, setVerificandoDuplicado] = useState(false);
  const [bloqueoDuplicado, setBloqueoDuplicado] = useState<MensajeDuplicado | null>(null);
  // Error del documento que el schema no ve (dígito verificador del CUIT, largo del DNI).
  const [errorDocumento, setErrorDocumento] = useState<string | null>(null);
  const [confirmacionDuplicado, setConfirmacionDuplicado] = useState<
    { texto: MensajeDuplicado; datos: ClienteSaveData } | null
  >(null);
  // Aviso de #1385: la ficha deja al cliente con otro que el dueño de la zona.
  const [avisoZona, setAvisoZona] = useState<
    { fuera: AsignacionFueraDeZona; datos: ClienteSaveData } | null
  >(null);
  const { data: preventistas = [] } = usePreventistasQuery();
  const { data: zonas = [] } = useZonasEstandarizadasQuery({ includeInactive: true });
  // Zona ↔ preventista (mig 359): el dueño de cada zona, y las zonas del
  // preventista que da de alta (la base le rechaza el alta fuera de ellas).
  const { perfil, user } = useAuthData();
  const esAltaDePreventista = !cliente && perfil?.rol === 'preventista';
  const { data: zonasPropiasTodas = [] } = usePreventistaZonasQuery(esAltaDePreventista ? user?.id : undefined);
  const { data: dueniosZonas } = useDueniosZonasQuery();
  const { data: categoriasTabla = [] } = useCategoriasQuery();
  const { data: productosParaCategorias = [] } = useProductosQuery();
  // Para el control de cordura de la dirección contra la zona. Ya está en cache
  // (la lista de clientes se carga en todas las pantallas que abren este modal).
  const { data: clientesDeLaSucursal = [] } = useClientesQuery();
  // Opciones de categoría = unión de la tabla `categorias` (gestionada) y las
  // categorías reales usadas por productos. Así el valor elegido siempre matchea
  // algún producto al calcular el descuento (productos.categoria es texto libre).
  // Un rubro desactivado no se ofrece para descuentos nuevos, pero el que el cliente ya
  // tiene se sigue viendo (CAT-11, #1596).
  const categoriasDisponibles = useMemo(
    () => rubrosParaDescuento(
      categoriasTabla,
      productosParaCategorias.map(p => p.categoria),
      (cliente?.descuentos_categoria || []).map(d => d.categoria),
    ),
    [categoriasTabla, productosParaCategorias, cliente?.descuentos_categoria],
  );

  // Zod validation hook with accessibility helpers
  const { errors: errores, validate, clearFieldError, hasAttemptedSubmit: intentoGuardar, getAriaProps, getErrorMessageProps } = useZodValidation(modalClienteSchema);

  // Detectar tipo de documento y extraer numero si es edicion
  const tipoDocInicial = cliente ? (cliente.tipo_documento || detectDocumentType(cliente.cuit)) : 'CUIT';
  const numeroDocInicial = cliente ? (tipoDocInicial === 'DNI' ? extractDniFromStorage(cliente.cuit) : cliente.cuit) : '';

  // Conversión inicial de los horarios guardados (string) a franjas para el
  // editor. Auto-convierte las etiquetas viejas a rangos (decisión del usuario).
  // Se computa una vez (el modal se remonta en cada apertura).
  const convAtencionInicial = convertirHorarioInicial(cliente?.horarios_atencion);

  const [form, setForm] = useState<ClienteFormData>(cliente ? {
    tipo_documento: tipoDocInicial,
    numero_documento: numeroDocInicial || '',
    razonSocial: cliente.razon_social || '',
    nombreFantasia: cliente.nombre_fantasia || '',
    direccion: cliente.direccion || '',
    aclaracionDireccion: cliente.aclaracion_direccion || '',
    latitud: cliente.latitud || null,
    longitud: cliente.longitud || null,
    place_id: cliente.place_id ?? null,
    telefono: cliente.telefono || '',
    contacto: cliente.contacto || '',
    zona_id: cliente.zona_id ? String(cliente.zona_id) : '',
    // Si reconocimos franjas (formato nuevo o etiquetas viejas) guardamos el
    // string ya convertido, para que "Guardar" persista los rangos. Si no
    // reconocimos nada, preservamos el valor original para no perderlo.
    horarios_atencion: convAtencionInicial.franjas.length > 0
      ? serializarFranjas(convAtencionInicial.franjas)
      : (cliente.horarios_atencion || ''),
    dias_atencion: cliente.dias_atencion ?? null,
    horario_entrega: cliente.horario_entrega || '',
    sin_horario_fijo: cliente.sin_horario_fijo ?? false,
    rubro: cliente.rubro || '',
    notas: cliente.notas || '',
    limiteCredito: cliente.limite_credito ?? 0,
    diasCredito: cliente.dias_credito ?? 30,
    descuentoPorcentaje: cliente.descuento_porcentaje || 0,
    tipoFacturaDefault: cliente.tipo_factura_default ?? 'ZZ',
    descuentosPorCategoria: (cliente.descuentos_categoria || []).map(d => ({
      categoria: d.categoria,
      porcentaje: Number(d.descuento_porcentaje) || 0,
    })),
    preventista_ids: cliente.preventista_ids || [],
    reservado_admin: cliente.reservado_admin ?? false,
    sinCompraMinima: cliente.sin_compra_minima ?? false,
    sinCargoEnvio: cliente.sin_cargo_envio ?? false
  } : {
    tipo_documento: 'CUIT',
    numero_documento: '',
    razonSocial: '',
    nombreFantasia: '',
    direccion: '',
    aclaracionDireccion: '',
    latitud: null,
    longitud: null,
    place_id: null,
    telefono: '',
    contacto: '',
    zona_id: '',
    horarios_atencion: '',
    dias_atencion: null,
    horario_entrega: '',
    sin_horario_fijo: false,
    rubro: '',
    notas: '',
    limiteCredito: 0,
    diasCredito: 30,
    descuentoPorcentaje: 0,
    tipoFacturaDefault: 'ZZ',
    descuentosPorCategoria: [],
    preventista_ids: [],
    reservado_admin: false,
    sinCompraMinima: false,
    sinCargoEnvio: false
  });

  // State para captura de GPS del navegador (botón "Usar mi ubicación actual").
  // gpsAccuracy se mantiene solo en memoria para mostrar precisión en la UI;
  // no se persiste en la tabla `clientes`.
  const [gpsCapturando, setGpsCapturando] = useState<boolean>(false);
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [gpsAccuracy, setGpsAccuracy] = useState<number | null>(null);
  // Marca cuando la direccion fue autocompletada por reverse geocoding tras
  // un GPS. Permite mostrar un texto auxiliar invitando al usuario a corregir
  // si la sugerencia no es exacta. Se borra al editar manualmente o usar el
  // autocompletado de Google Places.
  const [direccionDesdeGps, setDireccionDesdeGps] = useState<boolean>(false);
  const capturarGps = useGeolocationCapture();
  const { reverseGeocode } = useReverseGeocoding();

  const handleCapturarGps = async (): Promise<void> => {
    if (gpsCapturando) return;
    setGpsError(null);
    setGpsCapturando(true);
    try {
      const result = await capturarGps();
      if (result.status === 'ok') {
        setForm(prev => ({ ...prev, latitud: result.lat, longitud: result.lng }));
        setGpsAccuracy(result.accuracy);
        if (errores.direccion) clearFieldError('direccion');
        // Reverse geocoding: traducir coords a direccion legible. No bloquea
        // el flujo si falla; el GPS ya capturo coords utiles. Sobreescribe
        // la direccion actual con la sugerencia para que el usuario solo
        // necesite revisar/editar.
        try {
          const rev = await reverseGeocode(result.lat, result.lng);
          if (rev?.direccion) {
            setForm(prev => ({ ...prev, direccion: rev.direccion }));
            setDireccionDesdeGps(true);
          }
        } catch {
          // Silencioso: la captura de coords ya fue exitosa.
        }
      } else {
        const mensajes: Record<typeof result.status, string> = {
          denied: 'Permiso de ubicación denegado. Aceptá el permiso en la configuración del navegador y volvé a intentar.',
          timeout: 'No respondió el GPS en 10 s. Asegurate de estar al aire libre y reintentá.',
          unavailable: 'GPS no disponible en este dispositivo.',
          error: 'Error capturando ubicación. Intentá de nuevo.',
        };
        setGpsError(mensajes[result.status]);
      }
    } finally {
      setGpsCapturando(false);
    }
  };

  const [preventistasFiltro, setPreventistasFiltro] = useState('');
  const togglePreventista = (id: string): void => {
    setForm(prev => {
      const exists = prev.preventista_ids.includes(id);
      return {
        ...prev,
        preventista_ids: exists
          ? prev.preventista_ids.filter(x => x !== id)
          : [...prev.preventista_ids, id]
      };
    });
  };
  /**
   * Los tres estados son excluyentes: al reservar el cliente a administracion
   * se vacian las asignaciones. Si no, el form manda las dos cosas y el trigger
   * de la base rechaza el INSERT en cliente_preventistas.
   */
  const toggleReservadoAdmin = (): void => {
    setForm(prev => prev.reservado_admin
      ? { ...prev, reservado_admin: false }
      : { ...prev, reservado_admin: true, preventista_ids: [] });
  };
  const preventistasVisibles = preventistas.filter(p =>
    (p.nombre || '').toLowerCase().includes(preventistasFiltro.trim().toLowerCase())
  );

  // --- Descuentos por categoría (filas dinámicas) ---
  // T6 de la tercera pasada: claves estables por renglón (con el índice, quitar uno le pasaba el
  // borrador en rojo al de abajo).
  const clavesDescuentos = useClavesDeRenglones(form.descuentosPorCategoria.length);
  const agregarDescuentoCategoria = (): void => {
    clavesDescuentos.agregar();
    setForm(prev => ({
      ...prev,
      descuentosPorCategoria: [...prev.descuentosPorCategoria, { categoria: '', porcentaje: 0 }],
    }));
  };
  const actualizarDescuentoCategoria = (index: number, field: 'categoria' | 'porcentaje', value: string): void => {
    setForm(prev => ({
      ...prev,
      descuentosPorCategoria: prev.descuentosPorCategoria.map((row, i) => {
        if (i !== index) return row;
        if (field === 'porcentaje') {
          // Llega como String(n) de un NumberInput entero que ya pone el 0–100 en rojo (B23): acá no
          // se recorta nada.
          const num = value === '' ? 0 : Number(value) || 0;
          return { ...row, porcentaje: num };
        }
        return { ...row, categoria: value };
      }),
    }));
  };
  const eliminarDescuentoCategoria = (index: number): void => {
    clavesDescuentos.quitar(index);
    setForm(prev => ({
      ...prev,
      descuentosPorCategoria: prev.descuentosPorCategoria.filter((_, i) => i !== index),
    }));
  };

  // --- Horarios de atención y entrega (filas con rangos HH:MM) ---
  // `franjasAtencion` es la fuente de verdad del editor; se inicializa de la
  // conversión calculada arriba y se espeja al string del form al editar.
  // Por defecto el editor arranca con una fila vacía lista para cargar.
  const [franjasAtencion, setFranjasAtencion] = useState<FranjaHoraria[]>(
    convAtencionInicial.franjas.length > 0 ? convAtencionInicial.franjas : [{ apertura: '', cierre: '' }],
  );
  // Días en que abre (bitmask L→D). El ruteo lo usa para no mandar al chofer a
  // un local que ese día está cerrado.
  const [diasAtencion, setDiasAtencion] = useState<string | null>(
    cliente?.dias_atencion ?? null,
  );
  const validacionAtencion = useMemo(() => validarFranjas(franjasAtencion), [franjasAtencion]);

  // Valor original (texto libre legacy) que no se pudo convertir a franjas: si el
  // usuario no carga franjas estructuradas se conserva tal cual para no perder el
  // dato (quedan ~54 clientes con horarios ambiguos sin convertir, mig 141).
  const horarioOriginalAtencion = convAtencionInicial.franjas.length === 0
    ? (cliente?.horarios_atencion ?? '')
    : '';
  // El editor de franjas (FranjasHorariasEditor) emite el array completo; acá se
  // serializa al string del form y se preserva el texto libre legacy si no hay franjas.
  const sincronizarAtencion = (filas: FranjaHoraria[]): void => {
    setFranjasAtencion(filas);
    setForm(prev => ({ ...prev, horarios_atencion: serializarFranjas(filas) || horarioOriginalAtencion }));
  };

  const sincronizarDias = (valor: string | null): void => {
    setDiasAtencion(valor);
    setForm(prev => ({ ...prev, dias_atencion: valor }));
  };

  /**
   * Control de cordura: qué tan lejos cae la coordenada elegida del centroide
   * de los clientes de su misma zona. No bloquea nada —una zona puede tener
   * clientes dispersos—, pero es lo único que puede atrapar el caso Chacabuco:
   * la calle homónima de otra localidad geocodifica perfecto y a 11 km.
   */
  const chequeoZona = useMemo(
    () => chequearCoordenadaEnZona(
      { latitud: form.latitud, longitud: form.longitud },
      clientesDeLaSucursal as Parameters<typeof chequearCoordenadaEnZona>[1],
      form.zona_id,
      cliente?.id,
    ),
    [form.latitud, form.longitud, form.zona_id, clientesDeLaSucursal, cliente?.id],
  );

  // Alta de un preventista con zonas: sólo elige entre las suyas (activas), y
  // se le propone una —la única, o la más cercana a la coordenada— hasta que
  // elija a mano. Sin zonas, el selector es el de siempre.
  const zonasPropias = useMemo(
    () => zonasPropiasTodas.filter(id => zonas.some(z => String(z.id) === id && z.activo !== false)),
    [zonasPropiasTodas, zonas],
  );
  const restringirZonas = esAltaDePreventista && zonasPropias.length > 0;
  // El preventista sin zonas tampoco da de alta en la zona de otro (#1316: la
  // base lo rechaza), así que no se le ofrecen las que tienen dueño.
  const zonasOpciones = restringirZonas
    ? zonas.filter(z => zonasPropias.includes(String(z.id)))
    : esAltaDePreventista
      ? zonas.filter(z => {
          const duenio = dueniosZonas?.get(String(z.id));
          return !duenio || duenio === user?.id;
        })
      : zonas;
  const [zonaElegidaAMano, setZonaElegidaAMano] = useState(false);
  const zonaSugerida = useMemo(() => {
    if (!restringirZonas) return null;
    const lat = Number(form.latitud);
    const lng = Number(form.longitud);
    const coord = form.latitud != null && form.longitud != null && Number.isFinite(lat) && Number.isFinite(lng)
      ? { lat, lng }
      : null;
    return zonaSugeridaParaAlta(
      zonasPropias,
      coord,
      clientesDeLaSucursal as Parameters<typeof zonaSugeridaParaAlta>[2],
    );
  }, [restringirZonas, zonasPropias, form.latitud, form.longitud, clientesDeLaSucursal]);
  useEffect(() => {
    if (!restringirZonas || zonaElegidaAMano) return;
    const objetivo = zonaSugerida ?? (zonasPropias.includes(form.zona_id) ? form.zona_id : '');
    if (objetivo !== form.zona_id) setForm(prev => ({ ...prev, zona_id: objetivo }));
  }, [restringirZonas, zonaElegidaAMano, zonaSugerida, zonasPropias, form.zona_id]);
  // 11-6: la base no deja al preventista con zonas dar de alta sin una (mig 359).
  const faltaZona = restringirZonas && !form.zona_id;
  const errorZona = intentoGuardar && faltaZona;

  // 15-5: con algo cargado, la X, Escape y el «atrás» preguntan antes de cerrar. La zona que se le
  // pone sola al preventista no cuenta: llega con sus zonas, que pueden cargar después de la foto.
  const hayCambios = useCambiosDesdeApertura({
    form: esAltaDePreventista && !zonaElegidaAMano ? { ...form, zona_id: '' } : form,
    franjasAtencion,
    diasAtencion,
  });

  const duenioZonaElegida = form.zona_id ? dueniosZonas?.get(String(form.zona_id)) : undefined;
  const nombreDuenioZona = duenioZonaElegida
    ? preventistas.find(p => p.id === duenioZonaElegida)?.nombre
    : undefined;

  const handleZonaChange = (zonaId: string): void => {
    setZonaElegidaAMano(true);
    if (!isAdmin) {
      handleFieldChange('zona_id', zonaId);
      return;
    }
    // Admin: la zona trae a su preventista, igual que hace la base al guardar.
    // Queda tildado en el selector de abajo y se puede cambiar antes de guardar.
    setForm(prev => ({
      ...prev,
      zona_id: zonaId,
      preventista_ids: preventistasAlCambiarZona(
        zonaId,
        dueniosZonas ?? new Map(),
        prev.preventista_ids,
        prev.reservado_admin,
      ),
    }));
  };

  const handleAddressSelect = (result: AddressSelectResult): void => {
    setForm(prev => ({
      ...prev,
      direccion: result.direccion,
      latitud: result.latitud,
      longitud: result.longitud,
      // Se guarda para poder auditar después qué lugar exacto se eligió cuando
      // una dirección resulte estar equivocada (mig 151).
      place_id: result.placeId ?? null
    }));
    // Las coords vienen del autocomplete ahora — descartamos la accuracy GPS
    // previa para no mostrar un dato engañoso en el bloque "Coordenadas".
    setGpsAccuracy(null);
    setGpsError(null);
    setDireccionDesdeGps(false);
    if (errores.direccion) clearFieldError('direccion');
  };

  /** El aviso de duplicado se pinta arriba de todo: hay que subir a verlo. */
  const scrollAlTopeDelFormulario = (): void => {
    // `scrollTo` no existe en jsdom; en el navegador siempre está.
    formRef.current?.scrollTo?.({ top: 0, behavior: 'smooth' });
  };

  /** El nombre que se muestra en el aviso; el dueño puede no estar en la lista. */
  const nombrePreventista = (id: string): string =>
    preventistas.find(p => p.id === id)?.nombre ?? 'otro preventista';

  const handleSubmit = async (): Promise<void> => {
    if (ilegibles.hay) return;
    setErrorDocumento(null);
    // Un intento nuevo empieza sin el bloqueo del anterior: el usuario acaba de
    // cambiar la dirección o el nombre justamente para destrabarlo.
    setBloqueoDuplicado(null);
    // Validar con Zod
    const result = validate(form);

    // Validación adicional específica de documento según tipo: el schema no
    // conoce el tipo. CUIT con dígito verificador (D37, #1561). Vacío se permite.
    if (result.success) {
      const msjDocumento = errorDeDocumento(
        form.tipo_documento,
        form.numero_documento,
        form.tipo_documento === tipoDocInicial ? numeroDocInicial : null
      );
      if (msjDocumento) {
        setErrorDocumento(msjDocumento);
        setTimeout(() => {
          const primerError = formRef.current?.querySelector('.border-red-500');
          if (primerError) primerError.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, 100);
        return;
      }
    }

    if (!result.success || faltaZona) {
      // Scroll al primer error
      setTimeout(() => {
        const primerError = formRef.current?.querySelector('.border-red-500');
        if (primerError) {
          primerError.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }, 100);
      return;
    }

    // Las franjas de atención no pueden solaparse ni tener apertura >= cierre.
    // Es validación cross-field (no la cubre Zod): bloquea el guardado y hace
    // scroll al primer select marcado en rojo.
    if (!validacionAtencion.valido) {
      setTimeout(() => {
        const primerError = formRef.current?.querySelector('.border-red-500');
        if (primerError) primerError.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 100);
      return;
    }

    // Convertir documento al formato de almacenamiento
    let cuitFinal;
    if (form.tipo_documento === 'DNI') {
      cuitFinal = dniToStorageFormat(form.numero_documento);
    } else {
      cuitFinal = form.numero_documento;
    }

    const datos: ClienteSaveData = {
      ...form,
      cuit: cuitFinal,
      tipo_documento: form.tipo_documento,
      id: cliente?.id
    };

    const fuera = asignacionFueraDeZona(form, dueniosZonas ?? new Map(), {
      esAdmin: isAdmin,
      reservadoCargado: cliente?.reservado_admin,
    });
    if (fuera) {
      // La confirmación se renderiza adentro de este modal, al final del JSX.
      setAvisoZona({ fuera, datos });
      return;
    }

    await verificarDuplicadoYGuardar(datos);
  };

  const verificarDuplicadoYGuardar = async (datos: ClienteSaveData): Promise<void> => {
    // Guard de duplicados (mig 250). Fail-closed: si la RPC tira, no se guarda
    // y el motivo queda arriba del formulario. `createCliente` lo vuelve a
    // preguntar del otro lado, así que saltearlo acá no crearía nada igual.
    if (onVerificarDuplicado) {
      setVerificandoDuplicado(true);
      let veredicto: VeredictoDuplicadoRPC;
      try {
        veredicto = await onVerificarDuplicado(datos);
      } catch (err) {
        setBloqueoDuplicado({
          titulo: 'No se pudo verificar',
          mensaje: (err as Error).message ||
            'No se pudo verificar si ya existe un cliente igual. No se guardó nada; probá de nuevo.'
        });
        setVerificandoDuplicado(false);
        scrollAlTopeDelFormulario();
        return;
      }
      setVerificandoDuplicado(false);

      if (veredicto.bloquea) {
        setBloqueoDuplicado(mensajeDuplicado(veredicto));
        scrollAlTopeDelFormulario();
        return;
      }
      if (veredicto.avisa) {
        // La confirmación se renderiza adentro de este modal, al final del JSX.
        setConfirmacionDuplicado({ texto: mensajeDuplicado(veredicto), datos });
        return;
      }
    }

    await entregar(datos);
  };

  /**
   * `onSave` se espera: si la base rechaza, quien guarda ya avisó el motivo y relanza para que el
   * formulario no se cierre. Acá se atrapa para que no quede como un error suelto.
   */
  const entregar = async (datos: ClienteSaveData): Promise<void> => {
    try {
      await onSave(datos);
    } catch {
      // El motivo ya se mostró (ClientesContainer); queda todo cargado para corregir.
    }
  };

  /** El usuario confirmó el aviso: se guarda con la marca puesta. */
  const handleConfirmarDuplicado = (): void => {
    if (!confirmacionDuplicado) return;
    const { datos } = confirmacionDuplicado;
    setConfirmacionDuplicado(null);
    void entregar({ ...datos, duplicadoConfirmado: true });
  };

  /** El admin dejó la asignación como estaba, a sabiendas. */
  const handleGuardarFueraDeZona = (): void => {
    if (!avisoZona) return;
    const { datos } = avisoZona;
    setAvisoZona(null);
    void verificarDuplicadoYGuardar(datos);
  };

  /** Pasa a una zona del preventista elegido y vuelve a la ficha, sin guardar. */
  const handlePasarAZona = (zonaId: string): void => {
    setAvisoZona(null);
    handleZonaChange(zonaId);
  };

  const handleTipoDocumentoChange = (nuevoTipo: string): void => {
    // Limpiar el numero al cambiar de tipo
    setForm({ ...form, tipo_documento: nuevoTipo as TipoDocumento, numero_documento: '' });
    setErrorDocumento(null);
    if (intentoGuardar && errores.numero_documento) {
      clearFieldError('numero_documento');
    }
  };

  const handleFieldChange = (field: keyof ClienteFormData, value: string | number): void => {
    // Formatear documento segun tipo
    let processedValue = value;
    if (field === 'numero_documento') {
      if (form.tipo_documento === 'CUIT') {
        processedValue = formatCuitInput(String(value));
      } else {
        processedValue = formatDniInput(String(value));
      }
    }
    setForm({ ...form, [field]: processedValue });
    if (field === 'numero_documento') setErrorDocumento(null);
    if (intentoGuardar && errores[field]) {
      clearFieldError(field);
    }
    // Si el user edito manualmente la direccion, la "sugerencia GPS" deja
    // de aplicar (ya tomo control).
    if (field === 'direccion' && direccionDesdeGps) {
      setDireccionDesdeGps(false);
    }
  };

  const inputClass = (field: keyof ClienteFormData): string => `w-full px-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white ${errores[field] ? 'border-red-500 bg-red-50 dark:bg-red-900/20' : ''}`;

  return (
<RegistroIlegiblesContext.Provider value={ilegibles.registro}>
    <ModalBase
      title={cliente ? 'Editar Cliente' : 'Nuevo Cliente'}
      onClose={onClose}
      hayCambios={hayCambios}
      guardando={guardando || verificandoDuplicado}
    >
      <div ref={formRef} className="p-4 space-y-4 max-h-[70vh] overflow-y-auto">
        {bloqueoDuplicado && (
          <div
            role="alert"
            className="flex items-start gap-2 px-3 py-2 rounded-lg bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-300 text-sm"
          >
            <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
            <span>
              <strong className="block">{bloqueoDuplicado.titulo}</strong>
              {bloqueoDuplicado.mensaje}
            </span>
          </div>
        )}
        {edicionRestringida && (
          <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-300 text-xs">
            <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
            <span>
              Podés editar razón social, dirección, teléfono, contacto, rubro, horarios y notas.
              El resto de los datos los gestiona un administrador.
            </span>
          </div>
        )}
        {/* Tipo Documento, Numero y Razón Social */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label className="block text-sm font-medium mb-1 dark:text-gray-200">Tipo Doc. *</label>
            <select
              value={form.tipo_documento}
              onChange={e => handleTipoDocumentoChange(e.target.value)}
              disabled={edicionRestringida}
              className="w-full px-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white disabled:opacity-60 disabled:cursor-not-allowed"
            >
              <option value="CUIT">CUIT</option>
              <option value="DNI">DNI</option>
            </select>
          </div>
          <div>
            <label htmlFor="numero_documento" className="block text-sm font-medium mb-1 dark:text-gray-200">
              {form.tipo_documento === 'CUIT' ? 'CUIT' : 'DNI'}
            </label>
            <input
              id="numero_documento"
              type="text"
              value={form.numero_documento}
              onChange={e => handleFieldChange('numero_documento', e.target.value)}
              disabled={edicionRestringida}
              className={`${inputClass('numero_documento')} ${errorDocumento ? 'border-red-500 bg-red-50 dark:bg-red-900/20' : ''} disabled:opacity-60 disabled:cursor-not-allowed`}
              placeholder={form.tipo_documento === 'CUIT' ? 'XX-XXXXXXXX-X' : '12345678'}
              maxLength={form.tipo_documento === 'CUIT' ? 13 : 8}
              /* El documento no es obligatorio (B17, #1561): cuando lo era, se inventaba
                 un número para poder dar de alta al cliente. */
              {...getAriaProps('numero_documento', false)}
            />
            {errores.numero_documento && <p {...getErrorMessageProps('numero_documento')} className="text-red-500 text-xs mt-1">{errores.numero_documento}</p>}
            {!errores.numero_documento && errorDocumento && <p role="alert" className="text-red-500 text-xs mt-1">{errorDocumento}</p>}
          </div>
          <div>
            <label htmlFor="razonSocial" className="block text-sm font-medium mb-1 dark:text-gray-200">Razón social/Nombre Cliente *</label>
            <input
              id="razonSocial"
              type="text"
              value={form.razonSocial}
              onChange={e => handleFieldChange('razonSocial', e.target.value)}
              className={inputClass('razonSocial')}
              placeholder="Nombre legal"
              {...getAriaProps('razonSocial', true)}
            />
            {errores.razonSocial && <p {...getErrorMessageProps('razonSocial')} className="text-red-500 text-xs mt-1">{errores.razonSocial}</p>}
          </div>
        </div>

        {/* Nombre Fantasía */}
        <div>
          <label htmlFor="nombreFantasia" className="block text-sm font-medium mb-1 dark:text-gray-200">Nombre Fantasía *</label>
          <input
            id="nombreFantasia"
            type="text"
            value={form.nombreFantasia}
            onChange={e => handleFieldChange('nombreFantasia', e.target.value)}
            disabled={edicionRestringida}
            className={`${inputClass('nombreFantasia')} disabled:opacity-60 disabled:cursor-not-allowed`}
            placeholder="Nombre comercial"
            {...getAriaProps('nombreFantasia', true)}
          />
          {errores.nombreFantasia && <p {...getErrorMessageProps('nombreFantasia')} className="text-red-500 text-xs mt-1">{errores.nombreFantasia}</p>}
        </div>

        {/* Dirección */}
        <div>
          <label htmlFor="direccion" className="block text-sm font-medium mb-1 dark:text-gray-200">Dirección *</label>
          <AddressAutocomplete
            value={form.direccion}
            onChange={(val: string) => handleFieldChange('direccion', val)}
            onSelect={handleAddressSelect as any}
            placeholder="Buscar dirección..."
            className={errores.direccion ? 'border-red-500' : ''}
          />
          {errores.direccion && <p {...getErrorMessageProps('direccion')} className="text-red-500 text-xs mt-1">{errores.direccion}</p>}
          {direccionDesdeGps && !errores.direccion && (
            <p className="text-xs text-blue-600 dark:text-blue-400 mt-1 italic">
              Dirección sugerida por GPS — corregila si no coincide.
            </p>
          )}

          {/* Botón "Usar mi ubicación actual": complementa al autocomplete cuando
              la dirección no se encuentra o devuelve coords de otra localidad.
              Útil si el preventista/admin está parado en el local del cliente. */}
          <div className="mt-2">
            <button
              type="button"
              onClick={handleCapturarGps}
              disabled={gpsCapturando}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-3 py-2 text-sm font-medium rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/40 disabled:opacity-60 disabled:cursor-not-allowed transition-colors"
              aria-label="Usar mi ubicación actual para fijar las coordenadas del cliente"
            >
              {gpsCapturando ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Obteniendo ubicación…
                </>
              ) : (
                <>
                  <LocateFixed className="w-4 h-4" />
                  Usar mi ubicación actual
                </>
              )}
            </button>
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
              Útil si estás parado en el local del cliente.
            </p>
          </div>

          {gpsError && (
            <div className="mt-2 flex items-start gap-2 text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-900/20 px-3 py-2 rounded-lg">
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{gpsError}</span>
            </div>
          )}

          {/* La coordenada cae lejos del resto de su zona. Advertencia, no
              bloqueo: el chofer prefiere enterarse acá y no en la calle. */}
          {chequeoZona.lejos && (
            <div className="mt-2 flex items-start gap-2 text-xs px-3 py-2 rounded-lg bg-amber-50 dark:bg-amber-900/20 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-700/60">
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>
                Esta dirección queda a <strong>{formatDistancia(chequeoZona.distanciaMetros)}</strong>{' '}
                del resto de los clientes de su zona ({chequeoZona.muestra} ubicados). Revisá que sea
                la calle correcta: puede haber una con el mismo nombre en otra localidad.
              </span>
            </div>
          )}

          {form.latitud != null && form.longitud != null && (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs px-3 py-2 rounded-lg bg-green-50 dark:bg-green-900/20 text-green-700 dark:text-green-300">
              <MapPin className="w-4 h-4" />
              <span className="tabular-nums">
                {form.latitud.toFixed(6)}, {form.longitud.toFixed(6)}
              </span>
              {gpsAccuracy != null && (
                <>
                  <span
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-blue-100 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300 text-[10px] font-semibold "
                    title="Coordenadas capturadas con GPS del dispositivo"
                  >
                    GPS
                  </span>
                  <span
                    className={`inline-flex items-center px-1.5 py-0.5 rounded-full text-[11px] font-medium ${
                      gpsAccuracy > 50
                        ? 'bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300'
                        : 'bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-300'
                    }`}
                  >
                    ±{Math.round(gpsAccuracy)} m
                  </span>
                  {gpsAccuracy > 50 && (
                    <span className="text-amber-700 dark:text-amber-400 text-[11px]">
                      Precisión baja — afiná posición si podés.
                    </span>
                  )}
                </>
              )}
            </div>
          )}
        </div>

        {/* Aclaración de dirección (para repartidores) */}
        <div>
          <label htmlFor="aclaracionDireccion" className="block text-sm font-medium mb-1 dark:text-gray-200">
            Aclaración de dirección (para repartidores)
          </label>
          <textarea
            id="aclaracionDireccion"
            value={form.aclaracionDireccion}
            onChange={e => handleFieldChange('aclaracionDireccion', e.target.value)}
            className="w-full px-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white resize-none"
            rows={2}
            placeholder="Ej: tocar timbre azul, fondo del pasillo"
          />
          <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
            Se imprime en la hoja de ruta y se ve en el celular del transportista.
          </p>
        </div>

        {/* Teléfono y Contacto */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label htmlFor="telefono" className="block text-sm font-medium mb-1 dark:text-gray-200">Teléfono</label>
            <input
              id="telefono"
              type="tel"
              inputMode="tel"
              value={form.telefono}
              onChange={e => handleFieldChange('telefono', e.target.value)}
              className={inputClass('telefono')}
              placeholder="Ej: +54 9 381 1234567"
              {...getAriaProps('telefono')}
            />
            {errores.telefono && <p {...getErrorMessageProps('telefono')} className="text-red-500 text-xs mt-1">{errores.telefono}</p>}
          </div>
          <div>
            <label className="block text-sm font-medium mb-1 dark:text-gray-200">Contacto (quien atiende)</label>
            <input
              type="text"
              value={form.contacto}
              onChange={e => handleFieldChange('contacto', e.target.value)}
              className="w-full px-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white"
              placeholder="Nombre de la persona"
            />
          </div>
        </div>

        {/* Rubro y Zona */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium mb-1 dark:text-gray-200 flex items-center gap-1">
              <Tag className="w-4 h-4" />
              Rubro / Clasificación
            </label>
            <select
              value={form.rubro}
              onChange={e => handleFieldChange('rubro', e.target.value)}
              className="w-full px-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white"
            >
              <option value="">Seleccionar rubro...</option>
              {RUBROS_OPCIONES.map(rubro => (
                <option key={rubro} value={rubro}>{rubro}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium mb-1 dark:text-gray-200 flex items-center gap-1">
              <MapPin className="w-4 h-4" />
              Zona
            </label>
            <select
              value={form.zona_id}
              onChange={e => handleZonaChange(e.target.value)}
              aria-label="Zona"
              aria-invalid={errorZona ? 'true' : undefined}
              aria-describedby={errorZona ? 'error-zona' : undefined}
              disabled={edicionRestringida}
              className={`w-full px-3 py-2 border rounded-lg dark:bg-gray-700 dark:text-white disabled:opacity-60 disabled:cursor-not-allowed ${errorZona ? 'border-red-500 dark:border-red-500 bg-red-50 dark:bg-red-900/20' : 'dark:border-gray-600'}`}
            >
              {!restringirZonas && <option value="">(Sin zona)</option>}
              {restringirZonas && !form.zona_id && <option value="">Elegí una de tus zonas…</option>}
              {zonasOpciones.map(z => (
                <option key={z.id} value={String(z.id)}>
                  {z.nombre}{z.activo === false ? ' (inactiva)' : ''}
                </option>
              ))}
            </select>
            {errorZona && (
              <p id="error-zona" role="alert" className="text-red-500 text-xs mt-1">
                Elegí una de tus zonas: el cliente nuevo tiene que quedar en una.
              </p>
            )}
            {isAdmin && nombreDuenioZona && !form.reservado_admin && (
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                Zona de {nombreDuenioZona}: el cliente queda asignado a {nombreDuenioZona}.
              </p>
            )}
            {restringirZonas && (
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                {zonasPropias.length === 1 ? 'Tu zona.' : 'Sólo tus zonas. Se propone la más cercana a la dirección.'}
              </p>
            )}
          </div>
        </div>

        {/* Solo administradores (mig 214). Tercer estado, excluyente con la
            asignacion N-a-N: por eso cuando esta tildado el selector de
            preventistas de abajo no se muestra. */}
        {isAdmin && (
          <div>
            <label className="flex items-start gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={form.reservado_admin}
                onChange={toggleReservadoAdmin}
                className="rounded mt-1"
              />
              <span>
                <span className="flex items-center gap-1 text-sm font-medium dark:text-gray-200">
                  <Lock className="w-4 h-4" />
                  Solo administradores
                </span>
                <span className="block text-xs text-gray-500 dark:text-gray-400">
                  Ningún preventista lo va a ver ni le va a poder cargar pedidos. Lo
                  siguen viendo administración, el encargado y el transportista que se
                  lo entrega. El preventista que ya le vendió sigue viendo sus pedidos
                  anteriores.
                </span>
              </span>
            </label>
          </div>
        )}

        {/* Preventistas asignados (N-a-N) */}
        {isAdmin && !form.reservado_admin && preventistas.length > 0 && (
          <div>
            <label className="block text-sm font-medium mb-1 dark:text-gray-200 flex items-center gap-1">
              <Users className="w-4 h-4" />
              Preventistas asignados
              {form.preventista_ids.length > 0 && (
                <span className="ml-auto text-xs text-gray-500 dark:text-gray-400">
                  {form.preventista_ids.length} seleccionado{form.preventista_ids.length === 1 ? '' : 's'}
                </span>
              )}
            </label>
            <p className="text-xs text-gray-500 dark:text-gray-400 mb-2">
              Si no seleccionás ninguno, todos los preventistas ven este cliente. Si seleccionás uno o más, solo ellos (y admin) lo verán.
            </p>
            <input
              type="text"
              value={preventistasFiltro}
              onChange={e => setPreventistasFiltro(e.target.value)}
              placeholder="Buscar preventista..."
              className="w-full px-3 py-2 mb-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white text-sm"
            />
            <div className="max-h-40 overflow-y-auto border rounded-lg dark:border-gray-600 divide-y dark:divide-gray-700">
              {preventistasVisibles.length === 0 ? (
                <div className="px-3 py-2 text-sm text-gray-500 dark:text-gray-400">
                  Sin resultados
                </div>
              ) : (
                preventistasVisibles.map(p => {
                  const checked = form.preventista_ids.includes(p.id);
                  return (
                    <label
                      key={p.id}
                      className="flex items-center gap-2 px-3 py-2 cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-700 dark:text-gray-200"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => togglePreventista(p.id)}
                        className="rounded"
                      />
                      <span className="text-sm">{p.nombre}</span>
                    </label>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* Horario de atención: franjas + días. Es lo que usa el ruteo para
            armar las barridas y para no visitar un local cerrado. */}
        <div className="space-y-3">
          <div>
            <FranjasHorariasEditor franjas={franjasAtencion} onChange={sincronizarAtencion} />
            {convAtencionInicial.huboLegacy && (
              <p className="text-xs text-amber-600 dark:text-amber-400 mt-2">
                Convertimos tus horarios anteriores a rangos. Revisá y guardá para confirmar.
              </p>
            )}
            {convAtencionInicial.sinReconocer.length > 0 && (
              <p className="text-xs text-amber-600 dark:text-amber-400 mt-2">
                El horario estaba escrito como «{convAtencionInicial.sinReconocer.join(' ')}» y no se
                pudo interpretar. Cargá las franjas para que el reparto lo tenga en cuenta.
              </p>
            )}
          </div>

          <DiasAtencionSelector valor={diasAtencion} onChange={sincronizarDias} />

          {/* Mig 157: distingue "todavía no lo cargamos" de "no tiene horario
              fijo". Con el flag puesto, el modal de pedido deja de pedirlo. */}
          <label className="flex items-start gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={form.sin_horario_fijo}
              onChange={e => setForm(prev => ({ ...prev, sin_horario_fijo: e.target.checked }))}
              className="mt-0.5 w-4 h-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
            />
            <span className="text-sm dark:text-gray-200">
              No atiende con horario fijo
              <span className="block text-xs text-gray-500 dark:text-gray-400">
                Deja de pedir el horario al cargar un pedido a este cliente.
              </span>
            </span>
          </label>

          <p className="text-xs text-gray-500 dark:text-gray-400">
            El reparto usa este horario: los locales que cierran al mediodía se visitan primero.
          </p>
        </div>

        {/* Notas */}
        <div>
          <label className="block text-sm font-medium mb-1 dark:text-gray-200 flex items-center gap-1">
            <FileText className="w-4 h-4" />
            Notas
          </label>
          <textarea
            value={form.notas}
            onChange={e => handleFieldChange('notas', e.target.value)}
            className="w-full px-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white resize-none"
            rows={3}
            placeholder="Información adicional del cliente..."
          />
        </div>

        {/* Campos de crédito y descuento - Solo admin puede editar */}
        {isAdmin ? (
          <div className="border-t pt-4 mt-4">
            <div className="flex items-center gap-2 mb-3">
              <CreditCard className="w-5 h-5 text-blue-600" />
              <span className="font-medium text-gray-700 dark:text-gray-200">Configuración de Crédito y Descuento</span>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium mb-1 dark:text-gray-200">Límite de Crédito ($)</label>
                <NumberInput
                  min={0}
                  emptyValue={0}
                  commitOnChange
                  value={Number(form.limiteCredito) || 0}
                  onChange={(n) => handleFieldChange('limiteCredito', n)}
                  className="w-full px-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white"
                  placeholder="0"
                />
                <p className="text-xs text-gray-500 mt-1">0 = sin límite</p>
              </div>
              <div>
                <label className="block text-sm font-medium mb-1 dark:text-gray-200">Días de Crédito</label>
                <NumberInput
                  aria-label="Días de crédito"
                  integer
                  min={0}
                  max={365}
                  motivoMax="El plazo es de hasta 365 días"
                  emptyValue={0}
                  commitOnChange
                  value={Number(form.diasCredito) || 0}
                  onChange={(n) => handleFieldChange('diasCredito', n)}
                  className="w-full px-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white"
                />
                <p className="text-xs text-gray-500 mt-1">Plazo de pago en días (0 = contado)</p>
              </div>
              <div>
                <label className="block text-sm font-medium mb-1 dark:text-gray-200">Descuento (%)</label>
                <NumberInput
                  aria-label="Descuento general (%)"
                  sinMiles
                  min={0}
                  max={100}
                  motivoMax="No puede pasar de 100 %"
                  emptyValue={0}
                  commitOnChange
                  value={Number(form.descuentoPorcentaje) || 0}
                  onChange={(n) => handleFieldChange('descuentoPorcentaje', n)}
                  className="w-full px-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white"
                  placeholder="0"
                />
                <p className="text-xs text-gray-500 mt-1">Se aplica al precio_unitario al armar pedidos</p>
              </div>
              <div>
                <label htmlFor="tipoFacturaDefault" className="block text-sm font-medium mb-1 dark:text-gray-200">Comprobante por defecto</label>
                <select
                  id="tipoFacturaDefault"
                  value={form.tipoFacturaDefault}
                  onChange={(e) => handleFieldChange('tipoFacturaDefault', e.target.value as TipoComprobanteVenta)}
                  className="w-full px-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white"
                >
                  <option value="ZZ">ZZ — Sin factura</option>
                  <option value="FC">FC — Con factura</option>
                  <option value="VB">VB — Consumo interno (vale blanco)</option>
                </select>
                <p className="text-xs text-gray-500 mt-1">Preselecciona el tipo al crear pedidos de este cliente</p>
                {form.tipoFacturaDefault === 'VB' && (
                  <p className="text-xs text-amber-700 dark:text-amber-400 mt-1" data-testid="aviso-cliente-vb">
                    Solo para empresas propias: sus pedidos salen como vale blanco, a costo, sin deuda,
                    sin comisión y fuera de las ventas. Se pueden hacer pedidos normales (ZZ/FC) eligiéndolos a mano.
                  </p>
                )}
              </div>
            </div>


            {/* #1656 (D4a): excepciones a la compra mínima y al envío. Dos marcas por separado;
                las cambia sólo el admin, y rigen el alta de sus pedidos. */}
            <div className="mt-4 space-y-2" data-testid="excepciones-cliente">
              <label className="flex items-start gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.sinCompraMinima}
                  onChange={(e) => setForm(prev => ({ ...prev, sinCompraMinima: e.target.checked }))}
                  className="rounded mt-1"
                />
                <span>
                  <span className="block text-sm font-medium dark:text-gray-200">Sin compra mínima</span>
                  <span className="block text-xs text-gray-500 dark:text-gray-400">
                    Sus pedidos no se rechazan por quedar bajo la compra mínima de la sucursal.
                  </span>
                </span>
              </label>
              <label className="flex items-start gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.sinCargoEnvio}
                  onChange={(e) => setForm(prev => ({ ...prev, sinCargoEnvio: e.target.checked }))}
                  className="rounded mt-1"
                />
                <span>
                  <span className="block text-sm font-medium dark:text-gray-200">Sin cargo de envío</span>
                  <span className="block text-xs text-gray-500 dark:text-gray-400">
                    Sus pedidos no pagan el cargo de envío. No cambia la compra mínima.
                  </span>
                </span>
              </label>
            </div>

            {/* Descuentos por categoría (prevalecen sobre el descuento general) */}
            <div className="mt-4 border-t border-dashed pt-3 dark:border-gray-700">
              <div className="flex items-center gap-2 mb-1">
                <Percent className="w-4 h-4 text-blue-600" />
                <span className="text-sm font-medium text-gray-700 dark:text-gray-200">Descuentos por categoría</span>
              </div>
              <p className="text-xs text-gray-500 mb-2">
                Para productos de la categoría elegida se aplica este % en lugar del descuento general.
              </p>

              <datalist id="cliente-categorias-disponibles">
                {categoriasDisponibles.map(c => <option key={c} value={c} />)}
              </datalist>

              {form.descuentosPorCategoria.length > 0 && (
                <div className="space-y-2 mb-2">
                  {form.descuentosPorCategoria.map((row, index) => (
                    <div key={clavesDescuentos.de(index)} className="flex items-center gap-2">
                      <input
                        type="text"
                        list="cliente-categorias-disponibles"
                        value={row.categoria}
                        onChange={e => actualizarDescuentoCategoria(index, 'categoria', e.target.value)}
                        placeholder="Buscar categoría..."
                        className="flex-1 px-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white text-sm"
                      />
                      <div className="relative w-24">
                        <NumberInput
                          aria-label="Descuento de la categoría (%)"
                          integer
                          min={0}
                          max={100}
                          motivoMax="No puede pasar de 100 %"
                          emptyValue={0}
                          commitOnChange
                          value={Number(row.porcentaje) || 0}
                          onChange={(n) => actualizarDescuentoCategoria(index, 'porcentaje', String(n))}
                          className="w-full px-3 py-2 pr-7 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white text-sm"
                        />
                        <span className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-gray-400">%</span>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="iconSm"
                        onClick={() => eliminarDescuentoCategoria(index)}
                        aria-label="Eliminar descuento de categoría"
                        className="text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-900/20 dark:text-rose-400"
                      >
                        <Trash2 className="w-4 h-4" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}

              <Button
                type="button"
                variant="ghost"
                size="md"
                onClick={agregarDescuentoCategoria}
                className="text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-900/20 dark:text-blue-400"
              >
                <Plus className="w-4 h-4" />
                Agregar categoría
              </Button>
            </div>
          </div>
        ) : (
          (form.descuentoPorcentaje > 0 || (form.limiteCredito ?? 0) > 0) && (
            <div className="border-t pt-4 mt-4">
              <div className="flex items-center gap-2 mb-3">
                <CreditCard className="w-5 h-5 text-blue-600" />
                <span className="font-medium text-gray-700 dark:text-gray-200">Crédito y Descuento</span>
              </div>
              <div className="grid grid-cols-3 gap-4 text-sm">
                <div>
                  <p className="text-gray-500">Límite de Crédito</p>
                  <p className="font-medium">{formatPrecio(form.limiteCredito)}</p>
                </div>
                <div>
                  <p className="text-gray-500">Días de Crédito</p>
                  <p className="font-medium">{form.diasCredito} días</p>
                </div>
                <div>
                  <p className="text-gray-500">Descuento</p>
                  <p className="font-medium">{form.descuentoPorcentaje}%</p>
                </div>
              </div>
              <p className="text-xs text-gray-500 mt-2">Solo el administrador puede editar estos valores.</p>
            </div>
          )
        )}
        {/* #1656: quien no es admin ve las marcas del cliente, sin poder cambiarlas. */}
        {!isAdmin && avisoMarcasDelCliente({ sin_compra_minima: form.sinCompraMinima, sin_cargo_envio: form.sinCargoEnvio }) && (
          <p className="text-xs text-gray-500 dark:text-gray-400 mt-2" data-testid="marcas-cliente-solo-lectura">
            {avisoMarcasDelCliente({ sin_compra_minima: form.sinCompraMinima, sin_cargo_envio: form.sinCargoEnvio })}{' '}
            Solo el administrador puede cambiarlo.
          </p>
        )}
      </div>
      {/* N4/T2: dice por qué está frenado el Guardar y lleva al campo en rojo. */}
      <AvisoCamposEnRojo className="mb-2" />
      <div className="flex justify-end space-x-3 p-4 border-t bg-gray-50 dark:bg-gray-800">
        <Button variant="ghost" size="md" onClick={onClose}>Cancelar</Button>
        <Button
          variant="primary"
          size="md"
          onClick={() => { void handleSubmit(); }}
          disabled={guardando || verificandoDuplicado || ilegibles.hay}
          loading={guardando || verificandoDuplicado}
        >
          {verificandoDuplicado ? 'Verificando...' : 'Guardar'}
        </Button>
      </div>

      {/* Confirmación del aviso de duplicado. Va ACÁ ADENTRO: como hermano en
          el container queda detrás del overlay de Radix y falla en silencio. */}
      {confirmacionDuplicado && (
        <Suspense fallback={null}>
          <ModalConfirmacion
            config={{
              visible: true,
              tipo: 'warning',
              titulo: confirmacionDuplicado.texto.titulo,
              mensaje: confirmacionDuplicado.texto.mensaje,
              onConfirm: handleConfirmarDuplicado,
            }}
            onClose={() => setConfirmacionDuplicado(null)}
          />
        </Suspense>
      )}
      {/* Aviso de #1385. Va ACÁ ADENTRO por lo mismo que el de arriba. */}
      {avisoZona && (() => {
        const { fuera } = avisoZona;
        const zonaNombre = zonas.find(z => String(z.id) === form.zona_id)?.nombre ?? '';
        // Una zona sólo tiene un dueño: si son dos los elegidos, ninguna los deja a los dos.
        const zonasOfrecidas = fuera.ajenos.length === 1
          ? zonas.filter(z => z.activo !== false
              && zonasDelPreventista(fuera.ajenos[0], dueniosZonas ?? new Map()).includes(String(z.id)))
          : [];
        const texto = textoAvisoFueraDeZona(
          zonaNombre,
          nombrePreventista(fuera.duenio),
          fuera.ajenos.map(nombrePreventista),
          form.preventista_ids.includes(fuera.duenio),
          zonasOfrecidas.length > 0,
        );
        return (
          <Suspense fallback={null}>
            <ModalConfirmacion
              config={{
                visible: true,
                tipo: 'warning',
                titulo: texto.titulo,
                mensaje: texto.mensaje,
                opciones: zonasOfrecidas.map(z => ({
                  etiqueta: `Pasar a ${z.nombre}`,
                  onClick: () => handlePasarAZona(String(z.id)),
                })),
                textoConfirmar: 'Guardar igual',
                textoCancelar: 'Volver a la ficha',
                onConfirm: handleGuardarFueraDeZona,
              }}
              onClose={() => setAvisoZona(null)}
            />
          </Suspense>
        );
      })()}
    </ModalBase>
    </RegistroIlegiblesContext.Provider>
  );
});

export default ModalCliente;
