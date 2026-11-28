import { useState } from 'react';
import { adminError, upload } from './common';

/** Camera/gallery picker that uploads right away; the preview comes from the refetched `url`. */
export function PhotoField({
  label,
  url,
  path,
  field,
  onUploaded,
}: {
  label: string;
  url: string | null;
  path: string;
  field: string;
  onUploaded: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const send = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError('');
    try {
      await upload(path, field, file);
      onUploaded();
    } catch (e) {
      setError(adminError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="photo-field">
      {url && <img className="photo-preview" src={url} alt={`${label} actual`} />}
      <label className="field">
        {label}
        <input
          type="file"
          accept="image/*"
          capture="environment"
          disabled={busy}
          onChange={(e) => {
            void send(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
      </label>
      {busy && <p className="muted">Subiendo imagen…</p>}
      {error && <div className="error" role="alert">{error}</div>}
    </div>
  );
}
