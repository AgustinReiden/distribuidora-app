/** El número de un pedido como acceso a ese pedido (`/pedidos?pedido=N`, 16-6). */
import type { MouseEvent, ReactNode } from 'react'
import { Link, useInRouterContext, useNavigate } from 'react-router-dom'
import { cn } from '../../lib/utils'
import { atrasQuieto } from '../../utils/atrasModales'
import { CLASE_ENLACE } from './claseEnlace'

export interface EnlacePedidoProps {
  pedidoId: string | number
  children: ReactNode
  /** Sólo para quien puede entrar; al resto le queda el texto. */
  puede?: boolean
  /** Dentro de una ventana: la cierra, y recién entonces se va (ver `useAtrasCierraModal`). */
  cerrarAntes?: () => void
  className?: string
}

export default function EnlacePedido({ puede = true, ...props }: EnlacePedidoProps) {
  const conRouter = useInRouterContext()
  if (!puede) return <span className={props.className}>{props.children}</span>
  if (conRouter) return <ConRouter {...props} />
  return (
    <a href={direccion(props.pedidoId)} onClick={e => e.stopPropagation()} className={cn(CLASE_ENLACE, props.className)}>
      {props.children}
    </a>
  )
}

const direccion = (pedidoId: string | number): string => `/pedidos?pedido=${pedidoId}`

function ConRouter({ pedidoId, children, cerrarAntes, className }: Omit<EnlacePedidoProps, 'puede'>) {
  const navigate = useNavigate()

  const alTocar = (e: MouseEvent<HTMLAnchorElement>) => {
    e.stopPropagation()
    // Con Ctrl o el botón del medio se abre aparte y la ventana queda.
    if (!cerrarAntes || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    cerrarAntes()
    // Navegar con la ventana todavía anotada dejaría en el historial una entrada que no hace nada.
    void atrasQuieto().then(() => navigate(direccion(pedidoId)))
  }

  return (
    <Link to={direccion(pedidoId)} onClick={alTocar} className={cn(CLASE_ENLACE, className)}>
      {children}
    </Link>
  )
}
