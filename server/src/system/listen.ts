export class PortInUseError extends Error {
  constructor(public readonly port: number) {
    super(
      `El puerto ${port} ya está en uso. ¿Hay otro servidor del restaurante abierto? ` +
        'Ciérrelo (cierre la ventana de "npm start") y vuelva a intentar.',
    );
    this.name = 'PortInUseError';
  }
}

/**
 * Listen on PORT if set; otherwise on 80, falling back to 8080 only when 80 needs privileges (EACCES).
 * A busy port is never "fixed" by moving to another one: that would allow two servers on one database.
 */
export async function listenWithFallback(
  listen: (port: number) => Promise<void>,
  env: { PORT?: string } = process.env,
  warn: (msg: string) => void = () => {},
): Promise<number> {
  const explicit = env.PORT !== undefined && env.PORT !== '';
  const wanted = explicit ? Number(env.PORT) : 80;
  const attempt = async (port: number) => {
    try {
      await listen(port);
      return port;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EADDRINUSE') throw new PortInUseError(port);
      throw e;
    }
  };
  if (explicit) return attempt(wanted);
  try {
    return await attempt(80);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EACCES') throw e;
    warn('No se pudo usar el puerto 80 (sin permiso); usando 8080.');
    return attempt(8080);
  }
}
