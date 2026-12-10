'use client';

import { useState, useTransition } from 'react';
import { alternarActivoArticulo } from '@/app/(app)/articulos/acciones';

/**
 * Da de baja un artículo o lo vuelve a poner en circulación.
 *
 * No borra nada: el artículo sigue existiendo con su historial de
 * ventas y de costos. Solo deja de aparecer en la caja, en el
 * catálogo y en las búsquedas de compras.
 */
export function BotonActivoArticulo({
  id,
  activo,
  nombre,
}: {
  id: string;
  activo: boolean;
  nombre: string;
}) {
  const [pendiente, startTransition] = useTransition();
  const [error, setError] = useState('');

  function alternar() {
    setError('');
    startTransition(async () => {
      try {
        await alternarActivoArticulo(id, !activo);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'No se pudo cambiar');
      }
    });
  }

  return (
    <>
      <button
        onClick={alternar}
        disabled={pendiente}
        title={
          activo
            ? `Dar de baja ${nombre}: deja de aparecer en la caja, no se borra`
            : `Volver a poner ${nombre} en circulación`
        }
        className={`text-xs whitespace-nowrap disabled:opacity-40 ${
          activo
            ? 'text-verde-claro hover:text-rojo-plomo'
            : 'text-verde-claro hover:text-verde-esmalte'
        }`}
      >
        {pendiente ? '…' : activo ? 'Dar de baja' : 'Reactivar'}
      </button>

      {error && <div className="text-xs text-rojo-plomo mt-0.5">{error}</div>}
    </>
  );
}
