import { describe, it, expect } from 'vitest'
import {
  puedeEditarProductos,
  puedeDesactivarProducto,
  puedeEditarPreciosPedido,
  puedeCancelarPedido,
  puedeAnularPago,
  puedeImputarCreditoAMano,
  puedeAnularSalvedad,
  puedeResolverSalvedad,
  puedeCargarRoturaAEmpleado,
  puedeCrearNotaCreditoVenta,
  puedeAnularNotaCreditoVenta,
  puedeAccederDashboard,
  puedeAccederReportes,
  puedeAccederComisiones,
  puedeAccederProveedores,
  puedeAccederGastos,
  puedeAccederVehiculos,
  puedeAccederPersonal,
  puedeCrearRubroGasto,
  puedeAccederPromociones,
  puedeAccederCondicionesMayoristas,
  puedeAccederTransferencias,
  puedeControlarStock,
  puedeRegistrarPagoCliente,
  puedeVerDeudaCliente,
  puedeDesactivarCliente,
  puedeEliminarCliente,
  puedeVerCostoProducto,
  puedeVerPrecioVenta,
  puedeGenerarListaPrecios,
  mostrarMontosEnStats,
  puedeVerPreciosLineaPedido,
} from './permisos'
import type { RolUsuario } from '@/types'

const ROLES: RolUsuario[] = ['admin', 'preventista', 'transportista', 'deposito', 'encargado']

describe('permisos por rol', () => {
  describe('acciones solo admin', () => {
    it.each([
      ['puedeEditarProductos', puedeEditarProductos],
      // Espejo del trigger que protege productos.activo.
      ['puedeDesactivarProducto', puedeDesactivarProducto],
      ['puedeEditarPreciosPedido', puedeEditarPreciosPedido],
      ['puedeCancelarPedido', puedeCancelarPedido],
      ['puedeAnularPago', puedeAnularPago],
      // Espejo de imputar_credito_a_pedido_impl (#1728): imputar a mano un saldo a favor.
      ['puedeImputarCreditoAMano', puedeImputarCreditoAMano],
      // Espejo de `es_admin_salvedades()`, el gate del RPC anular_salvedad
      // (mig 244). La vista la ve tambien encargado: el permiso, no.
      ['puedeAnularSalvedad', puedeAnularSalvedad],
      // Espejo de `_cargar_roturas` (gastos 7): sólo el admin le carga una rotura a un empleado.
      ['puedeCargarRoturaAEmpleado', puedeCargarRoturaAEmpleado],
      // Espejo de anular_nota_credito_venta (mig 276, #833).
      ['puedeAnularNotaCreditoVenta', puedeAnularNotaCreditoVenta],
      ['puedeAccederReportes', puedeAccederReportes],
      ['puedeAccederComisiones', puedeAccederComisiones],
      ['puedeAccederProveedores', puedeAccederProveedores],
      // Espejo de guardar_vehiculo / registrar_km_vehiculo (entrega 1 de gastos).
      ['puedeAccederVehiculos', puedeAccederVehiculos],
      // Espejo de las RPCs de personal (entrega 3 de gastos): sólo un admin ve y carga el personal.
      ['puedeAccederPersonal', puedeAccederPersonal],
      ['puedeAccederPromociones', puedeAccederPromociones],
      ['puedeAccederCondicionesMayoristas', puedeAccederCondicionesMayoristas],
      ['puedeAccederTransferencias', puedeAccederTransferencias],
    ] as const)('%s solo permite admin', (_name, fn) => {
      expect(fn('admin')).toBe(true)
      for (const rol of ROLES.filter((r) => r !== 'admin')) {
        expect(fn(rol)).toBe(false)
      }
      expect(fn(null)).toBe(false)
      expect(fn(undefined)).toBe(false)
    })
  })

  // Espejo de guardar_rubro_gasto. Cambió de regla con 1597-b5 (#1597, ola 2 de #1603): los rubros
  // son de toda la empresa y los toca sólo un admin de todas las sucursales.
  describe('puedeCrearRubroGasto', () => {
    it('sólo un admin de todas las sucursales', () => {
      expect(puedeCrearRubroGasto('admin', true)).toBe(true)
      expect(puedeCrearRubroGasto('admin', false)).toBe(false)
      for (const rol of ROLES.filter((r) => r !== 'admin')) {
        expect(puedeCrearRubroGasto(rol, true)).toBe(false)
      }
      expect(puedeCrearRubroGasto(null, true)).toBe(false)
      expect(puedeCrearRubroGasto(undefined, true)).toBe(false)
    })
  })

  describe('puedeAccederGastos', () => {
    it('permite admin y encargado', () => {
      expect(puedeAccederGastos('admin')).toBe(true)
      expect(puedeAccederGastos('encargado')).toBe(true)
    })

    it('bloquea preventista, transportista, deposito y sin rol', () => {
      for (const rol of ['preventista', 'transportista', 'deposito'] as const) {
        expect(puedeAccederGastos(rol)).toBe(false)
      }
      expect(puedeAccederGastos(null)).toBe(false)
      expect(puedeAccederGastos(undefined)).toBe(false)
    })
  })

  describe('puedeAccederDashboard', () => {
    it('permite admin y preventista', () => {
      expect(puedeAccederDashboard('admin')).toBe(true)
      expect(puedeAccederDashboard('preventista')).toBe(true)
    })

    it('bloquea encargado, transportista, deposito', () => {
      expect(puedeAccederDashboard('encargado')).toBe(false)
      expect(puedeAccederDashboard('transportista')).toBe(false)
      expect(puedeAccederDashboard('deposito')).toBe(false)
      expect(puedeAccederDashboard(null)).toBe(false)
    })
  })

  describe('puedeResolverSalvedad', () => {
    // Mig 252: resolver no mueve stock ni plata --sólo dice quien se hace
    // cargo--, asi que lo puede el encargado, que es el que ya registra las
    // salvedades (mig 065). Anularlas sigue siendo de admin: ese es el par de
    // arriba. Espejo de `es_encargado_o_admin()`.
    it('permite admin y encargado', () => {
      expect(puedeResolverSalvedad('admin')).toBe(true)
      expect(puedeResolverSalvedad('encargado')).toBe(true)
    })

    it('bloquea preventista, transportista, deposito y sin rol', () => {
      expect(puedeResolverSalvedad('preventista')).toBe(false)
      expect(puedeResolverSalvedad('transportista')).toBe(false)
      expect(puedeResolverSalvedad('deposito')).toBe(false)
      expect(puedeResolverSalvedad(null)).toBe(false)
      expect(puedeResolverSalvedad(undefined)).toBe(false)
    })

    it('resolver es mas ancho que anular: el encargado resuelve pero no anula', () => {
      expect(puedeResolverSalvedad('encargado')).toBe(true)
      expect(puedeAnularSalvedad('encargado')).toBe(false)
    })
  })

  describe('puedeCrearNotaCreditoVenta (#833)', () => {
    it('admin y encargado emiten; el resto no', () => {
      expect(puedeCrearNotaCreditoVenta('admin')).toBe(true)
      expect(puedeCrearNotaCreditoVenta('encargado')).toBe(true)
      for (const rol of ['preventista', 'transportista', 'deposito'] as const) {
        expect(puedeCrearNotaCreditoVenta(rol)).toBe(false)
      }
      expect(puedeCrearNotaCreditoVenta(null)).toBe(false)
    })
  })

  describe('puedeControlarStock', () => {
    it('permite admin y encargado', () => {
      expect(puedeControlarStock('admin')).toBe(true)
      expect(puedeControlarStock('encargado')).toBe(true)
    })

    it('bloquea preventista, transportista, deposito y sin rol', () => {
      expect(puedeControlarStock('preventista')).toBe(false)
      expect(puedeControlarStock('transportista')).toBe(false)
      expect(puedeControlarStock('deposito')).toBe(false)
      expect(puedeControlarStock(null)).toBe(false)
      expect(puedeControlarStock(undefined)).toBe(false)
    })
  })

  describe('puedeVerPrecioVenta (precio de venta en Productos, #999)', () => {
    // Decisión del dueño: depósito no ve montos. Espejo de la RLS, que lo saca
    // de mt_productos_select: su catálogo (catalogo_deposito) no trae precio.
    it('lo ven todos menos depósito', () => {
      for (const rol of ROLES) expect(puedeVerPrecioVenta(rol)).toBe(rol !== 'deposito')
    })
  })

  describe('puedeGenerarListaPrecios (PDF de la lista de precios en Productos)', () => {
    // Decisión del dueño (2026-10-09): la arman los que venden o atienden al
    // cliente. Transportista y depósito no.
    it('la generan admin, encargado y preventista, nadie más', () => {
      expect(puedeGenerarListaPrecios('admin')).toBe(true)
      expect(puedeGenerarListaPrecios('encargado')).toBe(true)
      expect(puedeGenerarListaPrecios('preventista')).toBe(true)
      expect(puedeGenerarListaPrecios('transportista')).toBe(false)
      expect(puedeGenerarListaPrecios('deposito')).toBe(false)
    })

    it('sin perfil cargado no se ofrece', () => {
      expect(puedeGenerarListaPrecios(null)).toBe(false)
      expect(puedeGenerarListaPrecios(undefined)).toBe(false)
    })
  })

  describe('puedeVerCostoProducto (costo y margen en Productos, #776, #974)', () => {
    // Decisión del dueño: admin y encargado. Era sólo admin (WP-52); con #974
    // el dueño la amplió al encargado, que ya recibe los costos por la RPC
    // `costos_productos()` (es_encargado_o_admin) para compras y transferencias.
    // Espejo de esa RPC: si cambia una, cambia la otra.
    it('lo ven el admin y el encargado, nadie más', () => {
      expect(puedeVerCostoProducto('admin')).toBe(true)
      expect(puedeVerCostoProducto('encargado')).toBe(true)
      expect(puedeVerCostoProducto('preventista')).toBe(false)
      expect(puedeVerCostoProducto('transportista')).toBe(false)
      expect(puedeVerCostoProducto('deposito')).toBe(false)
      expect(puedeVerCostoProducto(null)).toBe(false)
      expect(puedeVerCostoProducto(undefined)).toBe(false)
    })
  })

  describe('mostrarMontosEnStats', () => {
    it('encargado solo ve monto en impagos', () => {
      expect(mostrarMontosEnStats('encargado', 'impagos')).toBe(true)
      expect(mostrarMontosEnStats('encargado', 'pendientes')).toBe(false)
      expect(mostrarMontosEnStats('encargado', 'enPreparacion')).toBe(false)
      expect(mostrarMontosEnStats('encargado', 'enCamino')).toBe(false)
      expect(mostrarMontosEnStats('encargado', 'entregados')).toBe(false)
      expect(mostrarMontosEnStats('encargado', 'total')).toBe(false)
    })

    it('admin ve monto en todas', () => {
      const keys = ['pendientes', 'enPreparacion', 'enCamino', 'entregados', 'impagos', 'total'] as const
      for (const k of keys) {
        expect(mostrarMontosEnStats('admin', k)).toBe(true)
      }
    })

    it('preventista y transportista ven monto (sin restriccion)', () => {
      expect(mostrarMontosEnStats('preventista', 'pendientes')).toBe(true)
      expect(mostrarMontosEnStats('transportista', 'entregados')).toBe(true)
    })

    // #717: depósito entra a /pedidos a preparar la mercadería y ve los
    // conteos, no la plata. Mismo criterio que puedeVerDeudaCliente, que ya le
    // niega la deuda en la tarjeta del pedido.
    it('deposito no ve monto en ninguna tarjeta', () => {
      const keys = ['pendientes', 'enPreparacion', 'enCamino', 'entregados', 'impagos', 'total'] as const
      for (const k of keys) {
        expect(mostrarMontosEnStats('deposito', k)).toBe(false)
      }
    })
  })

  // Fija el invariante de la mig 155: el multi-rol (roles extra por sucursal)
  // habilita llevar la ruta, entregar y cobrar LA PARADA, pero NO el pago a
  // cuenta corriente desde la ficha del cliente. Este gate es el espejo en la
  // UI de los RPC registrar_pago_cliente_fifo / ..._combinado_..., que leen
  // perfiles.rol crudo y exigen admin|encargado. Si alguien "arregla" esta
  // funcion para aceptar roles efectivos, la UI mostraria un boton que el
  // servidor rechaza.
  describe('puedeRegistrarPagoCliente (pago a cuenta corriente por ficha)', () => {
    it('permite solo admin y encargado', () => {
      expect(puedeRegistrarPagoCliente('admin')).toBe(true)
      expect(puedeRegistrarPagoCliente('encargado')).toBe(true)
    })

    it('bloquea al preventista que tambien reparte y al transportista', () => {
      expect(puedeRegistrarPagoCliente('preventista')).toBe(false)
      expect(puedeRegistrarPagoCliente('transportista')).toBe(false)
      expect(puedeRegistrarPagoCliente('deposito')).toBe(false)
      expect(puedeRegistrarPagoCliente(null)).toBe(false)
      expect(puedeRegistrarPagoCliente(undefined)).toBe(false)
    })
  })

  // /pedidos esta habilitado para cinco roles (TopNavigation), pero el aviso de
  // deuda es para quien VENDE: el que decide si le carga un pedido mas a un
  // cliente que debe. El transportista y el deposito lo ven sin poder hacer
  // nada con el, y en el reparto el saldo es el del ultimo sync: no incluye lo
  // que el chofer acaba de cobrar.
  describe('puedeVerDeudaCliente (aviso de deuda previa)', () => {
    it('permite a quien vende y a quien controla la cuenta', () => {
      expect(puedeVerDeudaCliente('admin')).toBe(true)
      expect(puedeVerDeudaCliente('encargado')).toBe(true)
      expect(puedeVerDeudaCliente('preventista')).toBe(true)
    })

    it('lo oculta en el reparto y en deposito', () => {
      expect(puedeVerDeudaCliente('transportista')).toBe(false)
      expect(puedeVerDeudaCliente('deposito')).toBe(false)
      expect(puedeVerDeudaCliente(null)).toBe(false)
      expect(puedeVerDeudaCliente(undefined)).toBe(false)
    })
  })

  // Espejo del trigger `clientes_guard_update_preventista` (mig 080), que tiene
  // `activo` en su blacklist SOLO para el rol preventista. La UI decia `isAdmin`
  // a mano y le negaba al encargado algo que la base si le permite; si alguien
  // vuelve a cerrar esto a admin puro, el encargado pierde la unica forma de
  // sacar un cliente de las listas sin borrarle el historial.
  describe('puedeDesactivarCliente (baja logica)', () => {
    it('permite admin y encargado, como el trigger de la mig 080', () => {
      expect(puedeDesactivarCliente('admin')).toBe(true)
      expect(puedeDesactivarCliente('encargado')).toBe(true)
    })

    it('bloquea al preventista, que el trigger rechaza con 42501', () => {
      expect(puedeDesactivarCliente('preventista')).toBe(false)
      expect(puedeDesactivarCliente('transportista')).toBe(false)
      expect(puedeDesactivarCliente('deposito')).toBe(false)
      expect(puedeDesactivarCliente(null)).toBe(false)
      expect(puedeDesactivarCliente(undefined)).toBe(false)
    })
  })

  // Espejo de la policy `mt_clientes_delete`, que exige es_admin(). Ojo: desde
  // la mig 200 la FK de pedidos es RESTRICT, asi que esto solo aplica a clientes
  // sin ningun movimiento.
  describe('puedeEliminarCliente (DELETE real)', () => {
    it('permite solo admin', () => {
      expect(puedeEliminarCliente('admin')).toBe(true)
    })

    it('bloquea al encargado, que si puede desactivar pero no borrar', () => {
      expect(puedeEliminarCliente('encargado')).toBe(false)
      expect(puedeEliminarCliente('preventista')).toBe(false)
      expect(puedeEliminarCliente(null)).toBe(false)
      expect(puedeEliminarCliente(undefined)).toBe(false)
    })
  })

  // En un vale blanco el precio de la linea es el costo: el preventista (que no
  // accede a costos) solo ve el total. Fuera de VB el precio es de lista.
  describe('puedeVerPreciosLineaPedido (precio por linea de un vale blanco)', () => {
    it('en un VB lo ven admin y encargado, y se le oculta al preventista', () => {
      expect(puedeVerPreciosLineaPedido('admin', 'VB')).toBe(true)
      expect(puedeVerPreciosLineaPedido('encargado', 'VB')).toBe(true)
      expect(puedeVerPreciosLineaPedido('preventista', 'VB')).toBe(false)
    })

    it('un rol desconocido tampoco ve los costos de un VB', () => {
      expect(puedeVerPreciosLineaPedido(null, 'VB')).toBe(false)
      expect(puedeVerPreciosLineaPedido(undefined, 'VB')).toBe(false)
    })

    it('transportista queda como estaba; deposito no ve montos de ningun pedido (#999), tampoco los de un VB', () => {
      expect(puedeVerPreciosLineaPedido('transportista', 'VB')).toBe(true)
      expect(puedeVerPreciosLineaPedido('deposito', 'VB')).toBe(false)
    })

    it('en ZZ/FC (o sin tipo) el precio es de lista: lo ve cualquier rol, incluso el preventista', () => {
      for (const rol of ROLES) {
        expect(puedeVerPreciosLineaPedido(rol, 'ZZ')).toBe(true)
        expect(puedeVerPreciosLineaPedido(rol, 'FC')).toBe(true)
        expect(puedeVerPreciosLineaPedido(rol, null)).toBe(true)
        expect(puedeVerPreciosLineaPedido(rol, undefined)).toBe(true)
      }
      expect(puedeVerPreciosLineaPedido(null, 'ZZ')).toBe(true)
    })
  })
})
