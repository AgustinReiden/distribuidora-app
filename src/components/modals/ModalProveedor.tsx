import React, { useState, useEffect, FormEvent, ChangeEvent } from 'react';
import { z } from 'zod';
import { X, Building2, Phone, Mail, MapPin, FileText, User, Hash, CheckCircle } from 'lucide-react';
import { AddressAutocomplete } from '../AddressAutocomplete';
import { useAtrasCierraModal } from '../../hooks/useAtrasCierraModal';
import { Button } from '../ui/Button';
import { useZodValidation } from '../../hooks/useZodValidation';
import { formatCuitInput } from '../../utils/formatters';
import { errorDeCuit } from './utils';
import { useZonasEstandarizadasQuery } from '../../hooks/queries';
import type { Proveedor } from '../../types';
import { EnCapa } from '../ui/vidrio';

// Schema CO-LOCADO a propósito (no en lib/schemas.ts): ver ModalCambioProducto.tsx
// para el incidente de chunk desincronizado que motivó la regla.
// eslint-disable-next-line react-refresh/only-export-components
export const modalProveedorSchema = z.object({
  nombre: z
    .string()
    .min(1, { message: 'El nombre es obligatorio' })
    .transform(val => val.trim())
    .refine(val => val.length >= 2, { message: 'El nombre debe tener al menos 2 caracteres' }),

  cuit: z
    .string()
    .transform(val => val.replace(/\D/g, ''))
    .refine(val => val.length === 0 || val.length === 11, {
      message: 'El CUIT debe tener 11 dígitos'
    })
    .optional(),

  direccion: z.string().optional(),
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
  telefono: z.string().optional(),

  email: z
    .string()
    .email({ message: 'El email no es válido' })
    .or(z.literal(''))
    .optional(),

  contacto: z.string().optional(),
  notas: z.string().optional()
})

interface AddressResult {
  direccion: string;
  latitud: number | null;
  longitud: number | null;
}

interface ProveedorFormData {
  nombre: string;
  cuit: string;
  direccion: string;
  latitud: number | null;
  longitud: number | null;
  telefono: string;
  email: string;
  contacto: string;
  notas: string;
  zona_id: string;
}

interface ProveedorSaveData extends Omit<ProveedorFormData, 'zona_id'> {
  id?: string;
  activo: boolean;
  zona_id: string | null;
}

export interface ModalProveedorProps {
  proveedor?: Proveedor | null;
  onSave: (data: ProveedorSaveData) => Promise<void>;
  onClose: () => void;
  guardando?: boolean;
  /** Alta: nombre con el que arranca el formulario (lo tipeado en el buscador de la compra). */
  nombreInicial?: string;
}

export default function ModalProveedor({
  proveedor,
  onSave,
  onClose,
  guardando = false,
  nombreInicial = ''
}: ModalProveedorProps): React.ReactElement {
  // Modal hecho a mano (no pasa por `ui/Dialog`): el «atrás» del teléfono lo cierra (decisión 4 del dueño, #1603).
  useAtrasCierraModal(onClose);
  // Zod validation hook
  const { validate, getFirstError } = useZodValidation(modalProveedorSchema);

  // Zonas query
  const { data: zonas } = useZonasEstandarizadasQuery();

  const [formData, setFormData] = useState<ProveedorFormData>({
    nombre: nombreInicial,
    cuit: '',
    direccion: '',
    latitud: null,
    longitud: null,
    telefono: '',
    email: '',
    contacto: '',
    notas: '',
    zona_id: ''
  });
  const [error, setError] = useState<string>('');

  useEffect(() => {
    if (proveedor) {
      setFormData({
        nombre: proveedor.nombre || '',
        cuit: (proveedor as Proveedor & { cuit?: string }).cuit || '',
        direccion: proveedor.direccion || '',
        latitud: (proveedor as Proveedor & { latitud?: number }).latitud || null,
        longitud: (proveedor as Proveedor & { longitud?: number }).longitud || null,
        telefono: proveedor.telefono || '',
        email: proveedor.email || '',
        contacto: proveedor.contacto || '',
        notas: proveedor.notas || '',
        zona_id: (proveedor as Proveedor & { zona_id?: string | number }).zona_id ? String((proveedor as Proveedor & { zona_id?: string | number }).zona_id) : ''
      });
    }
  }, [proveedor]);

  const handleAddressSelect = (result: AddressResult): void => {
    setFormData(prev => ({
      ...prev,
      direccion: result.direccion,
      latitud: result.latitud,
      longitud: result.longitud
    }));
  };

  const handleChange = (field: keyof ProveedorFormData, value: string): void => {
    setFormData(prev => ({ ...prev, [field]: value }));
    setError('');
  };

  const handleCuitChange = (value: string): void => {
    const formatted = formatCuitInput(value);
    if (formatted.replace(/\D/g, '').length <= 11) {
      handleChange('cuit', formatted);
    }
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>): Promise<void> => {
    e.preventDefault();
    setError('');

    // Validar con Zod
    const result = validate(formData);
    if (!result.success) {
      setError(getFirstError() || 'Error de validacion');
      return;
    }

    // Dígito verificador del CUIT (D37, #1561). Uno viejo que no se tocó no bloquea.
    const errorCuit = errorDeCuit(formData.cuit, (proveedor as (Proveedor & { cuit?: string }) | null | undefined)?.cuit);
    if (errorCuit) {
      setError(errorCuit);
      return;
    }

    try {
      await onSave({
        id: proveedor?.id,
        ...result.data,
        zona_id: formData.zona_id || null,
        activo: proveedor?.activo !== false
      } as ProveedorSaveData);
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Error al guardar proveedor';
      setError(errorMessage);
    }
  };

  return (
    <EnCapa.Provider value>
      <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
        <div className="bg-white dark:bg-gray-800 rounded-xl shadow-xl w-full max-w-lg max-h-[90vh] overflow-hidden flex flex-col">
          {/* Header */}
          <div className="flex items-center justify-between p-4 border-b dark:border-gray-700 shrink-0">
            <div className="flex items-center gap-2">
              <div className="p-2 bg-blue-100 dark:bg-blue-900/30 rounded-lg">
                <Building2 className="w-5 h-5 text-blue-600" />
              </div>
              <div>
                <h2 className="text-lg font-semibold text-gray-800 dark:text-white">
                  {proveedor ? 'Editar Proveedor' : 'Nuevo Proveedor'}
                </h2>
                <p className="text-sm text-gray-500">
                  {proveedor ? 'Modificar datos del proveedor' : 'Agregar proveedor al sistema'}
                </p>
              </div>
            </div>
            <Button
              onClick={onClose}
              variant="ghost"
              size="iconSm"
              aria-label="Cerrar"
            >
              <X className="w-5 h-5" />
            </Button>
          </div>

          {/* Formulario */}
          <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-4 space-y-4">
            {/* Nombre */}
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                <Building2 className="w-4 h-4 inline mr-1" />
                Nombre / Razon Social *
              </label>
              <input
                type="text"
                value={formData.nombre}
                onChange={(e: ChangeEvent<HTMLInputElement>) => handleChange('nombre', e.target.value)}
                className="w-full px-4 py-2 border dark:border-gray-600 rounded-lg focus:ring-2 focus:ring-blue-500 dark:bg-gray-700 dark:text-white"
                placeholder="Nombre del proveedor"
                required
              />
            </div>

            {/* CUIT */}
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                <Hash className="w-4 h-4 inline mr-1" />
                CUIT
              </label>
              <input
                type="text"
                value={formData.cuit}
                onChange={(e: ChangeEvent<HTMLInputElement>) => handleCuitChange(e.target.value)}
                className="w-full px-4 py-2 border dark:border-gray-600 rounded-lg focus:ring-2 focus:ring-blue-500 dark:bg-gray-700 dark:text-white"
                placeholder="XX-XXXXXXXX-X"
              />
            </div>

            {/* Contacto */}
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                <User className="w-4 h-4 inline mr-1" />
                Persona de Contacto
              </label>
              <input
                type="text"
                value={formData.contacto}
                onChange={(e: ChangeEvent<HTMLInputElement>) => handleChange('contacto', e.target.value)}
                className="w-full px-4 py-2 border dark:border-gray-600 rounded-lg focus:ring-2 focus:ring-blue-500 dark:bg-gray-700 dark:text-white"
                placeholder="Nombre del contacto"
              />
            </div>

            {/* Telefono y Email */}
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                  <Phone className="w-4 h-4 inline mr-1" />
                  Telefono
                </label>
                <input
                  type="tel"
                  inputMode="tel"
                  value={formData.telefono}
                  onChange={(e: ChangeEvent<HTMLInputElement>) => handleChange('telefono', e.target.value)}
                  className="w-full px-4 py-2 border dark:border-gray-600 rounded-lg focus:ring-2 focus:ring-blue-500 dark:bg-gray-700 dark:text-white"
                  placeholder="+54 11 1234-5678"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                  <Mail className="w-4 h-4 inline mr-1" />
                  Email
                </label>
                <input
                  type="email"
                  inputMode="email"
                  value={formData.email}
                  onChange={(e: ChangeEvent<HTMLInputElement>) => handleChange('email', e.target.value)}
                  className="w-full px-4 py-2 border dark:border-gray-600 rounded-lg focus:ring-2 focus:ring-blue-500 dark:bg-gray-700 dark:text-white"
                  placeholder="email@ejemplo.com"
                />
              </div>
            </div>

            {/* Direccion con Autocompletado */}
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                <MapPin className="w-4 h-4 inline mr-1" />
                Direccion
              </label>
              <AddressAutocomplete
                value={formData.direccion}
                onChange={(val: string) => handleChange('direccion', val)}
                onSelect={handleAddressSelect}
                placeholder="Buscar direccion del proveedor..."
                className="dark:bg-gray-700 dark:text-white dark:border-gray-600"
              />
              {formData.latitud && formData.longitud && (
                <div className="mt-2 flex items-center text-xs text-green-600 dark:text-green-400 bg-green-50 dark:bg-green-900/20 px-3 py-2 rounded-lg">
                  <CheckCircle className="w-4 h-4 mr-2" />
                  <span>Ubicacion capturada: {formData.latitud.toFixed(6)}, {formData.longitud.toFixed(6)}</span>
                </div>
              )}
            </div>

            {/* Zona */}
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                <MapPin className="w-4 h-4 inline mr-1" />
                Zona
              </label>
              <select
                value={formData.zona_id}
                onChange={(e: ChangeEvent<HTMLSelectElement>) => handleChange('zona_id', e.target.value)}
                className="w-full px-4 py-2 border dark:border-gray-600 rounded-lg focus:ring-2 focus:ring-blue-500 dark:bg-gray-700 dark:text-white"
              >
                <option value="">Sin zona asignada</option>
                {zonas?.map(z => (
                  <option key={z.id} value={String(z.id)}>{z.nombre}</option>
                ))}
              </select>
            </div>

            {/* Notas */}
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                <FileText className="w-4 h-4 inline mr-1" />
                Notas
              </label>
              <textarea
                value={formData.notas}
                onChange={(e: ChangeEvent<HTMLTextAreaElement>) => handleChange('notas', e.target.value)}
                rows={3}
                className="w-full px-4 py-2 border dark:border-gray-600 rounded-lg focus:ring-2 focus:ring-blue-500 dark:bg-gray-700 dark:text-white resize-none"
                placeholder="Observaciones adicionales..."
              />
            </div>

            {/* Error */}
            {error && (
              <div className="p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
                <p className="text-sm text-red-600 dark:text-red-400">{error}</p>
              </div>
            )}
          </form>

          {/* Footer */}
          <div className="flex gap-3 p-4 border-t dark:border-gray-700 shrink-0">
            <Button
              type="button"
              onClick={onClose}
              variant="secondary"
              size="md"
              className="flex-1"
            >
              Cancelar
            </Button>
            <Button
              onClick={(e: React.MouseEvent<HTMLButtonElement>) => handleSubmit(e as unknown as FormEvent<HTMLFormElement>)}
              disabled={guardando}
              variant="primary"
              size="md"
              className="flex-1"
            >
              {guardando ? (
                <>
                  <span className="animate-spin">...</span>
                  Guardando...
                </>
              ) : (
                <>
                  <Building2 className="w-4 h-4" />
                  {proveedor ? 'Actualizar' : 'Crear Proveedor'}
                </>
              )}
            </Button>
          </div>
        </div>
      </div>
    </EnCapa.Provider>
  );
}
