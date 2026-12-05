/*
 * マイクロ行動（/v2/tracker.js だけに入る。docs/SPEC-tracker-v1.1.md §5）。
 *
 * 監査ポイント:
 *   - 入力値・clipboardData・validationMessage（ブラウザによっては入力値を含む）を読まない。
 *   - 空かどうかは :placeholder-shown と validity.valueMissing だけで判定し、使えなければ "unknown"。
 *   - 文言は content.ts の say() / picked() を通す（許可した部分だけ、除外要素なし、マスク済み）。
 *   - [data-mt-ignore] の中の項目・要素は記録しない。
 */
import type { EventType } from '@repo/shared';
import {
  CLICK_TXT_MAX_CHARS,
  ERR_TXT_MAX_CHARS,
  FIELD_ERROR_DELAY_MS,
  FIELD_MAX_CHARS,
  HOVER_MIN_MS,
  SCROLL_TURN_MERGE_MS,
  TEXT_SELECT_SEND_CHARS,
} from '@repo/shared/constants';
import { blockOf } from './blocks';
import { attrOf, filled, has, IGN, picked, say } from './content';
import { clean, d, now, shown, w, why } from './dom';

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
/** 無操作でも起こる（復帰・離脱など）ため、最終操作時刻とセッションを変えずに積む。戻り値はまだ送信前か。 */
type Track = (type: EventType, data: Record<string, unknown>, at?: number) => () => boolean;
type On = (tg: EventTarget, ev: string, fn: (e: any) => void) => void;

const ACT = 'a,button,input,select,textarea,summary,[role=button]';
const FIELD = 'input,textarea,select';

let track: Track;

const within = (t: any, sel: string): Element | null => {
  const el: Element | null = t && t.closest ? t.closest(sel) : null;
  return el && !el.closest(IGN) ? el : null;
};

// ---------------------------------------------------------------- scroll_turn

let top = 0;
let from = 0;
let dir = '';
let turn: { dir: string; n: number; y: number; d: number };
let turnAt = 0;
let queued = () => false;

/** 端のバウンス（範囲外の位置）は反転と数えない。 */
const pos = () => Math.round(Math.max(0, Math.min(scrollY, d.documentElement.scrollHeight - innerHeight)));

const scrolled = () => {
  const y = pos();
  if (y == top) return;
  const to = y > top ? 'd' : 'u';
  const n = now();
  if (dir && to != dir) {
    if (queued() && n - turnAt < SCROLL_TURN_MERGE_MS) {
      turn.n++;
      turn.dir = to;
    } else {
      turn = { dir: to, n: 1, y: top, d: Math.abs(top - from) };
      queued = track('scroll_turn', turn);
    }
    turnAt = n;
    from = top;
  }
  dir = to;
  top = y;
};

/** 遷移・復帰の直後の位置合わせを反転と数えない。 */
export const resetScroll = () => {
  dir = '';
  queued = () => false;
  from = top = pos();
};

// ---------------------------------------------------------------- hover

let over: Element | null = null;
let overAt = 0;

const unhover = () => {
  const el = over;
  const ms = now() - overAt;
  over = null;
  if (el && ms >= HOVER_MIN_MS)
    track('hover', { b: blockOf(el), txt: say(el, CLICK_TXT_MAX_CHARS), attr: attrOf(el), tag: el.tagName.toLowerCase(), ms }, overAt);
};

const hover = (el: Element | null) => {
  if (el == over) return;
  unhover();
  over = el;
  overAt = now();
};

// ---------------------------------------------------------------- field_*

let field: Field | undefined;
let focusAt = 0;
let typed = false;
let full = false;
const errs = new WeakMap<Element, string>();

/** true / false / "unknown"。値は読まず、判定できなければ推測しない。 */
const empty = (el: Field): boolean | 'unknown' =>
  el.getAttribute('placeholder') && /^(text|search|url|tel|email|password|number|textarea)$/.test(el.type)
    ? el.matches(':placeholder-shown')
    : el.required && el.willValidate
      ? el.validity.valueMissing
      : 'unknown';

const fieldOf = (t: any): Field | null => {
  const el = within(t, FIELD) as Field | null;
  return el && !/^(submit|button|hidden|checkbox|radio|reset|image|file)$/.test(el.type) ? el : null;
};

/** 項目名。表示文言にあたる aria-label / placeholder は、文言を送ってよい場所でだけ使う。 */
const name = (el: Field) =>
  el.type == 'password'
    ? 'password'
    : clean(
        el.getAttribute('name') ||
          el.getAttribute('id') ||
          (has(el) && (el.getAttribute('aria-label') || el.getAttribute('placeholder'))) ||
          '',
        FIELD_MAX_CHARS,
      ) || el.tagName.toLowerCase();

const focus = (el: Field) => {
  field = el;
  focusAt = now();
  typed = false;
  full = empty(el) === false;
};

const unfocus = () => {
  const el = field;
  field = undefined;
  if (el) track('field_focus', { b: blockOf(el), field: name(el), ms: now() - focusAt, typed, empty: empty(el) }, focusAt);
};

const fail = (el: Field, kind: string, err?: Element | null) => {
  const txt = err ? say(err, ERR_TXT_MAX_CHARS) : '';
  const k = kind + txt;
  if (errs.get(el) == k) return;
  errs.set(el, k);
  track('field_error', { b: blockOf(el), field: name(el), why: kind, err_txt: txt || undefined });
};

/** 項目の近くのエラー。別の項目と共有する枠までは遡らない（取り違えないため）。 */
const check = (el: Field) => {
  if (!el.isConnected) return;
  let err: Element | null = null;
  for (let p = el.parentElement, i = 0; p && i < 3 && p.querySelectorAll(FIELD).length < 2; p = p.parentElement, i++)
    err = err || [...p.querySelectorAll('[role=alert]')].find(filled) || null;
  if (el.getAttribute('aria-invalid') == 'true') {
    const ref = (el.getAttribute('aria-describedby') || '').split(/\s+/).map((id) => d.getElementById(id));
    // 補足文と併記されることが多いため、role=alert を優先し、なければ参照の最後を使う
    fail(el, 'aria', err || ref.filter((x) => x && filled(x)).pop());
  } else if (err) fail(el, 'alert', err);
  else errs.delete(el);
};

// ---------------------------------------------------------------- tab

let gone = false;
let awayAt = 0;
let how = '';

const away = (k: string) => {
  awayAt = awayAt || now();
  how = how == 'hidden' ? how : k;
};

/** 表示とフォーカスの両方が戻ったら 1 件にまとめる。 */
const back = () => {
  if (!awayAt || !shown() || !d.hasFocus()) return;
  const at = awayAt;
  awayAt = 0;
  track('tab', { how, ms: now() - at }, at);
  how = '';
};

// ---------------------------------------------------------------- lifecycle

let paused: Field | undefined;

/** セッションの切替: 途中の記録を古いセッションで閉じ、続きは新しいセッションで測る。 */
export const cut = () => {
  const el = over;
  const f = field;
  unhover();
  unfocus();
  if (awayAt) track('tab', { how, ms: now() - awayAt }, awayAt);
  awayAt = 0;
  how = '';
  over = el;
  overAt = now();
  if (f) focus(f);
};

/** 離脱・非表示: 途中の hover と入力を閉じる。 */
export const hide = () => {
  if (gone) return; // visibilitychange と pagehide の両方で呼ばれる
  gone = true;
  unhover();
  paused = field;
  unfocus();
  away('hidden');
};

export const show = () => {
  if (gone && shown()) {
    gone = false;
    if (paused && !field && d.activeElement == paused) focus(paused);
    resetScroll();
  }
  back();
};

export const listen = (on: On, t: Track) => {
  track = t;
  resetScroll();
  const auto = fieldOf(d.activeElement); // autofocus
  if (auto) focus(auto);
  on(w, 'scroll', scrolled);
  on(d, 'pointerover', (e) => {
    if (e.pointerType == 'mouse') hover(within(e.target, ACT));
  });
  on(d, 'pointerout', (e) => e.relatedTarget || unhover());
  // 押したら hover ではない
  on(d, 'pointerdown', () => (over = null));
  on(d, 'copy', () => {
    const a = d.activeElement;
    const g = getSelection();
    const el = g && g.rangeCount && g.getRangeAt(0).commonAncestorContainer;
    const p = el && (el.nodeType == 1 ? (el as Element) : el.parentElement);
    if (!p || !(g + '') || (a && a.matches(FIELD)) || p.closest(IGN + ',[contenteditable],[role=textbox]')) return;
    track('copy', { b: blockOf(el), txt: picked(g!, TEXT_SELECT_SEND_CHARS) });
  });
  on(w, 'blur', () => away('blur'));
  on(w, 'focus', back);
  on(d, 'focusin', (e) => {
    const el = fieldOf(e.target);
    if (el && el != field) focus(el);
  });
  on(d, 'input', (e) => {
    const el = field;
    if (!el || e.target != el) return;
    typed = true;
    const v = empty(el);
    if (v === true && full) track('field_clear', { b: blockOf(el), field: name(el) });
    full = v === false;
  });
  on(d, 'focusout', (e) => {
    const el = field;
    if (!el || e.target != el) return;
    unfocus();
    setTimeout(() => check(el), FIELD_ERROR_DELAY_MS);
  });
  on(d, 'invalid', (e) => {
    const el = fieldOf(e.target);
    if (!el) return;
    fail(el, why(el));
  });
  on(d, 'submit', (e) => {
    const f = e.target as Element;
    setTimeout(
      () =>
        f.querySelectorAll(FIELD).forEach((x) => {
          const el = fieldOf(x);
          if (el) check(el);
        }),
      FIELD_ERROR_DELAY_MS,
    );
  });
};
