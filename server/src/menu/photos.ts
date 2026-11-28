import { mkdir, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { AppError } from '../http/errors';

export type PhotoKind = 'category' | 'product';

const SIZES: Record<PhotoKind, number> = { category: 200, product: 600 };

export function photoFileName(kind: PhotoKind, id: number): string {
  return kind === 'category' ? `cat-${id}.webp` : `${id}.webp`;
}

/** Decodes the upload with sharp (any decode error -> IMAGEN_INVALIDA) and stores it as WebP. */
export async function savePhoto(photosDir: string, kind: PhotoKind, id: number, input: Buffer): Promise<string> {
  const size = SIZES[kind];
  let out: Buffer;
  try {
    out = await sharp(input)
      .rotate()
      .resize(size, size, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer();
  } catch {
    throw new AppError(400, 'IMAGEN_INVALIDA');
  }
  await mkdir(photosDir, { recursive: true });
  const name = photoFileName(kind, id);
  await sharp(out).toFile(join(photosDir, name));
  return name;
}

export async function removePhoto(photosDir: string, name: string | null): Promise<void> {
  if (!name || !photosDir) return;
  await unlink(join(photosDir, name)).catch(() => undefined);
}

export async function photoUrl(photosDir: string, name: string | null): Promise<string | null> {
  if (!name || !photosDir) return null;
  try {
    const s = await stat(join(photosDir, name));
    return `/photos/${name}?v=${Math.floor(s.mtimeMs)}`;
  } catch {
    return null;
  }
}
