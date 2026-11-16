import type { PrinterTarget, Role, TableKind, TaxKind } from '@resto/shared';
import { api, ApiError, NetworkError } from '../../api';

/** Sends one file as multipart `field` (photos, logo) with the session token. */
export function upload<T>(path: string, field: string, file: File): Promise<T> {
  const form = new FormData();
  form.append(field, file);
  return api<T>('POST', path, form);
}

const MESSAGES: Record<string, string> = {
  NOMBRE_INVALIDO: 'Escribe un nombre',
  PRECIO_INVALIDO: 'Precio inválido',
  DATOS_INVALIDOS: 'Revisa los datos',
  CODIGO_REPETIDO: 'Ya existe un producto con ese código',
  CATEGORIA_CON_PRODUCTOS: 'La categoría tiene productos: muévelos o elimínalos primero',
  PRODUCTO_EN_USO: 'El producto ya se vendió: márcalo como no disponible en lugar de eliminarlo',
  IMAGEN_INVALIDA: 'La imagen no es válida',
  MESA_CON_CUENTA: 'La mesa tiene una cuenta abierta',
  MESA_NO_ENCONTRADA: 'La mesa ya no existe',
  IMPRESORA_INVALIDA: 'Revisa la dirección IP y el puerto',
  PIN_INVALIDO: 'PIN inválido',
  USUARIO_EXISTE: 'Ese usuario ya existe',
  USUARIO_NO_ENCONTRADO: 'El usuario ya no existe',
  SIN_PERMISO: 'Solo el dueño puede hacer esto',
  ROL_INVALIDO: 'Rol inválido',
  TURNO_ABIERTO: 'Ya hay un turno abierto',
  TURNO_CERRADO: 'No hay turno abierto',
};

/** Spanish message for an API error code. */
export function errorText(code: string): string {
  return MESSAGES[code] ?? `Error: ${code}`;
}

/** Spanish message for whatever a request threw. */
export function adminError(err: unknown): string {
  if (err instanceof NetworkError) return 'Sin conexión con el servidor';
  if (err instanceof ApiError) return errorText(err.code);
  return 'Error inesperado';
}

export const TAX_LABELS: Record<TaxKind, string> = {
  impoconsumo: 'Impoconsumo 8 %',
  iva: 'IVA 19 %',
  exento: 'Exento',
};

export const TARGET_LABELS: Record<PrinterTarget, string> = {
  cocina: 'Cocina',
  bar: 'Bar / Caja',
};

export const KIND_LABELS: Record<TableKind, string> = {
  normal: 'Normal',
  domicilio_por_pagar: 'Domicilio por pagar',
  consumo_personal: 'Consumo personal',
};

export const ROLE_LABELS: Record<Role, string> = {
  dueno: 'Dueño',
  admin: 'Administrador / Cajero',
  mesero: 'Mesero',
};
