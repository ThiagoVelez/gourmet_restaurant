import sharp from 'sharp';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Db } from '../db/db';
import { AppError } from '../http/errors';
import { CMD, encode } from '../printing/escpos';

export interface RestaurantInfo {
  name: string;
  nit: string;
  address: string;
  phone: string;
  footer: string;
  logoUrl: string | null;
}

const DEFAULTS = {
  name: 'Mi Restaurante',
  nit: '',
  address: '',
  phone: '',
  footer: '¡Gracias por su visita!',
};
type TextKey = keyof typeof DEFAULTS;
const TEXT_KEYS = Object.keys(DEFAULTS) as TextKey[];

function readSetting(db: Db, key: string): string | null {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row ? row.value : null;
}

function writeSetting(db: Db, key: string, value: string): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
    key,
    value,
  );
}

export function getRestaurantInfo(db: Db): RestaurantInfo {
  const info: RestaurantInfo = { ...DEFAULTS, logoUrl: null };
  for (const k of TEXT_KEYS) {
    const v = readSetting(db, k);
    if (v !== null) info[k] = v;
  }
  const version = readSetting(db, 'logo_version');
  if (version !== null) info.logoUrl = `/photos/logo.png?v=${version}`;
  return info;
}

export function updateRestaurantInfo(db: Db, body: Record<string, unknown>): RestaurantInfo {
  const updates: [TextKey, string][] = [];
  for (const k of TEXT_KEYS) {
    const v = body[k];
    if (v === undefined) continue;
    if (typeof v !== 'string') throw new AppError(400, 'DATOS_INVALIDOS');
    const t = v.trim();
    const max = k === 'name' ? 60 : 120;
    if (t.length > max || (k === 'name' && t.length === 0)) throw new AppError(400, 'DATOS_INVALIDOS');
    updates.push([k, t]);
  }
  db.transaction(() => {
    for (const [k, v] of updates) writeSetting(db, k, v);
  })();
  return getRestaurantInfo(db);
}

/** ESC/POS raster image (GS v 0, normal density) from a decoded grayscale bitmap. */
export function packRaster(gray: Buffer, width: number, height: number): Buffer {
  const bytesPerRow = width / 8;
  const data = Buffer.alloc(bytesPerRow * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (gray[y * width + x] < 128) data[y * bytesPerRow + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  const head = Buffer.from([0x1d, 0x76, 0x30, 0x00, bytesPerRow & 0xff, bytesPerRow >> 8, height & 0xff, height >> 8]);
  return Buffer.concat([head, data]);
}

/** Stores the display logo (`logo.png`) and the print-ready raster in settings. */
export async function saveLogo(db: Db, photosDir: string, input: Buffer): Promise<RestaurantInfo> {
  let display: Buffer;
  let raster: Buffer;
  try {
    const base = () => sharp(input).rotate().flatten({ background: '#ffffff' });
    const meta = await base().metadata();
    const w = Math.min(384, meta.width ?? 0) & ~7;
    if (w < 8) throw new Error('too small');
    const { data, info } = await base()
      .resize({ width: w })
      .grayscale()
      .raw()
      .toBuffer({ resolveWithObject: true });
    if (info.height < 1 || info.height > 65535) throw new Error('bad height');
    raster = packRaster(data, info.width, info.height);
    display = await sharp(input).rotate().resize(512, 512, { fit: 'inside', withoutEnlargement: true }).png().toBuffer();
  } catch {
    throw new AppError(400, 'IMAGEN_INVALIDA');
  }
  await mkdir(photosDir, { recursive: true });
  await sharp(display).toFile(join(photosDir, 'logo.png'));
  db.transaction(() => {
    writeSetting(db, 'logo_print', raster.toString('base64'));
    writeSetting(db, 'logo_version', String(Date.now()));
  })();
  return getRestaurantInfo(db);
}

/** Header printed at the top of prebill, receipt and shift summary tickets. */
export function ticketHeader(db: Db): Buffer {
  const info = getRestaurantInfo(db);
  const parts: Buffer[] = [CMD.alignCenter];
  const logo = readSetting(db, 'logo_print');
  if (logo) parts.push(Buffer.from(logo, 'base64'), encode('\n'));
  parts.push(CMD.boldOn, encode(info.name + '\n'), CMD.boldOff);
  if (info.nit) parts.push(encode(`NIT ${info.nit}\n`));
  if (info.address) parts.push(encode(info.address + '\n'));
  if (info.phone) parts.push(encode(info.phone + '\n'));
  parts.push(CMD.alignLeft);
  return Buffer.concat(parts);
}
