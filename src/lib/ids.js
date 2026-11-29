import { ulid } from 'ulid';

/** New ULID public id (26 chars, sortable, non-enumerable). */
export const newPublicId = () => ulid();

/** URL slug from free text. */
export function slugify(text, max = 60) {
  return (
    String(text)
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/['’]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, max)
      .replace(/-+$/g, '') || 'workspace'
  );
}
