'use client';

import { useState } from 'react';
import Link from 'next/link';
import { supabase } from '@/lib/supabase';

export default function RecuperarPassword() {
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [enviado, setEnviado] = useState(false);
  const [cargando, setCargando] = useState(false);

  async function enviar() {
    setCargando(true);
    setError('');

    const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
      redirectTo: `${window.location.origin}/restablecer`,
    });

    setCargando(false);

    // Si el email no existe, Supabase no devuelve error: así nadie puede
    // averiguar qué emails están registrados. Solo mostramos errores reales
    // (límite de envíos, problemas de red).
    if (error) {
      setError(
        error.status === 429
          ? 'Pediste demasiados correos seguidos. Esperá unos minutos y probá de nuevo.'
          : 'No se pudo enviar el correo. Probá de nuevo en un rato.',
      );
      return;
    }

    setEnviado(true);
  }

  return (
    <main className="min-h-screen flex items-center justify-center bg-neutral-100">
      <div className="w-full max-w-sm bg-white p-8 rounded-lg shadow-sm">
        <h1 className="text-xl font-semibold tracking-tight mb-1">
          Recuperar contraseña
        </h1>

        {enviado ? (
          <div className="space-y-4 mt-4">
            <p className="text-sm text-neutral-700">
              Si <strong>{email}</strong> está registrado, te mandamos un correo con un
              enlace para elegir una contraseña nueva.
            </p>
            <p className="text-xs text-neutral-500">
              Revisá también la carpeta de spam. Abrí el enlace desde el mismo
              dispositivo y navegador donde lo pediste.
            </p>
            <Link
              href="/login"
              className="block text-center text-sm text-neutral-600 hover:text-neutral-900"
            >
              Volver a ingresar
            </Link>
          </div>
        ) : (
          <>
            <p className="text-sm text-neutral-500 mb-6">
              Escribí tu email y te enviamos un enlace para crear una contraseña nueva.
            </p>

            <div className="space-y-3">
              <input
                type="email"
                placeholder="Email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && email && enviar()}
                autoComplete="username"
                className="w-full px-3 py-2 border border-neutral-300 rounded focus:outline-none focus:border-neutral-900"
              />

              {error && <p className="text-sm text-red-600">{error}</p>}

              <button
                onClick={enviar}
                disabled={cargando || !email}
                className="w-full py-2 bg-neutral-900 text-white rounded font-medium disabled:opacity-40"
              >
                {cargando ? 'Enviando…' : 'Enviarme el enlace'}
              </button>

              <Link
                href="/login"
                className="block text-center text-sm text-neutral-600 hover:text-neutral-900"
              >
                Volver
              </Link>
            </div>
          </>
        )}
      </div>
    </main>
  );
}
