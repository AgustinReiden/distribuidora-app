/**
 * Configuración comercial de la sucursal activa.
 *
 * Pantalla de configuración del sistema: la compra mínima por pedido (mig 204)
 * y los dos % de comisión por defecto (mig 207). Es el lugar donde van las
 * políticas que vengan: sumar una es una columna en `politicas_comerciales` y
 * un campo acá.
 */
import { useState, useEffect, type FormEvent, type ReactNode } from 'react';
import { Loader2, Settings, AlertTriangle, Percent, CalendarClock, CalendarRange, PackageX, History, Boxes, Banknote, Truck } from 'lucide-react';
import { Button } from '../ui/Button';
import { formatCurrency, formatDate } from '../../utils/formatters';
import { leerPlataTipeada, numeroEditable, parsePrecio } from '../../utils/calculations';
import { leerDecimalSinMiles, leerEntero, numeroConMiles } from '../../utils/normalizarNumero';
import { CampoNumero } from '../ui/CampoNumero';
import { useTrabajoEnCurso } from '../../hooks/useTrabajoEnCurso';
import { DIAS_ATRAS_FECHA_PEDIDO_MAXIMO, DIAS_ATRAS_FECHA_PEDIDO_POR_DEFECTO } from '../../utils/fechaPedido';
import { DIAS_NOTA_COMPRA_MES_ANTERIOR_POR_DEFECTO } from '../../utils/fechaNotaCompra';
import FormDiasNotaCompra from '../compras/FormDiasNotaCompra';
import { errorDeMultiploRedondeo, MULTIPLO_REDONDEO_PRECIO } from '../../utils/precios';
import { DIAS_ATRAS_COBRO_MAXIMO, DIAS_ATRAS_COBRO_POR_DEFECTO, errorDeDiasAtrasCobro } from '../../utils/fechaCobro';
import { DIAS_AVISO_TRANSFERENCIA_POR_DEFECTO, errorDeDiasAvisoTransferencia } from '../../utils/transferenciasAVerificar';
import { errorDeAlicuotaIibb } from '../../utils/estadoResultados';
import { MONTO_MINIMO_TECHO, type ModoMinimoPedido, type ReglaMinimoPedido } from '../../utils/montoMinimo';

export interface VistaConfiguracionProps {
  montoMinimoActual: number;
  /** Qué pasa bajo el mínimo: se rechaza, se cobra envío o ambas según el tramo (mig 389). */
  modoMinimoActual?: ModoMinimoPedido;
  /** Solo en escalas: desde este total no se cobra envío. */
  montoEnvioGratisActual?: number;
  /** Cargo de envío en $ de los modos cargo y escalas. */
  cargoEnvioActual?: number;
  cargando: boolean;
  guardando: boolean;
  /** Impacto del valor tipeado sobre los últimos 90 días. */
  impacto?: { total: number; bloqueados: number };
  impactoCargando: boolean;
  /** Lo dispara el container al tipear, para recalcular el impacto. */
  onMontoTipeado: (monto: number) => void;
  onGuardar: (regla: ReglaMinimoPedido) => void;
  /**
   * La compra mínima la cambia sólo el admin (1561-b9, #1561; decisión del dueño
   * D35): el encargado la ve y no la edita. Las RPC rechazan al resto.
   */
  puedeEditarMinimo?: boolean;
  nombreSucursal?: string | null;
  /** % por defecto de quien tiene rol preventista (mig 207). */
  comisionPctPreventista: number;
  /** % por defecto de quien NO es preventista: admin, encargado. */
  comisionPctOtros: number;
  guardandoComisiones: boolean;
  onGuardarComisiones: (pctPreventista: number, pctOtros: number) => void;
  /** El % lo cambia sólo el admin (#1320): el encargado lo ve y no lo edita. */
  puedeEditarComisiones: boolean;
  /** D11: el % de la simulación del gerencial. Sin `onGuardarComisionPctSimulacion` no se muestra. */
  comisionPctSimulacion?: number;
  guardandoComisionPctSimulacion?: boolean;
  onGuardarComisionPctSimulacion?: (pct: number) => void;
  /** Dias de anticipacion del aviso amarillo de vencimiento (mig 223). */
  diasAlertaVencimiento: number;
  /** Dias de anticipacion del aviso rojo. Siempre <= el amarillo. */
  diasCriticoVencimiento: number;
  guardandoAlertas: boolean;
  onGuardarAlertas: (diasAlerta: number, diasCritico: number) => void;
  /** Si al tomar un pedido se listan los productos sin stock (deshabilitados). */
  mostrarSinStock: boolean;
  guardandoMostrarSinStock: boolean;
  onGuardarMostrarSinStock: (mostrar: boolean) => void;
  /** Horas de tolerancia al precio anterior tras un cambio de lista (#1157). */
  ventanaPrecioAnteriorHoras: number;
  /** Solo el admin la cambia (la RPC rechaza al resto); el encargado la ve. */
  puedeEditarVentana: boolean;
  guardandoVentana: boolean;
  onGuardarVentana: (horas: number) => void;
  /** Topes de las alertas de combos (#1194). Sin `onGuardarAlertasCombos` no se muestra. */
  comboMargenMinimoPct?: number;
  comboDescuentoMaximoPct?: number;
  /** Solo el admin los cambia (la RPC rechaza al resto). */
  puedeEditarAlertasCombos?: boolean;
  guardandoAlertasCombos?: boolean;
  onGuardarAlertasCombos?: (margenMinimoPct: number, descuentoMaximoPct: number) => void;
  /**
   * Días hacia atrás que puede ir la fecha de un pedido para quien no es admin (#1514).
   * Sin `onGuardarDiasAtrasFechaPedido` no se muestra.
   */
  diasAtrasFechaPedido?: number;
  /** Solo el admin los cambia (la RPC rechaza al resto); el encargado los ve. */
  puedeEditarDiasAtrasFechaPedido?: boolean;
  guardandoDiasAtrasFechaPedido?: boolean;
  onGuardarDiasAtrasFechaPedido?: (dias: number) => void;
  /** Hasta qué día del mes entra una nota de crédito de compra del mes anterior. Sin `onGuardar…` no se muestra. */
  diasNotaCompraMesAnterior?: number;
  puedeEditarDiasNotaCompraMesAnterior?: boolean;
  guardandoDiasNotaCompraMesAnterior?: boolean;
  onGuardarDiasNotaCompraMesAnterior?: (dias: number) => void;
  /**
   * Ola 3 (#1730): los días sin verificar después de los que avisa una transferencia (X, de 1 a 60).
   * Sin `onGuardarDiasAvisoTransferencia` no se muestra. Reservado: lo ven admin y encargado.
   */
  diasAvisoTransferencia?: number;
  /** Solo el admin los cambia (la RPC rechaza al resto); el encargado los ve. */
  puedeEditarDiasAvisoTransferencia?: boolean;
  guardandoDiasAvisoTransferencia?: boolean;
  onGuardarDiasAvisoTransferencia?: (dias: number) => void;
  /**
   * Desde qué día la sucursal cierra sus cajas (`null` = sin fecha). Sin `onGuardarCierraCajasDesde` no
   * se muestra. Reservado: lo ven admin y encargado.
   */
  cierraCajasDesde?: string | null;
  /** Solo el admin lo cambia; el encargado lo ve deshabilitado. */
  puedeEditarCierraCajasDesde?: boolean;
  guardandoCierraCajasDesde?: boolean;
  onGuardarCierraCajasDesde?: (fecha: string | null) => void;
  /**
   * Si la ruta se arma y sale el mismo día: qué fecha propone «Armar ruta». Sin `onGuardarRutaSaleMismoDia`
   * no se muestra. Reservado: lo ven admin y encargado.
   */
  rutaSaleMismoDia?: boolean;
  /** Solo el admin lo cambia (la RPC rechaza al resto); el encargado lo ve. */
  puedeEditarRutaSaleMismoDia?: boolean;
  guardandoRutaSaleMismoDia?: boolean;
  onGuardarRutaSaleMismoDia?: (mismoDia: boolean) => void;
  /** Quienes reparten en la sucursal, y a cuáles se les muestra la pantalla nueva. Sin `onGuardarPantallaNueva` no se muestra. */
  choferes?: ReadonlyArray<{ id: string; nombre: string }>;
  choferesPantallaNueva?: readonly string[];
  /** Solo el admin lo cambia (la RPC rechaza al resto); el encargado lo ve. */
  puedeEditarPantallaNueva?: boolean;
  guardandoPantallaNueva?: boolean;
  onGuardarPantallaNueva?: (ids: string[]) => void;
  /** Hasta cuántos días atrás fecha un cobro el encargado. Sin `onGuardarDiasAtrasCobro` no se muestra. */
  diasAtrasCobroEncargado?: number;
  /** Solo el admin los edita; al resto se le muestran deshabilitados. */
  puedeEditarDiasAtrasCobro?: boolean;
  guardandoDiasAtrasCobro?: boolean;
  onGuardarDiasAtrasCobro?: (dias: number) => void;
  /** Si al cerrar una caja primero se cuenta y después se ve. Sin `onGuardarContarAntesDeVer` no se muestra. */
  contarAntesDeVer?: boolean;
  puedeEditarContarAntesDeVer?: boolean;
  guardandoContarAntesDeVer?: boolean;
  onGuardarContarAntesDeVer?: (activo: boolean) => void;
  /**
   * #1269: la alícuota de ingresos brutos con que el estado de resultados estima el impuesto, en %.
   * Sin `onGuardarAlicuotaIibb` no se muestra. Reservado: lo ven admin y encargado; la cambia el admin.
   */
  alicuotaIibbPct?: number;
  puedeEditarAlicuotaIibb?: boolean;
  guardandoAlicuotaIibb?: boolean;
  onGuardarAlicuotaIibb?: (pct: number) => void;
  /**
   * #1699: la diferencia en efectivo entre lo que paga el cliente y lo que debe que no deja saldo (de
   * $ 0 a $ 10.000, semilla $ 70). Sin `onGuardarMargenRedondeoCobro` no se muestra.
   */
  margenRedondeoCobro?: number;
  /** Solo el admin lo cambia (la RPC rechaza al resto); el encargado lo ve. */
  puedeEditarMargenRedondeoCobro?: boolean;
  guardandoMargenRedondeoCobro?: boolean;
  onGuardarMargenRedondeoCobro?: (margen: number) => void;
  /**
   * #1727 (decisión del dueño 02/12): si la venta a empleados cuenta para las metas.
   * Sin `onGuardarVentaEmpleadosCuentaMetas` no se muestra. Reservado: lo ven admin y encargado.
   */
  ventaEmpleadosCuentaMetas?: boolean;
  /** Solo el admin lo cambia (la RPC rechaza al resto); el encargado lo ve. */
  puedeEditarVentaEmpleadosCuentaMetas?: boolean;
  guardandoVentaEmpleadosCuentaMetas?: boolean;
  onGuardarVentaEmpleadosCuentaMetas?: (cuenta: boolean) => void;
  /**
   * Múltiplo al que el aumento masivo redondea los precios (#1561, CAT-8).
   * Sin `onGuardarMultiploRedondeo` no se muestra.
   */
  multiploRedondeoPrecio?: number;
  /** Solo el admin lo cambia (la RPC rechaza al resto). */
  puedeEditarMultiploRedondeo?: boolean;
  guardandoMultiploRedondeo?: boolean;
  onGuardarMultiploRedondeo?: (multiplo: number) => void;
  /** Secciones que no son de la sucursal activa (ej. impuestos internos, mig 277). */
  extra?: ReactNode;
}

/**
 * Los dos umbrales del semaforo de vencimientos.
 *
 * Van juntos y en un solo formulario porque la base los valida juntos: el rojo
 * no puede caer despues del amarillo (CHECK de la mig 223). Mandarlos por
 * separado dejaria un estado intermedio que el servidor rechaza.
 *
 * Que los dos den 0 es una configuracion valida, no un formulario vacio:
 * significa "avisame solo lo que ya se vencio".
 */
function FormAlertasVencimiento({
  diasAlerta,
  diasCritico,
  guardando,
  onGuardar,
}: {
  diasAlerta: number;
  diasCritico: number;
  guardando: boolean;
  onGuardar: (diasAlerta: number, diasCritico: number) => void;
}) {
  const [amarillo, setAmarillo] = useState(numeroConMiles(diasAlerta));
  const [rojo, setRojo] = useState(numeroConMiles(diasCritico));
  const [error, setError] = useState<string | null>(null);

  // El valor del servidor llega despues del primer render y cambia al cambiar
  // de sucursal.
  useEffect(() => { setAmarillo(numeroConMiles(diasAlerta)); }, [diasAlerta]);
  useEffect(() => { setRojo(numeroConMiles(diasCritico)); }, [diasCritico]);
  // Lo tipeado y no guardado: la actualización obligatoria de la app no recarga encima (#1655).
  // Se comparan NÚMEROS con el lector del campo (T4: «10,00» sobre 10 no es un cambio); un texto
  // que no se entiende sí cuenta.
  useTrabajoEnCurso(leerEntero(amarillo) !== diasAlerta || leerEntero(rojo) !== diasCritico, 'configuración: alertas de vencimiento sin guardar');

  // Enteros, con los miles que pone el campo (B20, D17): «3.650» son 3650 días; una coma, no.
  const nAmarillo = leerEntero(amarillo) ?? NaN;
  const nRojo = leerEntero(rojo) ?? NaN;
  const validoAmarillo = Number.isInteger(nAmarillo) && nAmarillo >= 0 && nAmarillo <= 3650;
  const validoRojo = Number.isInteger(nRojo) && nRojo >= 0 && nRojo <= 3650;
  const ordenOk = validoAmarillo && validoRojo && nRojo <= nAmarillo;
  const valido = validoAmarillo && validoRojo && ordenOk;
  const cambio = valido && (nAmarillo !== diasAlerta || nRojo !== diasCritico);

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!validoAmarillo || !validoRojo) {
      setError('Ingresa una cantidad de dias entre 0 y 3650.');
      return;
    }
    if (!ordenOk) {
      setError('El aviso rojo no puede ser antes que el amarillo.');
      return;
    }
    setError(null);
    onGuardar(nAmarillo, nRojo);
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="bg-white dark:bg-gray-800 border border-stone-200/80 dark:border-gray-700 rounded-xl p-5 space-y-4 shadow-warm"
    >
      <div>
        <h2 className="text-sm font-semibold text-stone-900 dark:text-white flex items-center gap-2">
          <CalendarClock className="w-4 h-4 text-stone-500" aria-hidden="true" />
          Aviso de vencimientos
        </h2>
        <p className="text-xs text-stone-500 dark:text-stone-400 mt-1">
          Con cuanta anticipacion se marca un lote en <strong>Vencimientos</strong> y en la
          ficha del producto. El amarillo es &ldquo;ojo con esto, empujalo&rdquo;; el rojo es
          &ldquo;hay que liquidarlo ya&rdquo;.
        </p>
        <p className="text-xs text-stone-500 dark:text-stone-400 mt-2">
          Los dos en 0 avisan solo lo que ya se vencio. Un lote vencido nunca bloquea la
          venta: se marca, y vos decidis.
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label htmlFor="dias-alerta" className="block text-sm font-medium text-stone-900 dark:text-white">
            Amarillo
          </label>
          <div className="mt-2 flex items-center gap-2">
            <CampoNumero
              id="dias-alerta"
              entero
              motivo={null}
              value={amarillo}
              onChange={(t) => { setAmarillo(t); setError(null); }}
              aria-invalid={!validoAmarillo}
              className="w-28 px-3 py-2 rounded-lg border border-stone-300 dark:border-gray-600 dark:bg-gray-900 dark:text-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
            />
            <span className="text-stone-500 dark:text-stone-400">dias antes</span>
          </div>
        </div>

        <div>
          <label htmlFor="dias-critico" className="block text-sm font-medium text-stone-900 dark:text-white">
            Rojo
          </label>
          <div className="mt-2 flex items-center gap-2">
            <CampoNumero
              id="dias-critico"
              entero
              motivo={null}
              value={rojo}
              onChange={(t) => { setRojo(t); setError(null); }}
              aria-invalid={!validoRojo || !ordenOk}
              className="w-28 px-3 py-2 rounded-lg border border-stone-300 dark:border-gray-600 dark:bg-gray-900 dark:text-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
            />
            <span className="text-stone-500 dark:text-stone-400">dias antes</span>
          </div>
        </div>
      </div>

      {error && (
        <p role="alert" className="text-rose-600 text-xs">{error}</p>
      )}

      <div className="flex items-center gap-3">
        <Button
          type="submit"
          variant="primary"
          size="md"
          disabled={guardando || !cambio}
          loading={guardando}
        >
          Guardar avisos
        </Button>
        {!cambio && valido && (
          <span className="text-xs text-stone-500 dark:text-stone-400">
            Vigente: amarillo a {diasAlerta} dias / rojo a {diasCritico}
          </span>
        )}
      </div>
    </form>
  );
}


/**
 * Si los productos sin stock se listan al tomar pedidos.
 *
 * Es una sola decisión de sí/no, pero va con su botón Guardar como el resto de
 * la pantalla: un tilde que guarda solo, en un celular, se activa sin querer.
 */
function FormMostrarSinStock({
  mostrar,
  guardando,
  onGuardar,
}: {
  mostrar: boolean;
  guardando: boolean;
  onGuardar: (mostrar: boolean) => void;
}) {
  const [valor, setValor] = useState(mostrar);

  // El valor del servidor llega despues del primer render y cambia al cambiar
  // de sucursal.
  useEffect(() => { setValor(mostrar); }, [mostrar]);

  const cambio = valor !== mostrar;

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    onGuardar(valor);
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="bg-white dark:bg-gray-800 border border-stone-200/80 dark:border-gray-700 rounded-xl p-5 space-y-4 shadow-warm"
    >
      <div>
        <h2 className="text-sm font-semibold text-stone-900 dark:text-white flex items-center gap-2">
          <PackageX className="w-4 h-4 text-stone-500" aria-hidden="true" />
          Productos sin stock
        </h2>
        <p className="text-xs text-stone-500 dark:text-stone-400 mt-1">
          Apagado, los productos sin stock no se ofrecen al tomar un pedido, ni en la app
          ni en el bot. Prendido se ven, pero no se pueden agregar.
        </p>
      </div>

      <label htmlFor="mostrar-sin-stock" className="flex items-center gap-3 text-sm font-medium text-stone-900 dark:text-white cursor-pointer">
        <input
          id="mostrar-sin-stock"
          type="checkbox"
          checked={valor}
          onChange={(e) => setValor(e.target.checked)}
          className="w-4 h-4 rounded border-stone-300 dark:border-gray-600 text-blue-600 focus:ring-2 focus:ring-blue-500"
        />
        Mostrar productos sin stock al tomar pedidos
      </label>

      <div className="flex items-center gap-3">
        <Button
          type="submit"
          variant="primary"
          size="md"
          disabled={guardando || !cambio}
          loading={guardando}
        >
          Guardar
        </Button>
        {!cambio && (
          <span className="text-xs text-stone-500 dark:text-stone-400">
            Vigente: {mostrar ? 'se muestran' : 'no se muestran'}
          </span>
        )}
      </div>
    </form>
  );
}

/**
 * La ventana de precio anterior (#1157): cuántas horas después de un cambio de
 * lista quien no es admin todavía puede vender al precio anterior.
 *
 * Solo la cambia el admin: afloja el piso y el techo de precio, que rigen para
 * el encargado, y si él la pudiera cambiar ampliaría su propia tolerancia. El
 * encargado la ve en solo lectura. El aviso dice que no es solo para el pedido
 * sin señal: quien está online también la puede usar, en las dos direcciones.
 */
function FormVentanaPrecioAnterior({
  horas,
  puedeEditar,
  guardando,
  onGuardar,
}: {
  horas: number;
  puedeEditar: boolean;
  guardando: boolean;
  onGuardar: (horas: number) => void;
}) {
  const [valor, setValor] = useState(String(horas));

  // El valor del servidor llega después del primer render y cambia al cambiar
  // de sucursal.
  useEffect(() => { setValor(String(horas)); }, [horas]);
  // Lo tipeado y no guardado: la actualización obligatoria de la app no recarga encima (#1655).
  // Se comparan NÚMEROS con el lector del campo (T4: «10,00» sobre 10 no es un cambio); un texto
  // que no se entiende sí cuenta.
  useTrabajoEnCurso(leerEntero(valor) !== horas, 'configuración: ventana del precio anterior sin guardar');

  const n = leerEntero(valor) ?? NaN;
  // Mismo rango que el CHECK de la tabla y la RPC: entero de 0 a 168.
  const invalido = valor.trim() === '' || !Number.isInteger(n) || n < 0 || n > 168;
  const cambio = !invalido && n !== horas;

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (invalido || !puedeEditar) return;
    onGuardar(n);
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="bg-white dark:bg-gray-800 border border-stone-200/80 dark:border-gray-700 rounded-xl p-5 space-y-4 shadow-warm"
    >
      <div>
        <h2 className="text-sm font-semibold text-stone-900 dark:text-white flex items-center gap-2">
          <History className="w-4 h-4 text-stone-500" aria-hidden="true" />
          Ventana de precio anterior
        </h2>
        <p className="text-xs text-stone-500 dark:text-stone-400 mt-1">
          Después de un cambio de lista, durante estas horas quien no es admin todavía puede
          vender al precio anterior. Sirve para que un pedido cargado sin señal antes del cambio
          no se rechace al sincronizar. Pero vale también para quien tiene señal: tras una suba
          puede cobrar el precio viejo, más barato, y tras una baja, el viejo, más caro. Con 0 no
          hay tolerancia: el pedido sin señal compuesto antes del cambio se rechaza. Máximo 168
          (una semana).
        </p>
        {!puedeEditar && (
          <p className="text-xs text-stone-500 dark:text-stone-400 mt-2">
            Solo un admin puede cambiarla.
          </p>
        )}
      </div>

      <div>
        <label htmlFor="ventana-precio-anterior" className="block text-sm font-medium text-stone-900 dark:text-white">
          Horas
        </label>
        <div className="mt-2 flex items-center gap-2">
          <CampoNumero
            id="ventana-precio-anterior"
            entero
            motivo={null}
            value={valor}
            onChange={setValor}
            disabled={!puedeEditar}
            aria-invalid={invalido}
            aria-describedby={invalido ? 'ventana-precio-anterior-error' : undefined}
            className="w-28 px-3 py-2 rounded-lg border border-stone-300 dark:border-gray-600 dark:bg-gray-900 dark:text-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
          />
          <span className="text-stone-500 dark:text-stone-400">horas</span>
        </div>
        {invalido && (
          <p id="ventana-precio-anterior-error" role="alert" className="text-xs text-red-600 mt-2">
            Ingresá una cantidad entera de horas entre 0 y 168.
          </p>
        )}
      </div>

      <div className="flex items-center gap-3">
        <Button
          type="submit"
          variant="primary"
          size="md"
          disabled={guardando || !cambio || invalido || !puedeEditar}
          loading={guardando}
        >
          Guardar
        </Button>
        {!cambio && !invalido && (
          <span className="text-xs text-stone-500 dark:text-stone-400">
            Vigente: {horas} h
          </span>
        )}
      </div>
    </form>
  );
}

/**
 * #1269: la alícuota de ingresos brutos de la sucursal, en %. El estado de resultados estima el
 * impuesto del mes con ella hasta que se carga el pago real (un gasto del rubro «Ingresos brutos»).
 * Solo la cambia el admin (`actualizar_alicuota_iibb`); de 0 a 100, como el CHECK.
 */
function FormAlicuotaIibb({
  pct,
  puedeEditar,
  guardando,
  onGuardar,
}: {
  pct: number;
  puedeEditar: boolean;
  guardando: boolean;
  onGuardar: (pct: number) => void;
}) {
  const [valor, setValor] = useState(numeroEditable(pct));
  useEffect(() => { setValor(numeroEditable(pct)); }, [pct]);
  useTrabajoEnCurso(leerDecimalSinMiles(valor) !== pct, 'configuración: alícuota de ingresos brutos sin guardar');

  // Sin miles (D17): el mismo lector que decide el rojo.
  const n = valor.trim() === '' ? null : leerDecimalSinMiles(valor);
  const motivo = errorDeAlicuotaIibb(n ?? null);
  const cambio = motivo === null && n !== pct;

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (motivo !== null || n === null || !puedeEditar) return;
    onGuardar(n);
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="bg-white dark:bg-gray-800 border border-stone-200/80 dark:border-gray-700 rounded-xl p-5 space-y-4 shadow-warm"
    >
      <div>
        <h2 className="text-sm font-semibold text-stone-900 dark:text-white flex items-center gap-2">
          <Percent className="w-4 h-4 text-stone-500" aria-hidden="true" />
          Alícuota de ingresos brutos
        </h2>
        <p className="text-xs text-stone-500 dark:text-stone-400 mt-1">
          El estado de resultados estima ingresos brutos con este porcentaje sobre los ingresos del mes,
          hasta que se carga el pago real como gasto del rubro «Ingresos brutos». 0 = no se estima.
        </p>
        {!puedeEditar && (
          <p className="text-xs text-stone-500 dark:text-stone-400 mt-2">
            Solo un admin puede cambiarla.
          </p>
        )}
      </div>

      <div>
        <label htmlFor="alicuota-iibb" className="block text-sm font-medium text-stone-900 dark:text-white">
          Alícuota
        </label>
        <div className="mt-2 flex items-center gap-2">
          <CampoNumero
            id="alicuota-iibb"
            sinMiles
            decimales={2}
            motivo={motivo}
            value={valor}
            onChange={setValor}
            disabled={!puedeEditar}
            aria-invalid={motivo !== null}
            className="w-28 px-3 py-2 rounded-lg border border-stone-300 dark:border-gray-600 dark:bg-gray-900 dark:text-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
          />
          <span className="text-stone-500 dark:text-stone-400">%</span>
        </div>
      </div>

      <div className="flex items-center gap-3">
        <Button
          type="submit"
          variant="primary"
          size="md"
          disabled={guardando || !cambio || !puedeEditar}
          loading={guardando}
        >
          Guardar
        </Button>
        {!cambio && motivo === null && (
          <span className="text-xs text-stone-500 dark:text-stone-400">
            Vigente: {String(pct).replace('.', ',')} %
          </span>
        )}
      </div>
    </form>
  );
}

/**
 * D11 (reportes-R5, decisión del dueño del 26/11): el % plano con que el gerencial simula la
 * comisión («Comisión 2 %»). Es de la política comercial de la sucursal, con 2 de semilla, y lo
 * cambia sólo el admin (`actualizar_comision_pct_simulacion`). No cambia lo que se paga: eso sale
 * de las reglas y del % por defecto.
 */
function FormSimulacionComision({
  pct,
  puedeEditar,
  guardando,
  onGuardar,
}: {
  pct: number;
  puedeEditar: boolean;
  guardando: boolean;
  onGuardar: (pct: number) => void;
}) {
  const [valor, setValor] = useState(numeroEditable(pct));

  // El valor del servidor llega después del primer render y cambia al cambiar de sucursal.
  useEffect(() => { setValor(numeroEditable(pct)); }, [pct]);
  useTrabajoEnCurso(leerDecimalSinMiles(valor) !== pct, 'configuración: % de la simulación de comisiones sin guardar');

  // Sin miles (B20, D17), el mismo rango que el CHECK y la RPC: de 0 a 100.
  const n = leerDecimalSinMiles(valor) ?? NaN;
  const invalido = !Number.isFinite(n) || n < 0 || n > 100;
  const cambio = !invalido && n !== pct;

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (invalido || !puedeEditar) return;
    onGuardar(n);
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="bg-white dark:bg-gray-800 border border-stone-200/80 dark:border-gray-700 rounded-xl p-5 space-y-4 shadow-warm"
    >
      <div>
        <h2 className="text-sm font-semibold text-stone-900 dark:text-white flex items-center gap-2">
          <Percent className="w-4 h-4 text-stone-500" aria-hidden="true" />
          Simulación de comisiones del gerencial
        </h2>
        <p className="text-xs text-stone-500 dark:text-stone-400 mt-1">
          Es el porcentaje plano con que el reporte gerencial simula la comisión de cada vendedor,
          sin mirar el rol ni las reglas. No cambia lo que se paga.
        </p>
        {!puedeEditar && (
          <p className="text-xs text-stone-500 dark:text-stone-400 mt-2">
            Solo un admin puede cambiarlo.
          </p>
        )}
      </div>

      <div>
        <label htmlFor="pct-simulacion" className="block text-sm font-medium text-stone-900 dark:text-white">
          Porcentaje
        </label>
        <div className="mt-2 flex items-center gap-2">
          <CampoNumero
            id="pct-simulacion"
            sinMiles
            decimales={2}
            motivo={null}
            value={valor}
            onChange={setValor}
            disabled={!puedeEditar}
            aria-invalid={invalido}
            aria-describedby={invalido ? 'pct-simulacion-error' : undefined}
            className="w-28 px-3 py-2 rounded-lg border border-stone-300 dark:border-gray-600 dark:bg-gray-900 dark:text-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
          />
          <span className="text-stone-500 dark:text-stone-400">%</span>
        </div>
        {invalido && (
          <p id="pct-simulacion-error" role="alert" className="text-xs text-red-600 mt-2">
            Ingresá un porcentaje entre 0 y 100.
          </p>
        )}
      </div>

      <div className="flex items-center gap-3">
        <Button
          type="submit"
          variant="primary"
          size="md"
          disabled={guardando || !cambio || invalido || !puedeEditar}
          loading={guardando}
        >
          Guardar
        </Button>
        {!cambio && !invalido && (
          <span className="text-xs text-stone-500 dark:text-stone-400">
            Vigente: {String(pct).replace('.', ',')} %
          </span>
        )}
      </div>
    </form>
  );
}

/**
 * Cuántos días hacia atrás puede ir la fecha de un pedido para quien no es admin (#1514).
 *
 * Solo la cambia el admin, como la ventana de precio anterior: el piso rige para el
 * encargado, y si él la pudiera cambiar ampliaría su propio margen. El admin no tiene piso.
 * El aviso dice por qué existe el piso (la promo vencida y la venta de otro mes) y qué pasa
 * con un pedido sin señal más viejo.
 */
function FormDiasAtrasFechaPedido({
  dias,
  puedeEditar,
  guardando,
  onGuardar,
}: {
  dias: number;
  puedeEditar: boolean;
  guardando: boolean;
  onGuardar: (dias: number) => void;
}) {
  const [valor, setValor] = useState(String(dias));

  // El valor del servidor llega después del primer render y cambia al cambiar
  // de sucursal.
  useEffect(() => { setValor(String(dias)); }, [dias]);
  // Lo tipeado y no guardado: la actualización obligatoria de la app no recarga encima (#1655).
  // Se comparan NÚMEROS con el lector del campo (T4: «10,00» sobre 10 no es un cambio); un texto
  // que no se entiende sí cuenta.
  useTrabajoEnCurso(leerEntero(valor) !== dias, 'configuración: días hacia atrás del pedido sin guardar');

  const n = leerEntero(valor) ?? NaN;
  // Mismo rango que el CHECK de la columna y la RPC: entero de 0 a 30.
  const invalido = valor.trim() === '' || !Number.isInteger(n) || n < 0 || n > DIAS_ATRAS_FECHA_PEDIDO_MAXIMO;
  const cambio = !invalido && n !== dias;

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (invalido || !puedeEditar) return;
    onGuardar(n);
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="bg-white dark:bg-gray-800 border border-stone-200/80 dark:border-gray-700 rounded-xl p-5 space-y-4 shadow-warm"
    >
      <div>
        <h2 className="text-sm font-semibold text-stone-900 dark:text-white flex items-center gap-2">
          <CalendarRange className="w-4 h-4 text-stone-500" aria-hidden="true" />
          Fecha del pedido hacia atrás
        </h2>
        <p className="text-xs text-stone-500 dark:text-stone-400 mt-1">
          Cuántos días antes de hoy puede ir la fecha de un pedido que carga quien no es admin, al
          tomarlo y al editarlo. Una fecha atrasada mide las promos y los combos en ese día y lleva la
          venta a ese mes. Un pedido cargado sin señal que se sincroniza después de este plazo se
          rechaza y queda en la cola con el motivo: lo carga un admin. Con 0 sólo entra la fecha de
          hoy. Máximo {DIAS_ATRAS_FECHA_PEDIDO_MAXIMO}; por defecto, {DIAS_ATRAS_FECHA_PEDIDO_POR_DEFECTO}.
        </p>
        {!puedeEditar && (
          <p className="text-xs text-stone-500 dark:text-stone-400 mt-2">
            Solo un admin puede cambiarlos.
          </p>
        )}
      </div>

      <div>
        <label htmlFor="dias-atras-fecha-pedido" className="block text-sm font-medium text-stone-900 dark:text-white">
          Días hacia atrás
        </label>
        <div className="mt-2 flex items-center gap-2">
          <CampoNumero
            id="dias-atras-fecha-pedido"
            entero
            motivo={null}
            value={valor}
            onChange={setValor}
            disabled={!puedeEditar}
            aria-invalid={invalido}
            aria-describedby={invalido ? 'dias-atras-fecha-pedido-error dias-atras-fecha-pedido-ayuda' : 'dias-atras-fecha-pedido-ayuda'}
            className="w-28 px-3 py-2 rounded-lg border border-stone-300 dark:border-gray-600 dark:bg-gray-900 dark:text-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
          />
          <span className="text-stone-500 dark:text-stone-400">días</span>
        </div>
        {/* 1543-b5: con 0 la medianoche corta un pedido tomado sin señal. Es el diseño. */}
        <p id="dias-atras-fecha-pedido-ayuda" className="text-xs text-stone-500 dark:text-stone-400 mt-2">
          Con 0, un pedido tomado sin señal a las 23:50 y sincronizado a las 00:10 se rechaza: su
          fecha ya no es la de hoy. Es así a propósito. Con 1 o más días ese pedido entra.
        </p>
        {invalido && (
          <p id="dias-atras-fecha-pedido-error" role="alert" className="text-xs text-red-600 mt-2">
            Ingresá una cantidad entera de días entre 0 y {DIAS_ATRAS_FECHA_PEDIDO_MAXIMO}.
          </p>
        )}
      </div>

      <div className="flex items-center gap-3">
        <Button
          type="submit"
          variant="primary"
          size="md"
          disabled={guardando || !cambio || invalido || !puedeEditar}
          loading={guardando}
        >
          Guardar
        </Button>
        {!cambio && !invalido && (
          <span className="text-xs text-stone-500 dark:text-stone-400">
            Vigente: {dias} {dias === 1 ? 'día' : 'días'}
          </span>
        )}
      </div>
    </form>
  );
}

/**
 * Ola 3 (#1730, decisión del dueño 30/11): a los cuántos días sin verificar avisa una transferencia.
 * Es un parámetro de la política de cada sucursal; solo lo cambia el admin.
 */
function FormDiasAvisoTransferencia({
  dias,
  puedeEditar,
  guardando,
  onGuardar,
}: {
  dias: number;
  puedeEditar: boolean;
  guardando: boolean;
  onGuardar: (dias: number) => void;
}) {
  const [valor, setValor] = useState(String(dias));
  useEffect(() => { setValor(String(dias)); }, [dias]);
  useTrabajoEnCurso(leerEntero(valor) !== dias, 'configuración: días del aviso de transferencias sin guardar');

  const n = valor.trim() === '' ? null : leerEntero(valor);
  const motivo = errorDeDiasAvisoTransferencia(n ?? null);
  const cambio = motivo === null && n !== dias;

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (motivo !== null || n === null || !puedeEditar) return;
    onGuardar(n);
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="bg-white dark:bg-gray-800 border border-stone-200/80 dark:border-gray-700 rounded-xl p-5 space-y-4 shadow-warm"
    >
      <div>
        <h2 className="text-sm font-semibold text-stone-900 dark:text-white flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-stone-500" aria-hidden="true" />
          Aviso de transferencias sin verificar
        </h2>
        <p className="text-xs text-stone-500 dark:text-stone-400 mt-1">
          Todo cobro por transferencia queda «a verificar» hasta que alguien de la oficina marca si entró
          al banco (en Rendiciones). Si una lleva estos días o más sin verificar, la lista avisa. De 1 a 60;
          por defecto, {DIAS_AVISO_TRANSFERENCIA_POR_DEFECTO}.
        </p>
        {!puedeEditar && (
          <p className="text-xs text-stone-500 dark:text-stone-400 mt-2">
            Solo un admin puede cambiarlos.
          </p>
        )}
      </div>

      <div>
        <label htmlFor="dias-aviso-transferencia" className="block text-sm font-medium text-stone-900 dark:text-white">
          Avisar a los
        </label>
        <div className="mt-2 flex items-center gap-2">
          <CampoNumero
            id="dias-aviso-transferencia"
            entero
            motivo={motivo}
            value={valor}
            onChange={setValor}
            disabled={!puedeEditar}
            aria-invalid={motivo !== null}
            className="w-28 px-3 py-2 rounded-lg border border-stone-300 dark:border-gray-600 dark:bg-gray-900 dark:text-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
          />
          <span className="text-stone-500 dark:text-stone-400">días sin verificar</span>
        </div>
      </div>

      <div className="flex items-center gap-3">
        <Button
          type="submit"
          variant="primary"
          size="md"
          disabled={guardando || !cambio || !puedeEditar}
          loading={guardando}
        >
          Guardar
        </Button>
        {!cambio && motivo === null && (
          <span className="text-xs text-stone-500 dark:text-stone-400">
            Vigente: {dias} {dias === 1 ? 'día' : 'días'}
          </span>
        )}
      </div>
    </form>
  );
}

/**
 * El día en que la sucursal empieza a cerrar sus cajas. Es de cada sucursal; solo lo cambia el admin, y
 * vacío quita la fecha.
 */
function FormCierraCajasDesde({
  fecha,
  puedeEditar,
  guardando,
  onGuardar,
}: {
  fecha: string | null;
  puedeEditar: boolean;
  guardando: boolean;
  onGuardar: (fecha: string | null) => void;
}) {
  const [valor, setValor] = useState(fecha ?? '');
  useEffect(() => { setValor(fecha ?? ''); }, [fecha]);
  const cambio = valor !== (fecha ?? '');
  useTrabajoEnCurso(cambio, 'configuración: fecha de arranque de las cajas sin guardar');

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!cambio || !puedeEditar) return;
    onGuardar(valor || null);
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="bg-white dark:bg-gray-800 border border-stone-200/80 dark:border-gray-700 rounded-xl p-5 space-y-4 shadow-warm"
    >
      <div>
        <h2 className="text-sm font-semibold text-stone-900 dark:text-white flex items-center gap-2">
          <Banknote className="w-4 h-4 text-stone-500" aria-hidden="true" />
          Cierre de cajas
        </h2>
        <p className="text-xs text-stone-500 dark:text-stone-400 mt-1">
          Las cajas de antes de ese día quedan «Sin controlar» en Rendiciones y no se piden. Desde ese día,
          si quedan cajas sin cerrar, el tablero y Rendiciones lo avisan. Sin fecha, no hay aviso.
        </p>
        {!puedeEditar && (
          <p className="text-xs text-stone-500 dark:text-stone-400 mt-2">
            Solo un admin puede cambiarla.
          </p>
        )}
      </div>

      <div>
        <label htmlFor="cierra-cajas-desde" className="block text-sm font-medium text-stone-900 dark:text-white">
          Desde qué día se cierran las cajas
        </label>
        <input
          id="cierra-cajas-desde"
          type="date"
          value={valor}
          onChange={(e) => setValor(e.target.value)}
          disabled={!puedeEditar}
          className="mt-2 w-full max-w-48 px-3 py-2 rounded-lg border border-stone-300 dark:border-gray-600 dark:bg-gray-900 dark:text-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500 disabled:opacity-60"
        />
      </div>

      <div className="flex items-center gap-3">
        <Button
          type="submit"
          variant="primary"
          size="md"
          disabled={guardando || !cambio || !puedeEditar}
          loading={guardando}
        >
          Guardar
        </Button>
        <span className="text-xs text-stone-500 dark:text-stone-400">
          {cambio
            ? (valor === '' && 'Vas a quitar la fecha.')
            : `Vigente: ${fecha ? `desde el ${formatDate(fecha)}` : 'sin fecha'}`}
        </span>
      </div>
    </form>
  );
}

/**
 * Si la ruta se arma y sale el mismo día (decisión del dueño, 29/12): es sólo la fecha que propone «Armar
 * ruta»; se puede elegir otra. Solo el admin lo cambia.
 */
function FormRutaSaleMismoDia({
  mismoDia,
  puedeEditar,
  guardando,
  onGuardar,
}: {
  mismoDia: boolean;
  puedeEditar: boolean;
  guardando: boolean;
  onGuardar: (mismoDia: boolean) => void;
}) {
  const [valor, setValor] = useState(mismoDia);
  useEffect(() => { setValor(mismoDia); }, [mismoDia]);
  useTrabajoEnCurso(valor !== mismoDia, 'configuración: la fecha que propone «Armar ruta» sin guardar');
  const cambio = valor !== mismoDia;

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!cambio || !puedeEditar) return;
    onGuardar(valor);
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="bg-white dark:bg-gray-800 border border-stone-200/80 dark:border-gray-700 rounded-xl p-5 space-y-4 shadow-warm"
    >
      <div>
        <h2 className="text-sm font-semibold text-stone-900 dark:text-white flex items-center gap-2">
          <Truck className="w-4 h-4 text-stone-500" aria-hidden="true" />
          Qué día sale la ruta
        </h2>
        <p className="text-xs text-stone-500 dark:text-stone-400 mt-1">
          Es la fecha que propone «Armar ruta», y siempre se puede elegir otra. Con la casilla marcada
          propone hoy; sin marcar, el día siguiente. Los domingos no se proponen: pasan al lunes.
        </p>
        {!puedeEditar && (
          <p className="text-xs text-stone-500 dark:text-stone-400 mt-2">
            Solo un admin puede cambiarlo.
          </p>
        )}
      </div>

      <label className="flex items-center gap-2 text-sm text-stone-900 dark:text-white">
        <input
          type="checkbox"
          checked={valor}
          onChange={(e) => setValor(e.target.checked)}
          disabled={!puedeEditar}
          className="w-4 h-4 rounded border-stone-300 dark:border-gray-600"
        />
        La ruta se arma y sale el mismo día
      </label>

      <div className="flex items-center gap-3">
        <Button
          type="submit"
          variant="primary"
          size="md"
          disabled={guardando || !cambio || !puedeEditar}
          loading={guardando}
        >
          Guardar
        </Button>
        {!cambio && (
          <span className="text-xs text-stone-500 dark:text-stone-400">
            Vigente: «Armar ruta» propone {mismoDia ? 'hoy' : 'el día siguiente'}
          </span>
        )}
      </div>
    </form>
  );
}

const NINGUNO: readonly never[] = [];

/** A qué choferes se les muestra la pantalla nueva del reparto: la prueba arranca con uno y se suman de a uno. */
function FormPantallaDelChofer({
  choferes,
  encendidos,
  puedeEditar,
  guardando,
  onGuardar,
}: {
  choferes: ReadonlyArray<{ id: string; nombre: string }>;
  encendidos: readonly string[];
  puedeEditar: boolean;
  guardando: boolean;
  onGuardar: (ids: string[]) => void;
}) {
  // Lo tocado y sin guardar; el resto sigue a lo guardado.
  const [tocados, setTocados] = useState<Readonly<Record<string, boolean>>>({});
  useEffect(() => { setTocados({}); }, [encendidos]);
  const loUsa = (id: string): boolean => tocados[id] ?? encendidos.includes(id);
  const cambio = choferes.some((c) => loUsa(c.id) !== encendidos.includes(c.id));
  useTrabajoEnCurso(cambio, 'configuración: quién usa la pantalla nueva del chofer sin guardar');

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!cambio || !puedeEditar) return;
    onGuardar(choferes.filter((c) => loUsa(c.id)).map((c) => c.id));
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="bg-white dark:bg-gray-800 border border-stone-200/80 dark:border-gray-700 rounded-xl p-5 shadow-warm"
    >
      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold text-stone-900 dark:text-white flex items-center gap-2">
          <Truck className="w-4 h-4 text-stone-500" aria-hidden="true" />
          Pantalla nueva del chofer
        </legend>
        <p className="text-xs text-stone-500 dark:text-stone-400">
          Quiénes reparten con la pantalla de una parada por vez. Los demás siguen con la de siempre. Se la podés
          apagar cuando quieras: lo que ya cargaron queda, y lo que falta mandar sale igual.
        </p>
        {!puedeEditar && (
          <p className="text-xs text-stone-500 dark:text-stone-400">Solo un admin puede cambiarlo.</p>
        )}
        {choferes.length === 0 && (
          <p className="text-sm text-stone-600 dark:text-stone-300">En esta sucursal no hay choferes activos.</p>
        )}
        {choferes.map((c) => (
          <label key={c.id} className="flex min-h-[44px] items-center gap-2 text-sm text-stone-900 dark:text-white">
            <input
              type="checkbox"
              checked={loUsa(c.id)}
              onChange={(e) => { const usa = e.target.checked; setTocados((t) => ({ ...t, [c.id]: usa })); }}
              disabled={!puedeEditar}
              className="w-4 h-4 rounded border-stone-300 dark:border-gray-600"
            />
            {c.nombre}
          </label>
        ))}
        <Button type="submit" variant="primary" size="md" disabled={guardando || !cambio || !puedeEditar} loading={guardando}>
          Guardar
        </Button>
      </fieldset>
    </form>
  );
}

/**
 * Hasta cuántos días atrás fecha un cobro el encargado (decisión del dueño, 29/12). Es de cada sucursal; solo lo
 * cambia el admin.
 */
function FormDiasAtrasCobro({
  dias,
  puedeEditar,
  guardando,
  onGuardar,
}: {
  dias: number;
  puedeEditar: boolean;
  guardando: boolean;
  onGuardar: (dias: number) => void;
}) {
  const [valor, setValor] = useState(String(dias));
  useEffect(() => { setValor(String(dias)); }, [dias]);
  useTrabajoEnCurso(leerEntero(valor) !== dias, 'configuración: días hacia atrás para cobrar sin guardar');

  const n = valor.trim() === '' ? null : leerEntero(valor);
  const motivo = errorDeDiasAtrasCobro(n ?? null);
  const cambio = motivo === null && n !== dias;

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (motivo !== null || n === null || !puedeEditar) return;
    onGuardar(n);
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="bg-white dark:bg-gray-800 border border-stone-200/80 dark:border-gray-700 rounded-xl p-5 space-y-4 shadow-warm"
    >
      <div>
        <h2 className="text-sm font-semibold text-stone-900 dark:text-white flex items-center gap-2">
          <CalendarRange className="w-4 h-4 text-stone-500" aria-hidden="true" />
          Cobros de días anteriores
        </h2>
        <p className="text-xs text-stone-500 dark:text-stone-400 mt-1">
          Hasta cuántos días atrás puede fechar un cobro el encargado. Con 0, sólo hoy. El admin no tiene
          tope; el chofer y el preventista cobran siempre con hoy. Un día con la caja cerrada no se puede
          cargar. De 0 a {DIAS_ATRAS_COBRO_MAXIMO}; por defecto, {DIAS_ATRAS_COBRO_POR_DEFECTO}.
        </p>
        {!puedeEditar && (
          <p className="text-xs text-stone-500 dark:text-stone-400 mt-2">
            Solo un admin puede cambiarlos.
          </p>
        )}
      </div>

      <div>
        <label htmlFor="dias-atras-cobro" className="block text-sm font-medium text-stone-900 dark:text-white">
          Días hacia atrás para cobrar
        </label>
        <div className="mt-2 flex items-center gap-2">
          <CampoNumero
            id="dias-atras-cobro"
            entero
            motivo={motivo}
            value={valor}
            onChange={setValor}
            disabled={!puedeEditar}
            aria-invalid={motivo !== null}
            className="w-28 px-3 py-2 rounded-lg border border-stone-300 dark:border-gray-600 dark:bg-gray-900 dark:text-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
          />
          <span className="text-stone-500 dark:text-stone-400">días</span>
        </div>
      </div>

      <div className="flex items-center gap-3">
        <Button
          type="submit"
          variant="primary"
          size="md"
          disabled={guardando || !cambio || !puedeEditar}
          loading={guardando}
        >
          Guardar
        </Button>
        {!cambio && motivo === null && (
          <span className="text-xs text-stone-500 dark:text-stone-400">
            Vigente: {dias} {dias === 1 ? 'día' : 'días'}
          </span>
        )}
      </div>
    </form>
  );
}

/**
 * Si al cerrar una caja primero se cuenta y después se ve (decisión del dueño, 29/12). Es de cada sucursal; solo lo
 * cambia el admin.
 */
function FormContarAntesDeVer({
  activo,
  puedeEditar,
  guardando,
  onGuardar,
}: {
  activo: boolean;
  puedeEditar: boolean;
  guardando: boolean;
  onGuardar: (activo: boolean) => void;
}) {
  const [valor, setValor] = useState(activo);
  useEffect(() => { setValor(activo); }, [activo]);
  useTrabajoEnCurso(valor !== activo, 'configuración: contar la caja antes de verla sin guardar');
  const cambio = valor !== activo;

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!cambio || !puedeEditar) return;
    onGuardar(valor);
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="bg-white dark:bg-gray-800 border border-stone-200/80 dark:border-gray-700 rounded-xl p-5 space-y-4 shadow-warm"
    >
      <div>
        <h2 className="text-sm font-semibold text-stone-900 dark:text-white flex items-center gap-2">
          <Banknote className="w-4 h-4 text-stone-500" aria-hidden="true" />
          Contar la caja antes de verla
        </h2>
        <p className="text-xs text-stone-500 dark:text-stone-400 mt-1">
          Con la casilla marcada, quien cierra una caja (también el admin) escribe primero cuánta plata contó y
          recién ahí ve cuánto tenía que haber. Volver a contar pide el motivo, y queda guardado lo que se
          contó la primera vez.
        </p>
        {!puedeEditar && (
          <p className="text-xs text-stone-500 dark:text-stone-400 mt-2">
            Solo un admin puede cambiarlo.
          </p>
        )}
      </div>

      <label className="flex items-center gap-2 text-sm text-stone-900 dark:text-white">
        <input
          type="checkbox"
          checked={valor}
          onChange={(e) => setValor(e.target.checked)}
          disabled={!puedeEditar}
          className="w-4 h-4 rounded border-stone-300 dark:border-gray-600"
        />
        Al cerrar una caja, primero se cuenta y después se ve
      </label>

      <div className="flex items-center gap-3">
        <Button
          type="submit"
          variant="primary"
          size="md"
          disabled={guardando || !cambio || !puedeEditar}
          loading={guardando}
        >
          Guardar
        </Button>
        {!cambio && (
          <span className="text-xs text-stone-500 dark:text-stone-400">
            Vigente: {activo ? 'primero se cuenta' : 'se ve antes de contar'}
          </span>
        )}
      </div>
    </form>
  );
}

/**
 * #1727 (decisión del dueño 02/12): si la venta a empleados (un cliente que es la ficha de un empleado)
 * cuenta para las metas. Por defecto no. Lo pagado con adelanto de sueldo nunca cuenta. Solo el admin
 * lo cambia; las metas cerradas o ya cumplidas siguen con la regla con que se midieron.
 */
function FormVentaEmpleadosMetas({
  cuenta,
  puedeEditar,
  guardando,
  onGuardar,
}: {
  cuenta: boolean;
  puedeEditar: boolean;
  guardando: boolean;
  onGuardar: (cuenta: boolean) => void;
}) {
  const [valor, setValor] = useState(cuenta);
  useEffect(() => { setValor(cuenta); }, [cuenta]);
  useTrabajoEnCurso(valor !== cuenta, 'configuración: venta a empleados en las metas sin guardar');
  const cambio = valor !== cuenta;

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!cambio || !puedeEditar) return;
    onGuardar(valor);
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="bg-white dark:bg-gray-800 border border-stone-200/80 dark:border-gray-700 rounded-xl p-5 space-y-4 shadow-warm"
    >
      <div>
        <h2 className="text-sm font-semibold text-stone-900 dark:text-white flex items-center gap-2">
          <Percent className="w-4 h-4 text-stone-500" aria-hidden="true" />
          Venta a empleados en las metas
        </h2>
        <p className="text-xs text-stone-500 dark:text-stone-400 mt-1">
          Venta a empleados es lo vendido a un cliente que es la ficha de un empleado, se haya pagado como
          se haya pagado. Es venta y comisiona igual (salvo lo pagado con adelanto de sueldo); esto elige si
          suma para las metas. Lo pagado con adelanto no suma nunca. Las metas ya cerradas o cumplidas
          siguen con la regla con que se midieron.
        </p>
        {!puedeEditar && (
          <p className="text-xs text-stone-500 dark:text-stone-400 mt-2">
            Solo un admin puede cambiarlo.
          </p>
        )}
      </div>

      <label className="flex items-center gap-2 text-sm text-stone-900 dark:text-white">
        <input
          type="checkbox"
          checked={valor}
          onChange={(e) => setValor(e.target.checked)}
          disabled={!puedeEditar}
          className="w-4 h-4 rounded border-stone-300 dark:border-gray-600"
        />
        La venta a empleados cuenta para las metas
      </label>

      <div className="flex items-center gap-3">
        <Button
          type="submit"
          variant="primary"
          size="md"
          disabled={guardando || !cambio || !puedeEditar}
          loading={guardando}
        >
          Guardar
        </Button>
        {!cambio && (
          <span className="text-xs text-stone-500 dark:text-stone-400">
            Vigente: {cuenta ? 'cuenta para las metas' : 'no cuenta para las metas'}
          </span>
        )}
      </div>
    </form>
  );
}

/**
 * El múltiplo al que el aumento masivo redondea los precios (#1561, CAT-8). Era $10
 * fijo en el front; ahora es de la política de cada sucursal. Solo lo cambia el
 * admin, como el aumento masivo.
 */
/** El margen de redondeo del cobro: de $ 0 (sin redondeo) a $ 10.000, al centavo. */
const MARGEN_REDONDEO_COBRO_MAXIMO = 10000;
function errorDeMargenRedondeoCobro(valor: number): string | null {
  if (!Number.isFinite(valor) || valor < 0 || valor > MARGEN_REDONDEO_COBRO_MAXIMO
      || Math.abs(valor * 100 - Math.round(valor * 100)) > 1e-9) {
    return 'El margen va de $ 0 a $ 10.000, con hasta dos decimales';
  }
  return null;
}

/**
 * #1699 (pedido del dueño del 25/11): la diferencia que el chofer redondea al cobrar en el reparto.
 * El cliente debe $ 3.571 y paga $ 3.580: con un margen de $ 70, rinde $ 3.580 y al cliente no le
 * queda saldo. Es de la política de cada sucursal; solo lo cambia el admin.
 */
function FormMargenRedondeoCobro({
  margen,
  puedeEditar,
  guardando,
  onGuardar,
}: {
  margen: number;
  puedeEditar: boolean;
  guardando: boolean;
  onGuardar: (margen: number) => void;
}) {
  const [valor, setValor] = useState(numeroConMiles(margen));
  useEffect(() => { setValor(numeroConMiles(margen)); }, [margen]);
  useTrabajoEnCurso(leerPlataTipeada(valor) !== margen, 'configuración: margen de redondeo del cobro sin guardar');

  // Es plata (#1560): «1.000» es mil.
  const n = leerPlataTipeada(valor);
  const error = valor.trim() === '' ? 'Ingresá un margen (0 = sin redondeo)' : errorDeMargenRedondeoCobro(n);
  const cambio = !error && n !== margen;

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (error || !puedeEditar) return;
    onGuardar(n);
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="bg-white dark:bg-gray-800 border border-stone-200/80 dark:border-gray-700 rounded-xl p-5 space-y-4 shadow-warm"
    >
      <div>
        <h2 className="text-sm font-semibold text-stone-900 dark:text-white flex items-center gap-2">
          <Percent className="w-4 h-4 text-stone-500" aria-hidden="true" />
          Redondeo del cobro en el reparto
        </h2>
        <p className="text-xs text-stone-500 dark:text-stone-400 mt-1">
          Si el cliente paga en efectivo un poco más o un poco menos de lo que debe, hasta este monto, la
          diferencia no le deja saldo ni a favor ni en contra, y el chofer rinde lo que cobró. Ejemplo: debe
          $ 3.571 y paga $ 3.580. Con 0 no se redondea. Por defecto, $ 70.
        </p>
        {!puedeEditar && (
          <p className="text-xs text-stone-500 dark:text-stone-400 mt-2">
            Solo un admin puede cambiarlo.
          </p>
        )}
      </div>

      <div>
        <label htmlFor="margen-redondeo-cobro" className="block text-sm font-medium text-stone-900 dark:text-white">
          Margen
        </label>
        <div className="mt-2 flex items-center gap-2">
          <span className="text-stone-500 dark:text-stone-400">$</span>
          <CampoNumero
            id="margen-redondeo-cobro"
            motivo={error}
            value={valor}
            onChange={setValor}
            disabled={!puedeEditar}
            aria-invalid={!!error}
            className="w-28 px-3 py-2 rounded-lg border border-stone-300 dark:border-gray-600 dark:bg-gray-900 dark:text-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
          />
        </div>
      </div>

      <div className="flex items-center gap-3">
        <Button
          type="submit"
          variant="primary"
          size="md"
          disabled={guardando || !cambio || !!error || !puedeEditar}
          loading={guardando}
        >
          Guardar
        </Button>
        {!cambio && !error && (
          <span className="text-xs text-stone-500 dark:text-stone-400">
            Vigente: {formatCurrency(margen)}
          </span>
        )}
      </div>
    </form>
  );
}

function FormMultiploRedondeo({
  multiplo,
  puedeEditar,
  guardando,
  onGuardar,
}: {
  multiplo: number;
  puedeEditar: boolean;
  guardando: boolean;
  onGuardar: (multiplo: number) => void;
}) {
  const [valor, setValor] = useState(numeroConMiles(multiplo));

  // El valor del servidor llega después del primer render y cambia al cambiar
  // de sucursal.
  useEffect(() => { setValor(numeroConMiles(multiplo)); }, [multiplo]);
  // Lo tipeado y no guardado: la actualización obligatoria de la app no recarga encima (#1655).
  // Se comparan NÚMEROS con el lector del campo (T4: «10,00» sobre 10 no es un cambio); un texto
  // que no se entiende sí cuenta.
  useTrabajoEnCurso(leerPlataTipeada(valor) !== multiplo, 'configuración: múltiplo de redondeo sin guardar');

  // Es plata (#1560): «1.000» es mil, no uno. Sin redondear, para que «1,234»
  // siga diciendo «hasta dos decimales» en vez de guardarse 1,23.
  const n = leerPlataTipeada(valor);
  const error = valor.trim() === '' ? 'Ingresá un múltiplo' : errorDeMultiploRedondeo(n);
  const cambio = !error && n !== multiplo;

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (error || !puedeEditar) return;
    onGuardar(n);
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="bg-white dark:bg-gray-800 border border-stone-200/80 dark:border-gray-700 rounded-xl p-5 space-y-4 shadow-warm"
    >
      <div>
        <h2 className="text-sm font-semibold text-stone-900 dark:text-white flex items-center gap-2">
          <Percent className="w-4 h-4 text-stone-500" aria-hidden="true" />
          Redondeo de los precios en masa
        </h2>
        <p className="text-xs text-stone-500 dark:text-stone-400 mt-1">
          Al aplicar un aumento o una rebaja a varios productos, cada precio nuevo se redondea a este
          múltiplo, salvo que el redondeo lo mueva tanto o más que el porcentaje: ahí queda al centavo.
          Con 0,01 queda siempre al centavo. Por defecto, ${MULTIPLO_REDONDEO_PRECIO}.
        </p>
        {!puedeEditar && (
          <p className="text-xs text-stone-500 dark:text-stone-400 mt-2">
            Solo un admin puede cambiarlo.
          </p>
        )}
      </div>

      <div>
        <label htmlFor="multiplo-redondeo-precio" className="block text-sm font-medium text-stone-900 dark:text-white">
          Múltiplo
        </label>
        <div className="mt-2 flex items-center gap-2">
          <span className="text-stone-500 dark:text-stone-400">$</span>
          <CampoNumero
            id="multiplo-redondeo-precio"
            motivo={null}
            value={valor}
            onChange={setValor}
            disabled={!puedeEditar}
            aria-invalid={!!error}
            aria-describedby={error ? 'multiplo-redondeo-precio-error' : undefined}
            className="w-28 px-3 py-2 rounded-lg border border-stone-300 dark:border-gray-600 dark:bg-gray-900 dark:text-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
          />
        </div>
        {error && (
          <p id="multiplo-redondeo-precio-error" role="alert" className="text-xs text-red-600 mt-2">
            {error}.
          </p>
        )}
      </div>

      <div className="flex items-center gap-3">
        <Button
          type="submit"
          variant="primary"
          size="md"
          disabled={guardando || !cambio || !!error || !puedeEditar}
          loading={guardando}
        >
          Guardar
        </Button>
        {!cambio && !error && (
          <span className="text-xs text-stone-500 dark:text-stone-400">
            Vigente: ${multiplo}
          </span>
        )}
      </div>
    </form>
  );
}

/**
 * Los topes de las alertas de combos (#1194). El combo tiene precio fijo y con
 * inflación queda viejo: el panel de combos y el reporte gerencial avisan
 * cuando el margen baja del mínimo o el descuento pasa del máximo. Avisan, no
 * bloquean. Solo los cambia el admin, como la ventana de precio anterior.
 */
function FormAlertasCombos({
  margenMinimo,
  descuentoMaximo,
  puedeEditar,
  guardando,
  onGuardar,
}: {
  margenMinimo: number;
  descuentoMaximo: number;
  puedeEditar: boolean;
  guardando: boolean;
  onGuardar: (margenMinimoPct: number, descuentoMaximoPct: number) => void;
}) {
  const [margen, setMargen] = useState(numeroEditable(margenMinimo));
  const [descuento, setDescuento] = useState(numeroEditable(descuentoMaximo));

  useEffect(() => { setMargen(numeroEditable(margenMinimo)); }, [margenMinimo]);
  useEffect(() => { setDescuento(numeroEditable(descuentoMaximo)); }, [descuentoMaximo]);
  // Lo tipeado y no guardado: la actualización obligatoria de la app no recarga encima (#1655).
  // Se comparan NÚMEROS con el lector del campo (T4: «10,00» sobre 10 no es un cambio); un texto
  // que no se entiende sí cuenta.
  useTrabajoEnCurso(leerDecimalSinMiles(margen) !== margenMinimo || leerDecimalSinMiles(descuento) !== descuentoMaximo, 'configuración: alertas de combos sin guardar');

  // Porcentajes: sin miles (B20, D17); la tecla del punto es la coma.
  const nM = leerDecimalSinMiles(margen) ?? NaN;
  const nD = leerDecimalSinMiles(descuento) ?? NaN;
  // Mismo rango que el CHECK de la tabla y la RPC: 0 a 100.
  const fueraDeRango = (txt: string, n: number) => txt.trim() === '' || !Number.isFinite(n) || n < 0 || n > 100;
  const invalido = fueraDeRango(margen, nM) || fueraDeRango(descuento, nD);
  const cambio = !invalido && (nM !== margenMinimo || nD !== descuentoMaximo);

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (invalido || !puedeEditar) return;
    onGuardar(nM, nD);
  }

  const inputCls = 'w-28 px-3 py-2 rounded-lg border border-stone-300 dark:border-gray-600 dark:bg-gray-900 dark:text-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500';

  return (
    <form
      onSubmit={handleSubmit}
      className="bg-white dark:bg-gray-800 border border-stone-200/80 dark:border-gray-700 rounded-xl p-5 space-y-4 shadow-warm"
    >
      <div>
        <h2 className="text-sm font-semibold text-stone-900 dark:text-white flex items-center gap-2">
          <Boxes className="w-4 h-4 text-stone-500" aria-hidden="true" />
          Alertas de combos
        </h2>
        <p className="text-xs text-stone-500 dark:text-stone-400 mt-1">
          El precio de un combo es fijo: si suben los costos el margen se achica, y si suben las
          listas el descuento crece. El panel de combos y el reporte gerencial avisan cuando el
          margen del combo (sobre la venta sin IVA) baja de este mínimo o el descuento contra
          comprar por separado pasa de este máximo. Solo avisan: el combo se sigue vendiendo.
        </p>
        {!puedeEditar && (
          <p className="text-xs text-stone-500 dark:text-stone-400 mt-2">
            Solo un admin puede cambiarlas.
          </p>
        )}
      </div>

      <div className="flex flex-wrap gap-6">
        <div>
          <label htmlFor="combo-margen-minimo" className="block text-sm font-medium text-stone-900 dark:text-white">
            Margen mínimo
          </label>
          <div className="mt-2 flex items-center gap-2">
            <CampoNumero
              id="combo-margen-minimo"
              sinMiles
              motivo={null}
              value={margen}
              onChange={setMargen}
              disabled={!puedeEditar}
              aria-invalid={fueraDeRango(margen, nM)}
              className={inputCls}
            />
            <span className="text-stone-500 dark:text-stone-400">%</span>
          </div>
        </div>
        <div>
          <label htmlFor="combo-descuento-maximo" className="block text-sm font-medium text-stone-900 dark:text-white">
            Descuento máximo
          </label>
          <div className="mt-2 flex items-center gap-2">
            <CampoNumero
              id="combo-descuento-maximo"
              sinMiles
              motivo={null}
              value={descuento}
              onChange={setDescuento}
              disabled={!puedeEditar}
              aria-invalid={fueraDeRango(descuento, nD)}
              className={inputCls}
            />
            <span className="text-stone-500 dark:text-stone-400">%</span>
          </div>
        </div>
      </div>
      {invalido && (
        <p role="alert" className="text-xs text-red-600">
          Los dos topes van de 0 a 100%.
        </p>
      )}

      <div className="flex items-center gap-3">
        <Button
          type="submit"
          variant="primary"
          size="md"
          disabled={guardando || !cambio || invalido || !puedeEditar}
          loading={guardando}
        >
          Guardar
        </Button>
        {!cambio && !invalido && (
          <span className="text-xs text-stone-500 dark:text-stone-400">
            Vigentes: margen mínimo {margenMinimo}%, descuento máximo {descuentoMaximo}%
          </span>
        )}
      </div>
    </form>
  );
}

/**
 * Los dos % de comisión por defecto.
 *
 * Van en su propio formulario y no junto al monto mínimo porque son otra
 * decisión y otro RPC: guardar uno no tiene por qué guardar el otro.
 */
function FormComisiones({
  pctPreventista,
  pctOtros,
  puedeEditar,
  guardando,
  onGuardar,
}: {
  pctPreventista: number;
  pctOtros: number;
  puedeEditar: boolean;
  guardando: boolean;
  onGuardar: (pctPreventista: number, pctOtros: number) => void;
}) {
  const [prev, setPrev] = useState(numeroEditable(pctPreventista));
  const [otros, setOtros] = useState(numeroEditable(pctOtros));
  const [error, setError] = useState<string | null>(null);

  // El valor del servidor llega después del primer render y cambia al cambiar
  // de sucursal.
  useEffect(() => { setPrev(numeroEditable(pctPreventista)); }, [pctPreventista]);
  useEffect(() => { setOtros(numeroEditable(pctOtros)); }, [pctOtros]);
  // Lo tipeado y no guardado: la actualización obligatoria de la app no recarga encima (#1655).
  // Se comparan NÚMEROS con el lector del campo (T4: «10,00» sobre 10 no es un cambio); un texto
  // que no se entiende sí cuenta.
  useTrabajoEnCurso(leerDecimalSinMiles(prev) !== pctPreventista || leerDecimalSinMiles(otros) !== pctOtros, 'configuración: comisiones sin guardar');

  // Porcentajes: sin miles (B20, D17); la tecla del punto es la coma.
  const nPrev = leerDecimalSinMiles(prev) ?? NaN;
  const nOtros = leerDecimalSinMiles(otros) ?? NaN;
  const validoPrev = Number.isFinite(nPrev) && nPrev >= 0 && nPrev <= 100;
  const validoOtros = Number.isFinite(nOtros) && nOtros >= 0 && nOtros <= 100;
  const valido = validoPrev && validoOtros;
  const cambio = valido && (nPrev !== pctPreventista || nOtros !== pctOtros);

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!puedeEditar) return;
    if (!valido) {
      setError('Ingresá porcentajes entre 0 y 100.');
      return;
    }
    setError(null);
    onGuardar(nPrev, nOtros);
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="bg-white dark:bg-gray-800 border border-stone-200/80 dark:border-gray-700 rounded-xl p-5 space-y-4 shadow-warm"
    >
      <div>
        <h2 className="text-sm font-semibold text-stone-900 dark:text-white flex items-center gap-2">
          <Percent className="w-4 h-4 text-stone-500" aria-hidden="true" />
          Comisión por defecto
        </h2>
        <p className="text-xs text-stone-500 dark:text-stone-400 mt-1">
          Es el porcentaje que se usa cuando esa persona no tiene una regla propia cargada
          en <strong>Comisiones → Reglas de comisión</strong>. Si tiene una regla, la regla
          manda y estos valores no la tocan.
        </p>
        <p className="text-xs text-stone-500 dark:text-stone-400 mt-2">
          Cargar un pedido siendo admin o encargado es parte del trabajo, no una venta:
          por eso el resto arranca en 0. Para que alguien del resto comisione, cargale su
          regla propia.
        </p>
        <p className="text-xs text-stone-500 dark:text-stone-400 mt-2">
          Un cambio rige desde el 1° del mes en curso. Los meses anteriores ya cerraron y
          conservan el porcentaje con que se calcularon.
        </p>
        {!puedeEditar && (
          <p className="text-xs text-stone-500 dark:text-stone-400 mt-2">
            Solo un admin puede cambiarlo.
          </p>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label htmlFor="pct-preventista" className="block text-sm font-medium text-stone-900 dark:text-white">
            Preventistas
          </label>
          <div className="mt-2 flex items-center gap-2">
            <CampoNumero
              id="pct-preventista"
              sinMiles
              decimales={2}
              motivo={null}
              value={prev}
              onChange={(t) => { setPrev(t); setError(null); }}
              disabled={!puedeEditar}
              aria-invalid={!validoPrev}
              className="w-28 px-3 py-2 rounded-lg border border-stone-300 dark:border-gray-600 dark:bg-gray-900 dark:text-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
            />
            <span className="text-stone-500 dark:text-stone-400">%</span>
          </div>
        </div>

        <div>
          <label htmlFor="pct-otros" className="block text-sm font-medium text-stone-900 dark:text-white">
            Resto (admin, encargado)
          </label>
          <div className="mt-2 flex items-center gap-2">
            <CampoNumero
              id="pct-otros"
              sinMiles
              decimales={2}
              motivo={null}
              value={otros}
              onChange={(t) => { setOtros(t); setError(null); }}
              disabled={!puedeEditar}
              aria-invalid={!validoOtros}
              className="w-28 px-3 py-2 rounded-lg border border-stone-300 dark:border-gray-600 dark:bg-gray-900 dark:text-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
            />
            <span className="text-stone-500 dark:text-stone-400">%</span>
          </div>
        </div>
      </div>

      {error && (
        <p role="alert" className="text-rose-600 text-xs">{error}</p>
      )}

      <div className="flex items-center gap-3">
        <Button
          type="submit"
          variant="primary"
          size="md"
          disabled={!puedeEditar || guardando || !cambio}
          loading={guardando}
        >
          Guardar comisiones
        </Button>
        {!cambio && valido && (
          <span className="text-xs text-stone-500 dark:text-stone-400">
            Vigente: {pctPreventista}% preventistas · {pctOtros}% el resto
          </span>
        )}
      </div>
    </form>
  );
}

const MODOS_MINIMO: Array<{ value: ModoMinimoPedido; titulo: string; detalle: string }> = [
  {
    value: 'bloquear',
    titulo: 'Bloquear',
    detalle: 'Bajo el mínimo el pedido no se puede cargar.',
  },
  {
    value: 'cargo',
    titulo: 'Cobrar envío',
    detalle: 'Bajo el mínimo el pedido se carga y paga un cargo de envío.',
  },
  {
    value: 'escalas',
    titulo: 'Por escalas',
    detalle: 'Bajo el mínimo se bloquea; hasta el monto de envío gratis se cobra el envío; desde ahí, nada.',
  },
];

/**
 * Los montos de la compra mínima y del envío, con el lector de la plata (#1560): «1.500» es
 * mil quinientos, no 1,5. Vacío es 0, como antes; lo que no es un número da NaN y el
 * formulario lo rechaza (el `type="number"` de antes no dejaba tipear letras).
 */
function parsearMonto(v: string): number {
  if (v.trim() === '') return 0;
  const n = leerPlataTipeada(v);
  return Number.isFinite(n) ? parsePrecio(n) : NaN;
}

export default function VistaConfiguracion({
  montoMinimoActual,
  modoMinimoActual = 'bloquear',
  montoEnvioGratisActual = 0,
  cargoEnvioActual = 0,
  cargando,
  guardando,
  impacto,
  impactoCargando,
  onMontoTipeado,
  onGuardar,
  puedeEditarMinimo = false,
  nombreSucursal,
  comisionPctPreventista,
  comisionPctOtros,
  guardandoComisiones,
  onGuardarComisiones,
  puedeEditarComisiones,
  comisionPctSimulacion,
  guardandoComisionPctSimulacion,
  onGuardarComisionPctSimulacion,
  diasAlertaVencimiento,
  diasCriticoVencimiento,
  guardandoAlertas,
  mostrarSinStock,
  guardandoMostrarSinStock,
  onGuardarMostrarSinStock,
  onGuardarAlertas,
  ventanaPrecioAnteriorHoras,
  puedeEditarVentana,
  guardandoVentana,
  onGuardarVentana,
  comboMargenMinimoPct = 10,
  comboDescuentoMaximoPct = 30,
  puedeEditarAlertasCombos = false,
  guardandoAlertasCombos = false,
  onGuardarAlertasCombos,
  diasAtrasFechaPedido = DIAS_ATRAS_FECHA_PEDIDO_POR_DEFECTO,
  puedeEditarDiasAtrasFechaPedido = false,
  guardandoDiasAtrasFechaPedido = false,
  onGuardarDiasAtrasFechaPedido,
  diasNotaCompraMesAnterior = DIAS_NOTA_COMPRA_MES_ANTERIOR_POR_DEFECTO,
  puedeEditarDiasNotaCompraMesAnterior = false,
  guardandoDiasNotaCompraMesAnterior = false,
  onGuardarDiasNotaCompraMesAnterior,
  diasAvisoTransferencia = DIAS_AVISO_TRANSFERENCIA_POR_DEFECTO,
  puedeEditarDiasAvisoTransferencia = false,
  guardandoDiasAvisoTransferencia = false,
  onGuardarDiasAvisoTransferencia,
  cierraCajasDesde = null,
  puedeEditarCierraCajasDesde = false,
  guardandoCierraCajasDesde = false,
  onGuardarCierraCajasDesde,
  rutaSaleMismoDia = false,
  puedeEditarRutaSaleMismoDia = false,
  guardandoRutaSaleMismoDia = false,
  onGuardarRutaSaleMismoDia,
  choferes = NINGUNO,
  choferesPantallaNueva = NINGUNO,
  puedeEditarPantallaNueva = false,
  guardandoPantallaNueva = false,
  onGuardarPantallaNueva,
  diasAtrasCobroEncargado = DIAS_ATRAS_COBRO_POR_DEFECTO,
  puedeEditarDiasAtrasCobro = false,
  guardandoDiasAtrasCobro = false,
  onGuardarDiasAtrasCobro,
  contarAntesDeVer = false,
  puedeEditarContarAntesDeVer = false,
  guardandoContarAntesDeVer = false,
  onGuardarContarAntesDeVer,
  alicuotaIibbPct = 0,
  puedeEditarAlicuotaIibb = false,
  guardandoAlicuotaIibb = false,
  onGuardarAlicuotaIibb,
  margenRedondeoCobro = 70,
  puedeEditarMargenRedondeoCobro = false,
  guardandoMargenRedondeoCobro = false,
  onGuardarMargenRedondeoCobro,
  ventaEmpleadosCuentaMetas = false,
  puedeEditarVentaEmpleadosCuentaMetas = false,
  guardandoVentaEmpleadosCuentaMetas = false,
  onGuardarVentaEmpleadosCuentaMetas,
  multiploRedondeoPrecio = MULTIPLO_REDONDEO_PRECIO,
  puedeEditarMultiploRedondeo = false,
  guardandoMultiploRedondeo = false,
  onGuardarMultiploRedondeo,
  extra,
}: VistaConfiguracionProps) {
  const [valor, setValor] = useState(numeroConMiles(montoMinimoActual ?? 0));
  const [modo, setModo] = useState<ModoMinimoPedido>(modoMinimoActual);
  const [gratis, setGratis] = useState(numeroConMiles(montoEnvioGratisActual ?? 0));
  const [cargo, setCargo] = useState(numeroConMiles(cargoEnvioActual ?? 0));
  const [error, setError] = useState<string | null>(null);

  // El valor del servidor llega después del primer render (y cambia al cambiar
  // de sucursal): sin esto el campo se quedaría mostrando 0.
  useEffect(() => {
    setValor(numeroConMiles(montoMinimoActual ?? 0));
  }, [montoMinimoActual]);
  useEffect(() => { setModo(modoMinimoActual); }, [modoMinimoActual]);
  useEffect(() => { setGratis(numeroConMiles(montoEnvioGratisActual ?? 0)); }, [montoEnvioGratisActual]);
  useEffect(() => { setCargo(numeroConMiles(cargoEnvioActual ?? 0)); }, [cargoEnvioActual]);
  // Lo tipeado y no guardado: la actualización obligatoria de la app no recarga encima (#1655).
  // Se comparan NÚMEROS con el lector del campo (T4: «10,00» sobre 10 no es un cambio); un texto
  // que no se entiende sí cuenta.
  useTrabajoEnCurso(
    parsearMonto(valor) !== (montoMinimoActual ?? 0) || parsearMonto(gratis) !== (montoEnvioGratisActual ?? 0)
      || parsearMonto(cargo) !== (cargoEnvioActual ?? 0) || modo !== modoMinimoActual,
    'configuración: compra mínima y envío sin guardar',
  );

  const parseado = parsearMonto(valor);
  const parseadoGratis = parsearMonto(gratis);
  const parseadoCargo = parsearMonto(cargo);
  const cobraEnvio = modo !== 'bloquear';
  const esEscalas = modo === 'escalas';
  // El techo es el de la base (D36): contra un error de tipeo.
  const valido = Number.isFinite(parseado) && parseado >= 0 && parseado <= MONTO_MINIMO_TECHO;
  const montosValidos = valido
    && (!cobraEnvio || (Number.isFinite(parseadoCargo) && parseadoCargo >= 0))
    && (!esEscalas || (Number.isFinite(parseadoGratis) && parseadoGratis > parseado));
  const cambio = montosValidos && (
    parseado !== montoMinimoActual
    || modo !== modoMinimoActual
    || (cobraEnvio && parseadoCargo !== cargoEnvioActual)
    || (esEscalas && parseadoGratis !== montoEnvioGratisActual)
  );

  function handleChange(v: string) {
    setValor(v);
    setError(null);
    const n = parsearMonto(v);
    if (Number.isFinite(n) && n >= 0) onMontoTipeado(n);
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!puedeEditarMinimo) return;
    if (!valido) {
      setError('Ingresá un monto válido, de 0 a $ 99.999.999.');
      return;
    }
    if (cobraEnvio && !(Number.isFinite(parseadoCargo) && parseadoCargo >= 0)) {
      setError('Ingresá un cargo de envío válido (0 o mayor).');
      return;
    }
    if (esEscalas && !(Number.isFinite(parseadoGratis) && parseadoGratis > parseado)) {
      setError('El monto desde el cual el envío es gratis tiene que superar al mínimo.');
      return;
    }
    onGuardar({
      modo,
      montoMinimo: parseado,
      // Los campos que el modo no usa se guardan en 0: no quedan valores viejos
      // escondidos que reaparezcan al cambiar de modo.
      montoEnvioGratis: esEscalas ? parseadoGratis : 0,
      cargoEnvio: cobraEnvio ? parseadoCargo : 0,
    });
  }

  if (cargando) {
    return (
      <div className="flex justify-center py-12">
        <Loader2 className="w-6 h-6 animate-spin text-stone-400" aria-label="Cargando" />
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-2xl">
      <header className="flex items-center gap-3">
        <Settings className="w-6 h-6 text-stone-500" aria-hidden="true" />
        <div>
          <h1 className="text-2xl font-bold text-gray-800 dark:text-white">Configuración</h1>
          <p className="text-sm text-stone-500 dark:text-stone-400">
            Políticas comerciales de {nombreSucursal || 'la sucursal activa'}
          </p>
        </div>
      </header>

      <form
        onSubmit={handleSubmit}
        className="bg-white dark:bg-gray-800 border border-stone-200/80 dark:border-gray-700 rounded-xl p-5 space-y-4 shadow-warm"
      >
        <div>
          <label
            htmlFor="monto-minimo"
            className="block text-sm font-semibold text-stone-900 dark:text-white"
          >
            Compra mínima por pedido
          </label>
          <p className="text-xs text-stone-500 dark:text-stone-400 mt-1">
            Qué pasa con un pedido que no llega al mínimo — en la app, sin señal y desde el bot.
            Dejá el mínimo en 0 para no exigir nada.
          </p>
          {!puedeEditarMinimo && (
            <p className="text-xs text-stone-500 dark:text-stone-400 mt-2">
              Solo un admin puede cambiar la compra mínima.
            </p>
          )}

          <fieldset className="mt-3">
            <legend className="sr-only">Qué pasa con un pedido bajo el mínimo</legend>
            <div className="grid gap-2 sm:grid-cols-3">
              {MODOS_MINIMO.map(m => (
                <label
                  key={m.value}
                  className={`cursor-pointer rounded-lg border p-3 text-sm ${
                    modo === m.value
                      ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20 dark:border-blue-500'
                      : 'border-stone-300 dark:border-gray-600'
                  }`}
                >
                  <span className="flex items-center gap-2 font-medium text-stone-900 dark:text-white">
                    <input
                      type="radio"
                      name="modo-minimo"
                      value={m.value}
                      checked={modo === m.value}
                      onChange={() => { setModo(m.value); setError(null); }}
                      disabled={!puedeEditarMinimo}
                    />
                    {m.titulo}
                  </span>
                  <span className="block mt-1 text-xs text-stone-500 dark:text-stone-400">{m.detalle}</span>
                </label>
              ))}
            </div>
          </fieldset>

          <div className="mt-3 flex items-center gap-2">
            <span className="text-stone-500 dark:text-stone-400">$</span>
            <CampoNumero
              id="monto-minimo"
              motivo={null}
              value={valor}
              onChange={handleChange}
              disabled={!puedeEditarMinimo}
              aria-invalid={!valido}
              aria-describedby={error || !valido ? 'monto-minimo-error' : undefined}
              className="w-48 px-3 py-2 rounded-lg border border-stone-300 dark:border-gray-600 dark:bg-gray-900 dark:text-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
            />
          </div>

          {cobraEnvio && (
            <div className="mt-3 flex flex-wrap items-end gap-4">
              <div>
                <label htmlFor="cargo-envio" className="block text-xs font-medium text-stone-700 dark:text-stone-300">
                  Cargo de envío
                </label>
                <div className="mt-1 flex items-center gap-2">
                  <span className="text-stone-500 dark:text-stone-400">$</span>
                  <CampoNumero
                    id="cargo-envio"
                    value={cargo}
                    onChange={(t) => { setCargo(t); setError(null); }}
                    disabled={!puedeEditarMinimo}
                    className="w-40 px-3 py-2 rounded-lg border border-stone-300 dark:border-gray-600 dark:bg-gray-900 dark:text-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                  />
                </div>
              </div>
              {esEscalas && (
                <div>
                  <label htmlFor="monto-envio-gratis" className="block text-xs font-medium text-stone-700 dark:text-stone-300">
                    Envío gratis desde
                  </label>
                  <div className="mt-1 flex items-center gap-2">
                    <span className="text-stone-500 dark:text-stone-400">$</span>
                    <CampoNumero
                      id="monto-envio-gratis"
                      value={gratis}
                      onChange={(t) => { setGratis(t); setError(null); }}
                      disabled={!puedeEditarMinimo}
                      className="w-40 px-3 py-2 rounded-lg border border-stone-300 dark:border-gray-600 dark:bg-gray-900 dark:text-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                    />
                  </div>
                </div>
              )}
            </div>
          )}
          {cobraEnvio && (
            <p className="text-xs text-stone-500 dark:text-stone-400 mt-2">
              El cargo se suma al total del pedido (el cliente lo debe), pero no es mercadería:
              no entra en comisiones, metas ni margen. Se fija al cargar el pedido; las
              ediciones y salvedades lo conservan y no cambia aunque cambies esta política después.
            </p>
          )}

          {/* catalogo-B6: con el mínimo en 0 el modo «cobrar envío» no tiene umbral: el cargo nunca se cobra. */}
          {modo === 'cargo' && valido && parseado === 0 && Number.isFinite(parseadoCargo) && parseadoCargo > 0 && (
            <p role="status" className="text-amber-700 dark:text-amber-300 text-xs mt-2">
              Con la compra mínima en 0 este modo nunca cobra el cargo de envío: no hay un monto bajo el cual cobrarlo.
              Poné un mínimo mayor que 0, o elegí otro modo.
            </p>
          )}

          {(error || !valido) && (
            <p id="monto-minimo-error" role="alert" className="text-rose-600 text-xs mt-2">
              {error ?? 'Ingresá un monto válido, de 0 a $ 99.999.999.'}
            </p>
          )}
        </div>

        {/* Impacto: que nadie elija el número a ciegas. Un mínimo mal puesto no
            falla — simplemente frena la operación, y se nota recién en la calle. */}
        {parseado > 0 && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-900/20 dark:border-amber-700 p-3 text-sm">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 mt-0.5 shrink-0" aria-hidden="true" />
              <div className="text-amber-900 dark:text-amber-200">
                {impactoCargando ? (
                  'Calculando el impacto…'
                ) : impacto && impacto.total > 0 ? (
                  <>
                    Con un mínimo de <strong>{formatCurrency(parseado)}</strong>,{' '}
                    <strong>{impacto.bloqueados}</strong> de los {impacto.total} pedidos
                    de los últimos 90 días {modo === 'cargo'
                      ? 'habrían pagado envío'
                      : 'no se habrían podido cargar'}
                    {' '}({Math.round((impacto.bloqueados / impacto.total) * 100)}%).
                  </>
                ) : (
                  'No hay pedidos recientes para estimar el impacto.'
                )}
              </div>
            </div>
          </div>
        )}

        <div className="flex items-center gap-3">
          <Button
            type="submit"
            variant="primary"
            size="md"
            disabled={guardando || !cambio || !puedeEditarMinimo}
            loading={guardando}
          >
            Guardar
          </Button>
          {!cambio && valido && (
            <span className="text-xs text-stone-500 dark:text-stone-400">
              Mínimo vigente: {formatCurrency(montoMinimoActual)}
            </span>
          )}
        </div>
      </form>

      <FormComisiones
        pctPreventista={comisionPctPreventista}
        pctOtros={comisionPctOtros}
        puedeEditar={puedeEditarComisiones}
        guardando={guardandoComisiones}
        onGuardar={onGuardarComisiones}
      />

      <FormAlertasVencimiento
        diasAlerta={diasAlertaVencimiento}
        diasCritico={diasCriticoVencimiento}
        guardando={guardandoAlertas}
        onGuardar={onGuardarAlertas}
      />

      <FormMostrarSinStock
        mostrar={mostrarSinStock}
        guardando={guardandoMostrarSinStock}
        onGuardar={onGuardarMostrarSinStock}
      />

      <FormVentanaPrecioAnterior
        horas={ventanaPrecioAnteriorHoras}
        puedeEditar={puedeEditarVentana}
        guardando={guardandoVentana}
        onGuardar={onGuardarVentana}
      />

      {onGuardarComisionPctSimulacion && (
        <FormSimulacionComision
          pct={comisionPctSimulacion ?? 2}
          puedeEditar={puedeEditarComisiones}
          guardando={guardandoComisionPctSimulacion ?? false}
          onGuardar={onGuardarComisionPctSimulacion}
        />
      )}

      {onGuardarDiasAtrasFechaPedido && (
        <FormDiasAtrasFechaPedido
          dias={diasAtrasFechaPedido}
          puedeEditar={puedeEditarDiasAtrasFechaPedido}
          guardando={guardandoDiasAtrasFechaPedido}
          onGuardar={onGuardarDiasAtrasFechaPedido}
        />
      )}

      {onGuardarDiasNotaCompraMesAnterior && (
        <FormDiasNotaCompra
          dias={diasNotaCompraMesAnterior}
          puedeEditar={puedeEditarDiasNotaCompraMesAnterior}
          guardando={guardandoDiasNotaCompraMesAnterior}
          onGuardar={onGuardarDiasNotaCompraMesAnterior}
        />
      )}

      {onGuardarDiasAvisoTransferencia && (
        <FormDiasAvisoTransferencia
          dias={diasAvisoTransferencia}
          puedeEditar={puedeEditarDiasAvisoTransferencia}
          guardando={guardandoDiasAvisoTransferencia}
          onGuardar={onGuardarDiasAvisoTransferencia}
        />
      )}

      {onGuardarCierraCajasDesde && (
        <FormCierraCajasDesde
          fecha={cierraCajasDesde}
          puedeEditar={puedeEditarCierraCajasDesde}
          guardando={guardandoCierraCajasDesde}
          onGuardar={onGuardarCierraCajasDesde}
        />
      )}

      {onGuardarDiasAtrasCobro && (
        <FormDiasAtrasCobro
          dias={diasAtrasCobroEncargado}
          puedeEditar={puedeEditarDiasAtrasCobro}
          guardando={guardandoDiasAtrasCobro}
          onGuardar={onGuardarDiasAtrasCobro}
        />
      )}

      {onGuardarContarAntesDeVer && (
        <FormContarAntesDeVer
          activo={contarAntesDeVer}
          puedeEditar={puedeEditarContarAntesDeVer}
          guardando={guardandoContarAntesDeVer}
          onGuardar={onGuardarContarAntesDeVer}
        />
      )}

      {onGuardarRutaSaleMismoDia && (
        <FormRutaSaleMismoDia
          mismoDia={rutaSaleMismoDia}
          puedeEditar={puedeEditarRutaSaleMismoDia}
          guardando={guardandoRutaSaleMismoDia}
          onGuardar={onGuardarRutaSaleMismoDia}
        />
      )}

      {onGuardarPantallaNueva && (
        <FormPantallaDelChofer
          choferes={choferes}
          encendidos={choferesPantallaNueva}
          puedeEditar={puedeEditarPantallaNueva}
          guardando={guardandoPantallaNueva}
          onGuardar={onGuardarPantallaNueva}
        />
      )}

      {onGuardarAlicuotaIibb && (
        <FormAlicuotaIibb
          pct={alicuotaIibbPct}
          puedeEditar={puedeEditarAlicuotaIibb}
          guardando={guardandoAlicuotaIibb}
          onGuardar={onGuardarAlicuotaIibb}
        />
      )}

      {onGuardarMargenRedondeoCobro && (
        <FormMargenRedondeoCobro
          margen={margenRedondeoCobro}
          puedeEditar={puedeEditarMargenRedondeoCobro}
          guardando={guardandoMargenRedondeoCobro}
          onGuardar={onGuardarMargenRedondeoCobro}
        />
      )}

      {onGuardarVentaEmpleadosCuentaMetas && (
        <FormVentaEmpleadosMetas
          cuenta={ventaEmpleadosCuentaMetas}
          puedeEditar={puedeEditarVentaEmpleadosCuentaMetas}
          guardando={guardandoVentaEmpleadosCuentaMetas}
          onGuardar={onGuardarVentaEmpleadosCuentaMetas}
        />
      )}

      {onGuardarMultiploRedondeo && (
        <FormMultiploRedondeo
          multiplo={multiploRedondeoPrecio}
          puedeEditar={puedeEditarMultiploRedondeo}
          guardando={guardandoMultiploRedondeo}
          onGuardar={onGuardarMultiploRedondeo}
        />
      )}

      {onGuardarAlertasCombos && (
        <FormAlertasCombos
          margenMinimo={comboMargenMinimoPct}
          descuentoMaximo={comboDescuentoMaximoPct}
          puedeEditar={puedeEditarAlertasCombos}
          guardando={guardandoAlertasCombos}
          onGuardar={onGuardarAlertasCombos}
        />
      )}

      {extra}
    </div>
  );
}
