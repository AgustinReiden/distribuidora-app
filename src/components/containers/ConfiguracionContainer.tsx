/**
 * ConfiguracionContainer
 *
 * Pantalla de políticas comerciales por sucursal (mig 204). Solo admin/encargado
 * — el gate real está en el RPC y en la RLS; esto es la UI que lo acompaña.
 */
import { Suspense, useState, useEffect, useCallback } from 'react'
import { Loader2 } from 'lucide-react'
import {
  usePoliticasComercialesQuery,
  useActualizarPoliticaMinimoMutation,
  useActualizarComisionesDefaultMutation,
  useActualizarAlertasVencimientoMutation,
  useActualizarMostrarSinStockMutation,
  useActualizarVentanaPrecioAnteriorMutation,
  useActualizarAlertasCombosMutation,
  useActualizarDiasAtrasFechaPedidoMutation,
  useActualizarMultiploRedondeoPrecioMutation,
  useActualizarComisionPctSimulacionMutation,
  useActualizarDiasNotaCompraMesAnteriorMutation,
  useActualizarDiasAvisoTransferenciaMutation,
  useActualizarCierraCajasDesdeMutation,
  useActualizarRutaSaleMismoDiaMutation,
  useActualizarChoferesPantallaNuevaMutation,
  useActualizarDiasAtrasCobroMutation,
  useActualizarContarAntesDeVerMutation,
  useActualizarAlicuotaIibbMutation,
  useActualizarMargenRedondeoCobroMutation,
  useActualizarVentaEmpleadosCuentaMetasMutation,
  useImpactoMinimoQuery,
} from '../../hooks/queries/usePoliticasComercialesQuery'
import { useTransportistasQuery } from '../../hooks/queries/useUsuariosQuery'
import { useNotification } from '../../contexts/NotificationContext'
import { useSucursal } from '../../contexts/SucursalContext'
import { useAuthData } from '../../contexts/AuthDataContext'
import { lazyWithReload } from '../../utils/lazyWithReload'
import { formatDate, formatPrecio } from '../../utils/formatters'
import QueryErrorState from '../layout/QueryErrorState'
import type { ReglaMinimoPedido } from '../../utils/montoMinimo'

const VistaConfiguracion = lazyWithReload(() => import('../vistas/VistaConfiguracion'))
const PanelImpuestosInternos = lazyWithReload(() => import('../vistas/configuracion/PanelImpuestosInternos'))

function LoadingState() {
  return (
    <div className="flex justify-center py-12">
      <Loader2 className="w-6 h-6 animate-spin text-stone-400" />
    </div>
  )
}

export default function ConfiguracionContainer() {
  const notify = useNotification()
  const { currentSucursalNombre } = useSucursal()
  const { isAdmin } = useAuthData()
  const { politicas, isLoading, isError, data: politicasDelServidor, refetch } = usePoliticasComercialesQuery()
  const actualizar = useActualizarPoliticaMinimoMutation()
  const actualizarComisiones = useActualizarComisionesDefaultMutation()
  const actualizarAlertas = useActualizarAlertasVencimientoMutation()
  const actualizarMostrarSinStock = useActualizarMostrarSinStockMutation()
  const actualizarVentana = useActualizarVentanaPrecioAnteriorMutation()
  const actualizarAlertasCombos = useActualizarAlertasCombosMutation()
  const actualizarDiasAtrasFechaPedido = useActualizarDiasAtrasFechaPedidoMutation()
  const actualizarDiasNotaCompra = useActualizarDiasNotaCompraMesAnteriorMutation()
  const actualizarDiasAvisoTransferencia = useActualizarDiasAvisoTransferenciaMutation()
  const actualizarCierraCajasDesde = useActualizarCierraCajasDesdeMutation()
  const actualizarRutaSaleMismoDia = useActualizarRutaSaleMismoDiaMutation()
  const actualizarPantallaNueva = useActualizarChoferesPantallaNuevaMutation()
  const { data: choferes } = useTransportistasQuery()
  const actualizarDiasAtrasCobro = useActualizarDiasAtrasCobroMutation()
  const actualizarContarAntesDeVer = useActualizarContarAntesDeVerMutation()
  const actualizarAlicuotaIibb = useActualizarAlicuotaIibbMutation()
  const actualizarMargenRedondeoCobro = useActualizarMargenRedondeoCobroMutation()
  const actualizarVentaEmpleadosMetas = useActualizarVentaEmpleadosCuentaMetasMutation()
  const actualizarMultiploRedondeo = useActualizarMultiploRedondeoPrecioMutation()
  const actualizarPctSimulacion = useActualizarComisionPctSimulacionMutation()

  // Lo que el usuario está tipeando, para poder mostrarle el impacto ANTES de
  // guardar. Arranca en el valor vigente.
  const [montoTipeado, setMontoTipeado] = useState<number>(politicas.montoMinimoPedido)
  const { data: impacto, isFetching: impactoCargando } = useImpactoMinimoQuery(montoTipeado)

  // El mínimo vigente llega después del primer render (y cambia al cambiar de
  // sucursal): sin esto el impacto se calcula con el valor de la sucursal
  // anterior, o no se calcula si arrancó en 0.
  useEffect(() => {
    setMontoTipeado(politicas.montoMinimoPedido)
  }, [politicas.montoMinimoPedido])

  const handleGuardar = useCallback(async (regla: ReglaMinimoPedido) => {
    try {
      await actualizar.mutateAsync(regla)
      const { montoMinimo: monto } = regla
      notify.success(
        monto <= 0
          ? 'Compra mínima desactivada'
          : regla.modo === 'cargo'
            ? `Bajo ${formatPrecio(monto)} el pedido paga ${formatPrecio(regla.cargoEnvio)} de envío`
            : regla.modo === 'escalas'
              ? `Bajo ${formatPrecio(monto)} se bloquea; hasta ${formatPrecio(regla.montoEnvioGratis)} paga ${formatPrecio(regla.cargoEnvio)} de envío`
              : `Compra mínima fijada en ${formatPrecio(monto)}`
      )
    } catch (err) {
      notify.error(err instanceof Error ? err.message : 'No se pudo guardar la compra mínima')
    }
  }, [actualizar, notify])

  const handleGuardarComisiones = useCallback(async (pctPreventista: number, pctOtros: number) => {
    try {
      await actualizarComisiones.mutateAsync({ pctPreventista, pctOtros })
      notify.success(`Comisión por defecto: ${pctPreventista}% preventistas, ${pctOtros}% el resto`)
    } catch (err) {
      notify.error(err instanceof Error ? err.message : 'No se pudieron guardar las comisiones')
    }
  }, [actualizarComisiones, notify])

  const handleGuardarAlertas = useCallback(async (diasAlerta: number, diasCritico: number) => {
    try {
      await actualizarAlertas.mutateAsync({ diasAlerta, diasCritico })
      notify.success(
        diasAlerta === 0 && diasCritico === 0
          ? 'Solo se van a avisar los lotes ya vencidos'
          : `Aviso de vencimiento: amarillo a ${diasAlerta} dias, rojo a ${diasCritico}`
      )
    } catch (err) {
      notify.error(err instanceof Error ? err.message : 'No se pudieron guardar los avisos')
    }
  }, [actualizarAlertas, notify])

  const handleGuardarMostrarSinStock = useCallback(async (mostrar: boolean) => {
    try {
      await actualizarMostrarSinStock.mutateAsync(mostrar)
      notify.success(
        mostrar
          ? 'Los productos sin stock se muestran (sin poder agregarlos)'
          : 'Los productos sin stock ya no se ofrecen al tomar pedidos'
      )
    } catch (err) {
      notify.error(err instanceof Error ? err.message : 'No se pudo guardar la configuración')
    }
  }, [actualizarMostrarSinStock, notify])

  const handleGuardarVentana = useCallback(async (horas: number) => {
    try {
      await actualizarVentana.mutateAsync(horas)
      notify.success(
        horas === 0
          ? 'Sin tolerancia: un pedido cargado sin señal antes de un cambio de precio se rechaza'
          : `Ventana de precio anterior: ${horas} h`
      )
    } catch (err) {
      notify.error(err instanceof Error ? err.message : 'No se pudo guardar la configuración')
    }
  }, [actualizarVentana, notify])

  // D11 (reportes-R5): el % de la simulación de comisiones del gerencial.
  const handleGuardarPctSimulacion = useCallback(async (pct: number) => {
    try {
      await actualizarPctSimulacion.mutateAsync(pct)
      notify.success(`Simulación de comisiones del gerencial: ${String(pct).replace('.', ',')} %`)
    } catch (err) {
      notify.error(err instanceof Error ? err.message : 'No se pudo guardar la configuración')
    }
  }, [actualizarPctSimulacion, notify])

  const handleGuardarAlertasCombos = useCallback(async (margenMinimoPct: number, descuentoMaximoPct: number) => {
    try {
      await actualizarAlertasCombos.mutateAsync({ margenMinimoPct, descuentoMaximoPct })
      notify.success(`Alertas de combos: margen mínimo ${margenMinimoPct}%, descuento máximo ${descuentoMaximoPct}%`)
    } catch (err) {
      notify.error(err instanceof Error ? err.message : 'No se pudo guardar la configuración')
    }
  }, [actualizarAlertasCombos, notify])

  const handleGuardarDiasAtrasFechaPedido = useCallback(async (dias: number) => {
    try {
      await actualizarDiasAtrasFechaPedido.mutateAsync(dias)
      notify.success(
        dias === 0
          ? 'Quien no es admin carga pedidos sólo con la fecha de hoy'
          : `La fecha de un pedido puede ir hasta ${dias} ${dias === 1 ? 'día' : 'días'} atrás`
      )
    } catch (err) {
      notify.error(err instanceof Error ? err.message : 'No se pudo guardar la configuración')
    }
  }, [actualizarDiasAtrasFechaPedido, notify])

  const handleGuardarDiasNotaCompra = useCallback(async (dias: number) => {
    try {
      await actualizarDiasNotaCompra.mutateAsync(dias)
      notify.success(
        dias === 0
          ? 'Quien no es admin carga notas del proveedor sólo de este mes'
          : `Las notas del proveedor de un mes se cargan hasta el día ${dias} del mes siguiente`
      )
    } catch (err) {
      notify.error(err instanceof Error ? err.message : 'No se pudo guardar la configuración')
    }
  }, [actualizarDiasNotaCompra, notify])

  const handleGuardarDiasAvisoTransferencia = useCallback(async (dias: number) => {
    try {
      await actualizarDiasAvisoTransferencia.mutateAsync(dias)
      notify.success(`Las transferencias sin verificar se avisan a los ${dias} ${dias === 1 ? 'día' : 'días'}`)
    } catch (err) {
      notify.error(err instanceof Error ? err.message : 'No se pudo guardar la configuración')
    }
  }, [actualizarDiasAvisoTransferencia, notify])

  const handleGuardarCierraCajasDesde = useCallback(async (fecha: string | null) => {
    try {
      await actualizarCierraCajasDesde.mutateAsync(fecha)
      notify.success(fecha
        ? `Las cajas se cierran desde el ${formatDate(fecha)}`
        : 'La sucursal quedó sin fecha de arranque')
    } catch (err) {
      notify.error(err instanceof Error ? err.message : 'No se pudo guardar la configuración')
    }
  }, [actualizarCierraCajasDesde, notify])

  const handleGuardarRutaSaleMismoDia = useCallback(async (mismoDia: boolean) => {
    try {
      await actualizarRutaSaleMismoDia.mutateAsync(mismoDia)
      notify.success(mismoDia ? '«Armar ruta» propone la fecha de hoy' : '«Armar ruta» propone el día siguiente')
    } catch (err) {
      notify.error(err instanceof Error ? err.message : 'No se pudo guardar la configuración')
    }
  }, [actualizarRutaSaleMismoDia, notify])

  const handleGuardarPantallaNueva = useCallback(async (ids: string[]) => {
    try {
      await actualizarPantallaNueva.mutateAsync(ids)
      notify.success('Guardado. Cada chofer la ve la próxima vez que abra la app con señal.')
    } catch (err) {
      notify.error(err instanceof Error ? err.message : 'No se pudo guardar la configuración')
    }
  }, [actualizarPantallaNueva, notify])

  const handleGuardarDiasAtrasCobro = useCallback(async (dias: number) => {
    try {
      await actualizarDiasAtrasCobro.mutateAsync(dias)
      notify.success(dias === 0
        ? 'El encargado cobra sólo con la fecha de hoy'
        : `El encargado puede cargar cobros de hasta ${dias} ${dias === 1 ? 'día' : 'días'} atrás`)
    } catch (err) {
      notify.error(err instanceof Error ? err.message : 'No se pudo guardar la configuración')
    }
  }, [actualizarDiasAtrasCobro, notify])

  const handleGuardarContarAntesDeVer = useCallback(async (activo: boolean) => {
    try {
      await actualizarContarAntesDeVer.mutateAsync(activo)
      notify.success(activo ? 'Al cerrar una caja, primero se cuenta y después se ve' : 'Al cerrar una caja se ve antes de contar')
    } catch (err) {
      notify.error(err instanceof Error ? err.message : 'No se pudo guardar la configuración')
    }
  }, [actualizarContarAntesDeVer, notify])

  const handleGuardarAlicuotaIibb = useCallback(async (pct: number) => {
    try {
      const guardada = await actualizarAlicuotaIibb.mutateAsync(pct)
      notify.success(`La alícuota de ingresos brutos quedó en ${String(guardada).replace('.', ',')} %`)
    } catch (err) {
      notify.error(err instanceof Error ? err.message : 'No se pudo guardar la configuración')
    }
  }, [actualizarAlicuotaIibb, notify])

  const handleGuardarMargenRedondeoCobro = useCallback(async (margen: number) => {
    try {
      await actualizarMargenRedondeoCobro.mutateAsync(margen)
      notify.success(margen > 0
        ? `Al cobrar, una diferencia en efectivo de hasta $ ${margen} no deja saldo`
        : 'Al cobrar no se redondea')
    } catch (err) {
      notify.error(err instanceof Error ? err.message : 'No se pudo guardar la configuración')
    }
  }, [actualizarMargenRedondeoCobro, notify])

  const handleGuardarVentaEmpleadosMetas = useCallback(async (cuenta: boolean) => {
    try {
      await actualizarVentaEmpleadosMetas.mutateAsync(cuenta)
      notify.success(cuenta ? 'La venta a empleados cuenta para las metas' : 'La venta a empleados no cuenta para las metas')
    } catch (err) {
      notify.error(err instanceof Error ? err.message : 'No se pudo guardar la configuración')
    }
  }, [actualizarVentaEmpleadosMetas, notify])

  const handleGuardarMultiploRedondeo = useCallback(async (multiplo: number) => {
    try {
      await actualizarMultiploRedondeo.mutateAsync(multiplo)
      notify.success(`Los precios en masa se redondean a múltiplos de $${multiplo}`)
    } catch (err) {
      notify.error(err instanceof Error ? err.message : 'No se pudo guardar la configuración')
    }
  }, [actualizarMultiploRedondeo, notify])

  // Si la consulta falló y no hay nada del servidor, `politicas` son los valores
  // por defecto ("sin política"), no los de la sucursal: mostrarlos como si
  // fueran los vigentes engaña, y guardar una sección escribiría esos valores
  // encima de los reales (#1561, 1561-b14). Con datos del servidor y un refetch
  // fallido, se sigue mostrando lo último que llegó.
  if (isError && !politicasDelServidor) {
    return <QueryErrorState onRetry={() => { void refetch() }} />
  }

  return (
    <Suspense fallback={<LoadingState />}>
      <VistaConfiguracion
        montoMinimoActual={politicas.montoMinimoPedido}
        modoMinimoActual={politicas.modoMinimoPedido}
        montoEnvioGratisActual={politicas.montoEnvioGratis}
        cargoEnvioActual={politicas.cargoEnvioPedido}
        cargando={isLoading}
        guardando={actualizar.isPending}
        impacto={impacto}
        impactoCargando={impactoCargando}
        onMontoTipeado={setMontoTipeado}
        onGuardar={handleGuardar}
        puedeEditarMinimo={isAdmin}
        nombreSucursal={currentSucursalNombre}
        comisionPctPreventista={politicas.comisionPctPreventista}
        comisionPctOtros={politicas.comisionPctOtros}
        guardandoComisiones={actualizarComisiones.isPending}
        onGuardarComisiones={handleGuardarComisiones}
        puedeEditarComisiones={isAdmin}
        diasAlertaVencimiento={politicas.diasAlertaVencimiento}
        diasCriticoVencimiento={politicas.diasCriticoVencimiento}
        guardandoAlertas={actualizarAlertas.isPending}
        onGuardarAlertas={handleGuardarAlertas}
        mostrarSinStock={politicas.mostrarSinStock}
        guardandoMostrarSinStock={actualizarMostrarSinStock.isPending}
        onGuardarMostrarSinStock={handleGuardarMostrarSinStock}
        ventanaPrecioAnteriorHoras={politicas.ventanaPrecioAnteriorHoras}
        puedeEditarVentana={isAdmin}
        guardandoVentana={actualizarVentana.isPending}
        onGuardarVentana={handleGuardarVentana}
        comisionPctSimulacion={politicas.comisionPctSimulacion}
        guardandoComisionPctSimulacion={actualizarPctSimulacion.isPending}
        onGuardarComisionPctSimulacion={handleGuardarPctSimulacion}
        comboMargenMinimoPct={politicas.comboMargenMinimoPct}
        comboDescuentoMaximoPct={politicas.comboDescuentoMaximoPct}
        puedeEditarAlertasCombos={isAdmin}
        guardandoAlertasCombos={actualizarAlertasCombos.isPending}
        onGuardarAlertasCombos={handleGuardarAlertasCombos}
        diasAtrasFechaPedido={politicas.diasAtrasFechaPedido}
        puedeEditarDiasAtrasFechaPedido={isAdmin}
        guardandoDiasAtrasFechaPedido={actualizarDiasAtrasFechaPedido.isPending}
        onGuardarDiasAtrasFechaPedido={handleGuardarDiasAtrasFechaPedido}
        diasNotaCompraMesAnterior={politicas.diasNotaCompraMesAnterior}
        puedeEditarDiasNotaCompraMesAnterior={isAdmin}
        guardandoDiasNotaCompraMesAnterior={actualizarDiasNotaCompra.isPending}
        onGuardarDiasNotaCompraMesAnterior={handleGuardarDiasNotaCompra}
        diasAvisoTransferencia={politicas.diasAvisoTransferencia}
        puedeEditarDiasAvisoTransferencia={isAdmin}
        guardandoDiasAvisoTransferencia={actualizarDiasAvisoTransferencia.isPending}
        onGuardarDiasAvisoTransferencia={handleGuardarDiasAvisoTransferencia}
        cierraCajasDesde={politicas.cierraCajasDesde}
        puedeEditarCierraCajasDesde={isAdmin}
        guardandoCierraCajasDesde={actualizarCierraCajasDesde.isPending}
        onGuardarCierraCajasDesde={handleGuardarCierraCajasDesde}
        rutaSaleMismoDia={politicas.rutaSaleMismoDia}
        puedeEditarRutaSaleMismoDia={isAdmin}
        guardandoRutaSaleMismoDia={actualizarRutaSaleMismoDia.isPending}
        onGuardarRutaSaleMismoDia={handleGuardarRutaSaleMismoDia}
        // La base no le da el reparto a un administrador ni a un encargado, aunque tengan el extra (_actua_como_transportista).
        choferes={choferes?.filter(c => c.rol !== 'admin' && c.rol !== 'encargado')}
        choferesPantallaNueva={politicas.choferesPantallaNueva}
        puedeEditarPantallaNueva={isAdmin}
        guardandoPantallaNueva={actualizarPantallaNueva.isPending}
        onGuardarPantallaNueva={handleGuardarPantallaNueva}
        diasAtrasCobroEncargado={politicas.diasAtrasCobroEncargado}
        puedeEditarDiasAtrasCobro={isAdmin}
        guardandoDiasAtrasCobro={actualizarDiasAtrasCobro.isPending}
        onGuardarDiasAtrasCobro={handleGuardarDiasAtrasCobro}
        contarAntesDeVer={politicas.contarAntesDeVer}
        puedeEditarContarAntesDeVer={isAdmin}
        guardandoContarAntesDeVer={actualizarContarAntesDeVer.isPending}
        onGuardarContarAntesDeVer={handleGuardarContarAntesDeVer}
        alicuotaIibbPct={politicas.alicuotaIibbPct}
        puedeEditarAlicuotaIibb={isAdmin}
        guardandoAlicuotaIibb={actualizarAlicuotaIibb.isPending}
        onGuardarAlicuotaIibb={handleGuardarAlicuotaIibb}
        margenRedondeoCobro={politicas.margenRedondeoCobro}
        puedeEditarMargenRedondeoCobro={isAdmin}
        guardandoMargenRedondeoCobro={actualizarMargenRedondeoCobro.isPending}
        onGuardarMargenRedondeoCobro={handleGuardarMargenRedondeoCobro}
        ventaEmpleadosCuentaMetas={politicas.ventaEmpleadosCuentaMetas}
        puedeEditarVentaEmpleadosCuentaMetas={isAdmin}
        guardandoVentaEmpleadosCuentaMetas={actualizarVentaEmpleadosMetas.isPending}
        onGuardarVentaEmpleadosCuentaMetas={handleGuardarVentaEmpleadosMetas}
        multiploRedondeoPrecio={politicas.multiploRedondeoPrecio}
        puedeEditarMultiploRedondeo={isAdmin}
        guardandoMultiploRedondeo={actualizarMultiploRedondeo.isPending}
        onGuardarMultiploRedondeo={handleGuardarMultiploRedondeo}
        extra={(
          <Suspense fallback={<LoadingState />}>
            <PanelImpuestosInternos esAdmin={isAdmin} />
          </Suspense>
        )}
      />
    </Suspense>
  )
}
