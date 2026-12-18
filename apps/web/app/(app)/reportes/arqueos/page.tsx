import Link from 'next/link';
import { createClient } from '@/lib/supabase-server';
import { getSesion } from '@/lib/sesion';
import { resolverRango } from '@/lib/rangos-fecha';
import { SelectorRango } from '@/components/reportes/SelectorRango';
import { formatearPrecio } from '@pos/shared/constants/empresa';

const ZONA = 'America/Argentina/Buenos_Aires';

interface FilaArqueo {
  caja_id: string;
  fecha: string;
  vendedor: string;
  estado: string;
  efectivo_inicial: number;
  total_ventas: number;
  efectivo_final: number;
  diferencia: number;
  notas: string | null;
  cerrada_el: string | null;
  /** Entró al reporte por su fecha de cierre, no por la de apertura */
  fuera_del_rango: boolean;
  /** La cerró un administrador sin que nadie contara la plata */
  cierre_administrativo: boolean;
}

/** Fecha y hora de cierre en hora argentina. Vercel corre en UTC. */
function cierreLegible(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('es-AR', {
    timeZone: ZONA,
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function diaLegible(fecha: string): string {
  return new Date(fecha + 'T12:00').toLocaleDateString('es-AR', {
    day: '2-digit',
    month: '2-digit',
  });
}

export default async function ReporteArqueos({
  searchParams,
}: {
  searchParams: Promise<{ rango?: string; desde?: string; hasta?: string; vendedor?: string }>;
}) {
  const sp = await searchParams;
  const rango = resolverRango(sp.rango, sp.desde, sp.hasta);
  const sesion = await getSesion();
  const supabase = await createClient();

  const { data } = await supabase.rpc('reporte_arqueos', {
    p_desde: rango.desde,
    p_hasta: rango.hasta,
    p_sucursal_id: sesion.rol === 'admin' ? null : sesion.sucursalId,
  });

  const todas = (data ?? []) as FilaArqueo[];

  /*
   * Las cajas que se abrieron antes del período pero se cerraron
   * adentro van aparte. Si entraran a la tabla, sus ventas —que son
   * de otro mes— se sumarían a los totales de éste y el reporte
   * dejaría de cuadrar contra las ventas del período.
   */
  const delPeriodo = todas.filter((f) => !f.fuera_del_rango);
  const cerradasDeOtroPeriodo = todas.filter((f) => f.fuera_del_rango);

  const vendedores = [...new Set(delPeriodo.map((f) => f.vendedor))].sort();

  const vendedorSeleccionado = sp.vendedor ?? '';
  const filas = vendedorSeleccionado
    ? delPeriodo.filter((f) => f.vendedor === vendedorSeleccionado)
    : [...delPeriodo].sort((a, b) => {
        const porVendedor = a.vendedor.localeCompare(b.vendedor, 'es');
        return porVendedor !== 0 ? porVendedor : b.fecha.localeCompare(a.fecha);
      });

  /*
   * Las cerradas por administrador no entran en las cuentas de
   * diferencias. Su diferencia es cero porque nadie contó la plata,
   * no porque haya cuadrado, y mezclarlas haría pasar por cuadrado
   * lo que en realidad nunca se arqueó.
   */
  const arqueadas = filas.filter((f) => !f.cierre_administrativo);
  const sinArqueo = filas.filter((f) => f.cierre_administrativo);

  const conDiferencia = arqueadas.filter((f) => Math.abs(Number(f.diferencia ?? 0)) > 0);
  const sumaDiferencias = arqueadas.reduce((a, f) => a + Number(f.diferencia ?? 0), 0);

  function urlConVendedor(v: string): string {
    const params = new URLSearchParams();
    if (sp.rango) params.set('rango', sp.rango);
    if (sp.desde) params.set('desde', sp.desde);
    if (sp.hasta) params.set('hasta', sp.hasta);
    if (v) params.set('vendedor', v);
    const qs = params.toString();
    return qs ? `/reportes/arqueos?${qs}` : '/reportes/arqueos';
  }

  /** El período donde sí vive esa caja: su propio día de apertura */
  function urlDelDia(fecha: string): string {
    return `/reportes/arqueos?desde=${fecha}&hasta=${fecha}`;
  }

  return (
    <div className="space-y-6">
      <SelectorRango />

      {cerradasDeOtroPeriodo.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded p-4">
          <p className="text-sm font-medium text-amber-900">
            {cerradasDeOtroPeriodo.length === 1
              ? 'Una caja de otro período se cerró dentro de este rango'
              : `${cerradasDeOtroPeriodo.length} cajas de otros períodos se cerraron dentro de este rango`}
          </p>
          <p className="text-xs text-amber-800 mt-1">
            No están en la tabla de abajo porque sus ventas son de otro día y
            desvirtuarían los totales del período.
          </p>
          <ul className="mt-3 space-y-1.5">
            {cerradasDeOtroPeriodo.map((f) => (
              <li key={f.caja_id} className="text-sm text-amber-900">
                <Link
                  href={urlDelDia(f.fecha)}
                  className="underline underline-offset-2 hover:no-underline"
                >
                  {f.vendedor} · abierta el {diaLegible(f.fecha)}
                </Link>
                <span className="text-xs text-amber-700">
                  {' '}
                  · cerrada el {cierreLegible(f.cerrada_el)} ·{' '}
                  {formatearPrecio(Number(f.total_ventas ?? 0))} vendidos
                  {f.cierre_administrativo && ' · sin arqueo'}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {vendedores.length > 1 && (
        <div className="flex items-center gap-2 flex-wrap">
          <Link
            href={urlConVendedor('')}
            className={`px-3 py-1.5 text-xs rounded-full ${
              !vendedorSeleccionado
                ? 'bg-verde-esmalte text-white'
                : 'bg-mostrador ring-1 ring-tiza/60 text-verde-claro'
            }`}
          >
            Todos
          </Link>
          {vendedores.map((v) => (
            <Link
              key={v}
              href={urlConVendedor(v)}
              className={`px-3 py-1.5 text-xs rounded-full ${
                vendedorSeleccionado === v
                  ? 'bg-verde-esmalte text-white'
                  : 'bg-mostrador ring-1 ring-tiza/60 text-verde-claro'
              }`}
            >
              {v}
            </Link>
          ))}
        </div>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <Tarjeta etiqueta="Cierres" valor={String(filas.length)} />
        <Tarjeta etiqueta="Con diferencia" valor={String(conDiferencia.length)} />
        <Tarjeta
          etiqueta="Diferencia acumulada"
          valor={formatearPrecio(sumaDiferencias)}
          alerta={Math.abs(sumaDiferencias) > 0}
        />
        <Tarjeta
          etiqueta="Sin arqueo"
          valor={String(sinArqueo.length)}
          alerta={sinArqueo.length > 0}
        />
      </div>

      <div className="bg-white border border-neutral-200 rounded overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm min-w-[46rem]">
            <thead className="bg-neutral-50 text-neutral-500 text-xs uppercase tracking-wide">
              <tr>
                <th className="text-left font-medium px-4 py-2.5">Fecha</th>
                <th className="text-left font-medium px-4 py-2.5">Vendedor</th>
                <th className="text-right font-medium px-4 py-2.5">Inicial</th>
                <th className="text-right font-medium px-4 py-2.5">Ventas</th>
                <th className="text-right font-medium px-4 py-2.5">Contado</th>
                <th className="text-right font-medium px-4 py-2.5">Neto a rendir</th>
                <th className="text-right font-medium px-4 py-2.5">Diferencia</th>
                <th className="text-left font-medium px-4 py-2.5">Cerrada</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {filas.map((f) => {
                const dif = Number(f.diferencia ?? 0);

                const neto =
                  f.efectivo_final != null
                    ? Number(f.efectivo_final) - Number(f.efectivo_inicial)
                    : null;

                /* Se cerró un día distinto del que se abrió */
                const cierreTardio =
                  f.cerrada_el != null &&
                  new Date(f.cerrada_el).toLocaleDateString('en-CA', { timeZone: ZONA }) !==
                    f.fecha;

                const noArqueada = f.cierre_administrativo;

                return (
                  <tr
                    key={f.caja_id}
                    className={
                      noArqueada
                        ? 'bg-amber-50/60 hover:bg-amber-50'
                        : 'hover:bg-neutral-50'
                    }
                  >
                    <td className="px-4 py-2.5">
                      {diaLegible(f.fecha)}
                      {f.estado === 'abierta' && (
                        <span className="ml-2 text-xs text-amber-600">abierta</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5">
                      {f.vendedor}
                      {f.notas && (
                        <p className="text-xs text-neutral-500 mt-0.5">{f.notas}</p>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-neutral-500">
                      {formatearPrecio(Number(f.efectivo_inicial))}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-neutral-500">
                      {f.total_ventas != null
                        ? formatearPrecio(Number(f.total_ventas))
                        : '—'}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono">
                      {f.efectivo_final != null
                        ? formatearPrecio(Number(f.efectivo_final))
                        : '—'}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono font-semibold">
                      {neto != null ? formatearPrecio(neto) : '—'}
                    </td>
                    {/*
                      En un cierre administrativo el cero no significa
                      que haya cuadrado: significa que nadie contó. Si
                      se muestra como $0,00 se lee como caja cuadrada.
                    */}
                    <td
                      className={`px-4 py-2.5 text-right font-medium ${
                        noArqueada
                          ? 'text-amber-700'
                          : `font-mono ${
                              dif === 0
                                ? 'text-neutral-400'
                                : dif > 0
                                  ? 'text-blue-700'
                                  : 'text-red-700'
                            }`
                      }`}
                    >
                      {noArqueada ? (
                        <span className="text-xs whitespace-nowrap">sin arqueo</span>
                      ) : f.diferencia != null ? (
                        `${dif > 0 ? '+' : ''}${formatearPrecio(dif)}`
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-xs text-neutral-500 whitespace-nowrap">
                      {cierreLegible(f.cerrada_el)}
                      {cierreTardio && (
                        <span className="block text-amber-600">fuera de fecha</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {filas.length === 0 && (
          <p className="px-4 py-12 text-center text-sm text-neutral-400">
            No hay cierres de caja en este período
          </p>
        )}
      </div>
    </div>
  );
}

function Tarjeta({
  etiqueta,
  valor,
  alerta,
}: {
  etiqueta: string;
  valor: string;
  alerta?: boolean;
}) {
  return (
    <div className="bg-white border border-neutral-200 rounded p-4">
      <div className="text-xs text-neutral-500">{etiqueta}</div>
      <div className={`font-mono mt-1 text-lg ${alerta ? 'text-amber-700' : ''}`}>
        {valor}
      </div>
    </div>
  );
}
