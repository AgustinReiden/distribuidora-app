/**
 * El menú ⋮ de una fila: las acciones que no son la principal.
 *
 * La fila deja a la vista sólo la acción que más se usa (Editar un producto, Ver
 * una compra) y el resto va acá, cada una con su ícono y su nombre. Las que
 * borran o anulan van al final, separadas y en rojo. Es el mismo menú que el de
 * los pedidos (DropdownMenu de Radix): flechas, Enter y Escape, y en el
 * teléfono se abre con el dedo.
 *
 * Sin acciones no dibuja nada: una fila sin permisos no muestra un ⋮ vacío.
 */
import React from 'react'
import { MoreVertical, type LucideIcon } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './DropdownMenu'
import { Button } from './Button'
import { cn } from '../../lib/utils'

export interface AccionDeMenu {
  id: string
  label: string
  icon: LucideIcon
  onSelect: () => void
  /** Borra o anula: va en rojo, después de una línea. */
  peligro?: boolean
  /** El nombre para el lector de pantalla, si el rótulo solo no alcanza («Borrar Aceite…»). */
  ariaLabel?: string
  /** Una línea de ayuda debajo del rótulo («hasta 7 días desde la creación»). */
  ayuda?: string
}

export interface MenuAccionesProps {
  acciones: AccionDeMenu[]
  /** El nombre del botón ⋮: «Más acciones para Aceite…». */
  etiqueta: string
  className?: string
}

export function MenuAcciones({ acciones, etiqueta, className }: MenuAccionesProps): React.ReactElement | null {
  if (acciones.length === 0) return null
  const comunes = acciones.filter((a) => !a.peligro)
  const peligrosas = acciones.filter((a) => a.peligro)
  const item = (a: AccionDeMenu): React.ReactElement => {
    const Icono = a.icon
    return (
      <DropdownMenuItem
        key={a.id}
        onSelect={a.onSelect}
        aria-label={a.ariaLabel}
        className={cn('items-start', a.peligro && 'text-red-600 dark:text-red-400 focus:bg-red-50 hover:bg-red-50 dark:focus:bg-red-900/20 dark:hover:bg-red-900/20')}
      >
        <Icono className="mt-0.5 w-4 h-4 flex-shrink-0" aria-hidden="true" />
        <span className="min-w-0">
          <span className="block">{a.label}</span>
          {a.ayuda && <span className="block text-xs text-stone-500 dark:text-gray-400">{a.ayuda}</span>}
        </span>
      </DropdownMenuItem>
    )
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={etiqueta} title="Más acciones" className={className}>
          <MoreVertical className="w-5 h-5 text-stone-600 dark:text-gray-300" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        {comunes.map(item)}
        {comunes.length > 0 && peligrosas.length > 0 && <DropdownMenuSeparator />}
        {peligrosas.map(item)}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export default MenuAcciones
