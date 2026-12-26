import { redirect } from 'next/navigation';
import { getSesion } from '@/lib/sesion';
import { fechaHoyArgentina } from '@/lib/rangos-fecha';
import { cajasAbiertasDetalle } from './acciones';
import { TablaCajasAbiertas } from '@/components/admin/TablaCajasAbiertas';

export const dynamic = 'force-dynamic';

export default async function CajasAbiertasPage() {
  const sesion = await getSesion();
  if (!['admin', 'gerente'].includes(sesion.rol)) redirect('/caja');

  const todasLasAbiertas = await cajasAbiertasDetalle();

  /*
   * Hora argentina, no UTC. Vercel corre en UTC: con toISOString(),
   * de las 21:00 en adelante "hoy" era el día siguiente y las cajas
   * abiertas de la tarde caían en la sección roja de sin cerrar,
   * como si tuvieran un día de atraso.
   */
  const hoy = fechaHoyArgentina();
  const cajasHoy = todasLasAbiertas.filter((c) => c.fecha >= hoy);
  const cajasSinCerrar = todasLasAbiertas.filter((c) => c.fecha < hoy);

  return (
    <div className="space-y-8">
      {/* Sección: Cajas sin cerrar de días anteriores */}
      {cajasSinCerrar.length > 0 && (
        <div className="space-y-5">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-ambar-dial">
              Cajas sin cerrar
            </h1>
            <p className="text-sm text-verde-claro mt-0.5">
              {cajasSinCerrar.length === 1
                ? '1 caja de un día anterior nunca fue cerrada'
                : `${cajasSinCerrar.length} cajas de días anteriores nunca fueron cerradas`}
            </p>
          </div>

          <div className="bg-red-50 border-l-4 border-red-400 rounded-r px-4 py-3">
            <p className="text-sm font-medium text-red-800">
              Estas cajas corresponden a días anteriores y nunca fueron cerradas por su operador.
            </p>
            <p className="text-xs text-red-700 mt-1">
              Cerrándolas desde acá se regulariza el sistema. El efectivo quedará registrado
              con el saldo calculado, sin diferencia declarada.
            </p>
          </div>

          <TablaCajasAbiertas cajas={cajasSinCerrar} />
        </div>
      )}

      {/* Sección: Cajas abiertas de hoy */}
      <div className="space-y-5">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Cajas abiertas hoy</h1>
          <p className="text-sm text-verde-claro mt-0.5">
            {cajasHoy.length === 0
              ? 'No hay ninguna caja abierta hoy'
              : `${cajasHoy.length} ${cajasHoy.length === 1 ? 'caja abierta' : 'cajas abiertas'}`}
          </p>
        </div>

        {cajasHoy.length > 0 && (
          <div className="bg-amber-50 border-l-4 border-amber-400 rounded-r px-4 py-3">
            <p className="text-sm">
              Cerrar desde acá es una <strong>regularización</strong>: la caja
              queda cerrada con el efectivo que el sistema calculó, sin
              diferencia.
            </p>
            <p className="text-xs text-neutral-600 mt-1">
              Usalo solo cuando la persona ya no puede cerrarla ella misma. Un
              cierre hecho por el propio vendedor, contando la plata, es el que
              sirve para detectar faltantes.
            </p>
          </div>
        )}

        <TablaCajasAbiertas cajas={cajasHoy} />
      </div>
    </div>
  );
}
