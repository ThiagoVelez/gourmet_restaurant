import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api';
import { AdminTopbar } from './AdminHome';
import { adminError } from './common';
import { PhotoField } from './PhotoField';

interface RestaurantInfo {
  name: string;
  nit: string;
  address: string;
  phone: string;
  footer: string;
  logoUrl: string | null;
}
type Fields = Omit<RestaurantInfo, 'logoUrl'>;

const FIELDS: { key: keyof Fields; label: string; max: number }[] = [
  { key: 'name', label: 'Nombre', max: 60 },
  { key: 'nit', label: 'NIT', max: 120 },
  { key: 'address', label: 'Dirección', max: 120 },
  { key: 'phone', label: 'Teléfono', max: 120 },
  { key: 'footer', label: 'Pie de recibo', max: 120 },
];

const RULE = '-'.repeat(42);

const textFields = (r: RestaurantInfo): Fields => ({
  name: r.name,
  nit: r.nit,
  address: r.address,
  phone: r.phone,
  footer: r.footer,
});

export function DatosRestaurante() {
  const [fields, setFields] = useState<Fields | null>(null);
  const [logoUrl, setLogoUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');

  const loadLogo = useCallback(() => {
    api<RestaurantInfo>('GET', '/api/restaurant').then((r) => setLogoUrl(r.logoUrl), () => {});
  }, []);
  useEffect(() => {
    api<RestaurantInfo>('GET', '/api/restaurant').then(
      (r) => {
        setFields(textFields(r));
        setLogoUrl(r.logoUrl);
      },
      (e) => setError(adminError(e)),
    );
  }, []);

  const save = async () => {
    if (!fields) return;
    setBusy(true);
    setError('');
    setInfo('');
    try {
      setFields(textFields(await api<RestaurantInfo>('PUT', '/api/restaurant', fields)));
      setInfo('Datos guardados');
    } catch (e) {
      setError(adminError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="screen admin-restaurant">
      <AdminTopbar title="Datos del restaurante" />
      {error && <div className="error" role="alert">{error}</div>}
      {fields && (
        <>
          {FIELDS.map((f) => (
            <label key={f.key} className="field">
              {f.label}
              <input
                maxLength={f.max}
                value={fields[f.key]}
                onChange={(e) => setFields({ ...fields, [f.key]: e.target.value })}
              />
            </label>
          ))}
          <PhotoField label="Logo" url={null} path="/api/restaurant/logo" field="logo" onUploaded={loadLogo} />
          {info && <div className="info">{info}</div>}
          <button type="button" className="btn primary" disabled={busy || !fields.name.trim()} onClick={() => void save()}>
            Guardar
          </button>

          <h2>Así se verá el recibo</h2>
          <section className="ticket-preview" aria-label="Vista previa del recibo">
            {logoUrl && <img className="ticket-logo" src={logoUrl} alt="Logo" />}
            <div className="ticket-center">
              <strong>{fields.name}</strong>
              {fields.nit && <div>NIT {fields.nit}</div>}
              {fields.address && <div>{fields.address}</div>}
              {fields.phone && <div>{fields.phone}</div>}
            </div>
            <div>{RULE}</div>
            <div className="muted">…</div>
            <div>{RULE}</div>
            {fields.footer && <div className="ticket-center">{fields.footer}</div>}
          </section>
        </>
      )}
    </div>
  );
}
