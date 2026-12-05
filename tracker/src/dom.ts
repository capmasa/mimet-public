import { EVENT_PATH_MAX_CHARS } from '@repo/shared/constants';
import { maskPii } from '@repo/shared/mask';

/** 空白正規化 → マスク（規則は packages/shared/src/mask.ts）→ n文字に切り詰め。 */
export const mask = (s: string | null | undefined, n: number): string =>
  maskPii((s || '').replace(/\s+/g, ' ').trim()).slice(0, n);

export const HS = 'h1,h2,h3';
export const now = Date.now;
export const d = document;
export const w = window;
export const loc = location;
/** grep の手がかりになる属性。フォーム内の項目名に隠されないよう id も属性で読む。 */
export const hint = (el: Element) => el.getAttribute('data-testid') || el.getAttribute('id') || el.getAttribute('aria-label');
export const here = () => loc.pathname.slice(0, EVENT_PATH_MAX_CHARS);
/** 検証エラーの種別（valueMissing など）。validationMessage は入力値を含むことがあるため読まない。 */
export const why = (el: { validity: ValidityState }): string => {
  let r = 'invalid';
  for (const k in el.validity) if (k != 'valid' && el.validity[k as keyof ValidityState]) r = k;
  return r;
};
/** 表示中のタブか。 */
export const shown = () => d.visibilityState != 'hidden';

/** n文字に切る。割れた文字と末尾の空白を残さない。 */
export const cut = (s: string, n: number) => s.slice(0, n).replace(/[\uD800-\uDBFF]$/, '').trim();

/** サーバー（sanitize.ts）と同じく、不可視文字をマスクの前に除く。後だと不可視文字を挟んだメールが素通りする。 */
export const clean = (s: string | null | undefined, n: number): string =>
  cut(mask((s || '').replace(/(?![\t-\r])[\p{Cc}\p{Cf}\p{Cs}\p{DI}\u2800]/gu, ''), n), n);

/** JSON にしたときの UTF-8 バイト数。 */
export const bytes = (v: unknown): number => new TextEncoder().encode(JSON.stringify(v)).length;
