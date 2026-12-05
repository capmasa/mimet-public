/*
 * Content Map の抽出（/v2/tracker.js だけに入る。docs/SPEC-tracker-v1.1.md §4）。
 *
 * 監査ポイント:
 *   - 入力欄・contenteditable・非表示・[data-mt-ignore]・カード番号欄を含むフォームは要素ごと読まない（EX / bad）。
 *   - data-content="public" 以外では、[data-mt-content=allow] の中だけを読む。それ以外は block_id と長さだけ。
 *   - すべての文言は「不可視文字の除去 → 空白正規化 → マスク → 切り詰め」の後にハッシュ・送信する。
 *   - サーバーが need で求めた版だけを text/plain で送る。
 *   - ブラウザの自動翻訳中（translated-ltr/rtl か、読み込み時から lang が変わった）は、版を作らず文言も送らない。
 *     送ると翻訳後の文言が原文の版として残り、grep の手がかりと版の重複排除を壊す。行動イベント自体は止めない。
 */
import type { ContentMapBlock } from '@repo/shared';
import {
  CLICK_TXT_MAX_CHARS,
  CONTENT_MAP_BODY_MAX_CHARS,
  CONTENT_MAP_CTA_MAX_CHARS,
  CONTENT_MAP_CTA_MAX_ITEMS,
  CONTENT_MAP_HEADING_MAX_CHARS,
  CONTENT_MAP_MAX_BLOCKS_BYTES,
  MAX_MAPS_PER_BATCH,
} from '@repo/shared/constants';
import { mapHash, structureHash } from '@repo/shared/content-hash';
import { bytes, clean, cut, d, here, hint, HS } from './dom';

const EX =
  'input,textarea,select,option,[contenteditable],[role=textbox],script,style,noscript,template,iframe,svg,canvas,[hidden],[aria-hidden=true],[data-mt-ignore]';
export const IGN = '[data-mt-ignore]';
const ALLOW = '[data-mt-content=allow]';

/** data-content。public = すべて、off = 何も読まない、それ以外 = [data-mt-content=allow] の中だけ */
let mode: string | null;
/** 読み込み時の lang（正規化済み） */
let lang0: string;
const lang = () => (d.documentElement.lang || '').trim().toLowerCase();
export const setMode = (m: string | null) => {
  mode = m;
  lang0 = lang();
};

/** ブラウザの自動翻訳が掛かっているか（Chrome は html に translated-ltr / -rtl を付け、lang を訳先に書き換える）。 */
export const translated = (): boolean => {
  const c = d.documentElement.classList;
  return c.contains('translated-ltr') || c.contains('translated-rtl') || lang() != lang0;
};
/** map_hash → 送信する内容。サーバーに確認した版は 0 にして、二度と尋ねない */
export const maps: Record<string, object | 0> = {};

const bad = (el: Element): boolean => {
  const s = getComputedStyle(el);
  return (
    el.matches(EX) ||
    /none|hidden/.test(s.display + s.visibility) ||
    (el.tagName == 'FORM' && !!el.querySelector('[autocomplete*="cc-" i]'))
  );
};

const allowed = (el: Element) => mode != 'off' && !translated() && (mode == 'public' || el.closest(ALLOW));

/** [送ってよい文言, 除外要素以外の全文言（長さと見出しのハッシュにだけ使う）]。 */
export const read = (roots: Element[], range?: Range): [string, string] => {
  let t = '';
  let all = '';
  const walk = (el: Node, ok: unknown) => {
    if (el.nodeType == 3) {
      let s = el.nodeValue!;
      if (range) {
        if (!range.intersectsNode(el)) return;
        s = s.slice(el == range.startContainer ? range.startOffset : 0, el == range.endContainer ? range.endOffset : s.length);
      }
      all += s;
      if (ok) t += s;
    } else if (el.nodeType == 1 && !bad(el as Element)) {
      ok = ok || (mode != 'off' && (el as Element).matches(ALLOW));
      el.childNodes.forEach((c) => walk(c, ok));
      t += ' ';
    }
  };
  roots.forEach((el) => {
    let p: Element | null = el;
    while (p && !bad(p)) p = p.parentElement;
    if (!p) walk(el, allowed(el));
  });
  // 翻訳中は [data-mt-content=allow] の中も送らない
  return [translated() ? '' : t, all];
};

const extract = (b: string, els: Element[]): ContentMapBlock => {
  const [raw, all] = read(els);
  const txt = clean(raw, CONTENT_MAP_BODY_MAX_CHARS);
  if (!txt) return { b, len: clean(all, 1e5).length };
  const pick = (sel: string, max: number) =>
    els
      .flatMap((el) => [el, ...el.querySelectorAll(sel)])
      .filter((el) => el.matches(sel))
      .map((el) => clean(read([el])[0], max))
      .filter((x) => x);
  const el = els[0]!;
  return {
    b,
    heading: pick(HS, CONTENT_MAP_HEADING_MAX_CHARS)[0],
    txt,
    cta: pick('a,button,[role=button]', CONTENT_MAP_CTA_MAX_CHARS).slice(0, CONTENT_MAP_CTA_MAX_ITEMS),
    attr: (allowed(el) && read([el])[1] && clean(hint(el), CLICK_TXT_MAX_CHARS)) || undefined,
  };
};

/** 文言を送ってよい要素か。 */
export const has = (el: Element): boolean => !!allowed(el) && !el.closest(IGN);

/** 除外要素を除いて、見える文言があるか（送らない）。 */
export const filled = (el: Element): boolean => !!read([el])[1].trim();

/** 要素の文言。送ってよい場所でなければ空。submit の表示名（value 属性）以外、入力欄は読まない。 */
export const say = (el: Element, n: number): string =>
  has(el)
    ? clean(el.matches('input[type=submit],input[type=button]') ? el.getAttribute('value') : read([el])[0], n)
    : '';

/** 選択範囲の文言。範囲内でも、許可していない部分と除外要素は含めない。 */
export const picked = (g: Selection, n: number): string => {
  if (!g.rangeCount) return '';
  const r = g.getRangeAt(0);
  const c = r.commonAncestorContainer;
  const el = c.nodeType == 1 ? (c as Element) : c.parentElement;
  return el ? clean(read([el], r)[0], n) : '';
};

/** grep の手がかり。aria-label は文言なので、送ってよい場所でだけ使う。 */
export const attrOf = (el: Element): string | undefined =>
  (!el.closest(IGN) &&
    clean(el.getAttribute('data-testid') || el.getAttribute('id') || (has(el) && el.getAttribute('aria-label')) || '', CLICK_TXT_MAX_CHARS)) ||
  undefined;

/** 今の画面の版を作り、map_hash を返す。新しい版は次の定期送信でサーバーに尋ねる。翻訳中は作らない（undefined）。 */
export const snapshot = (blocks: { id: string; els: Element[] }[]): string | undefined => {
  if (translated()) return;
  const path = here();
  const list = blocks.map((b) => extract(b.id, b.els));
  let max = CONTENT_MAP_BODY_MAX_CHARS;
  // 上限を超えたら本文から半分ずつ切り、最後はボタン文言と属性も外す（残りは 80 件でも上限に収まる）
  while (max && bytes(list) > CONTENT_MAP_MAX_BLOCKS_BYTES) {
    max >>= 1;
    list.forEach((x) => {
      if (x.txt) x.txt = cut(x.txt, max);
      if (max < 9) x.cta = x.attr = undefined;
    });
  }
  const s = structureHash(path, list);
  const m = mapHash(s, list);
  // 表示が変わり続ける画面で版を増やし続けない
  if (!(m in maps) && Object.keys(maps).length < MAX_MAPS_PER_BATCH) 
    maps[m] = { structure_hash: s, map_hash: m, path, blocks: list, truncated: max < CONTENT_MAP_BODY_MAX_CHARS || undefined };
  return m;
};

/** 未確認の版の map_hash。 */
export const asking = () => Object.keys(maps).filter((m) => maps[m]);
