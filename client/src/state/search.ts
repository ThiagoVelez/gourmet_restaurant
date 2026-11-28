import type { Category, Modifier, PrinterTarget, Product } from '@resto/shared';

export type MenuProduct = Product & { effectiveTarget: PrinterTarget };
export interface Menu {
  categories: Category[];
  products: MenuProduct[];
  modifiers: Modifier[];
}

/** Lowercase without accents, so "Piña" matches "pina". */
export function normalizeText(s: string): string {
  return s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

/**
 * Every query word must be a substring of "code name categoryName".
 * Ranking: exact code, then name starting with the first word, then alphabetical.
 */
export function searchProducts(menu: Menu, query: string): MenuProduct[] {
  const q = normalizeText(query.trim());
  const words = q.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const catName = new Map(menu.categories.map((c) => [c.id, c.name]));
  const rank = (p: MenuProduct): number => {
    if (p.code && normalizeText(p.code) === q) return 0;
    if (normalizeText(p.name).startsWith(words[0])) return 1;
    return 2;
  };
  return menu.products
    .filter((p) => {
      const hay = normalizeText(`${p.code ?? ''} ${p.name} ${catName.get(p.categoryId) ?? ''}`);
      return words.every((w) => hay.includes(w));
    })
    .map((p) => ({ p, r: rank(p) }))
    .sort((a, b) => a.r - b.r || a.p.name.localeCompare(b.p.name, 'es'))
    .map((x) => x.p);
}
