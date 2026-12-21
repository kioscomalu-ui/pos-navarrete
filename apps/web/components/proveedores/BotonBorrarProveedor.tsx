'use client';

import { useState, useTransition } from 'react';
import { eliminarProveedor } from '@/app/(app)/proveedores/acciones';

/**
 * Borra un proveedor que no tiene ningún movimiento.
 *
 * Solo se muestra cuando el servidor dijo que ese proveedor se puede
 * borrar, pero la condición se vuelve a controlar al ejecutar: entre
 * que se pintó la página y el clic puede haber entrado una compra.
 *
 * Pide confirmación en el mismo lugar, sin ventana del navegador:
 * un confirm() bloquea la pestaña y en los equipos del mostrador
 * eso trae más problemas que los que resuelve.
 */
export function BotonBorrarProveedor({
  id,
  nombre,
}: {
  id: string;
  nombre: string;
}) {
  const [confirmando, setConfirmando] = useState(false);
  const [pendiente, startTransition] = useTransition();
  const [error, setError] = useState('');

  function borrar() {
    setError('');
    startTransition(async () => {
      try {
        await eliminarProveedor(id);
      } catch (e) {
        setConfirmando(false);
        setError(e instanceof Error ? e.message : 'No se pudo borrar');
      }
    });
  }

  if (!confirmando) {
    return (
      <>
        <button
          onClick={() => {
            setError('');
            setConfirmando(true);
          }}
          title={`Borrar ${nombre}. No tiene artículos, compras ni pagos.`}
          className="text-xs text-verde-claro hover:text-rojo-plomo"
        >
          Borrar
        </button>

        {error && (
          <span className="text-xs text-rojo-plomo basis-full">{error}</span>
        )}
      </>
    );
  }

  return (
    <span className="text-xs flex items-center gap-2">
      <span className="text-verde-claro">¿Borrar {nombre}?</span>
      <button
        onClick={borrar}
        disabled={pendiente}
        className="text-rojo-plomo font-medium hover:underline disabled:opacity-40"
      >
        {pendiente ? 'Borrando…' : 'Sí, borrar'}
      </button>
      <button
        onClick={() => setConfirmando(false)}
        disabled={pendiente}
        className="text-verde-claro hover:text-verde-esmalte disabled:opacity-40"
      >
        No
      </button>
    </span>
  );
}
