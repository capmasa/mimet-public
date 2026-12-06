/*
 * tracker.js — MIT License. Dependency-free, auditable behavior tracker (docs/SPEC.md v1.1 §2).
 *
 * 監査ポイント（30秒で読めるように集約）:
 *   - 送信は text/plain 固定（sendBeacon → fetch keepalive フォールバック）。application/json は使わない。
 *   - v2 は、data-content="public" か data-mt-content="allow" の中以外では表示テキストを送らない（content.ts）。
 *   - input / textarea / select の入力値は一切読まない。フォーム摩擦は「focus中に input イベントが
 *     発生したか」だけで判定する。password 欄は field 名すら送らず "password" 固定。
 *   - ブラウザの検証エラーは validity の種別だけを送る（validationMessage は入力値を含むことがあるため読まない）。
 *   - すべての表示テキストは「空白正規化 → PIIマスク（shared/mask.ts: [TOKEN]/[EMAIL]/[NUM]/[ZIP]）→ 切り詰め」。
 *   - DOM 手がかりは txt / heading / attr(data-testid|id|aria-label) / href(パスのみ) / field のみ。class は送らない。
 *   - @repo/shared からは constants / mask / content-hash（依存なし）と型のみ import する（zod をバンドルしない）。
 */
import type { EventType } from '@repo/shared';
import {
  BATCH_FLUSH_INTERVAL_MS,
  BATCH_MAX_BYTES,
  CLICK_TXT_MAX_CHARS,
  ERR_TXT_MAX_CHARS,
  EXIT_RESERVED_BATCHES,
  EVENT_PATH_MAX_CHARS,
  FIELD_MAX_CHARS,
  FLUSH_STAGE1_UNTIL_MS,
  FLUSH_STAGE2_INTERVAL_MS,
  FLUSH_STAGE2_UNTIL_MS,
  FLUSH_STAGE3_INTERVAL_MS,
  FORM_FRICTION_MIN_DWELL_MS,
  INGEST_CONTENT_TYPE,
  INGEST_PATH,
  MAX_BATCHES_PER_SESSION,
  MAX_EVENTS_PER_BATCH,
  RAGE_CLICK_MIN_COUNT,
  RAGE_CLICK_RADIUS_PX,
  RAGE_CLICK_WINDOW_MS,
  SECTION_HEADING_MAX_CHARS,
  SECTION_MIN_DWELL_MS,
  SESSION_IDLE_TIMEOUT_MS,
  SP_BREAKPOINT_PX,
  TEXT_SELECT_MAX_CHARS,
  TEXT_SELECT_MIN_CHARS,
  TEXT_SELECT_SEND_CHARS,
} from '@repo/shared/constants';
import * as blocks from './blocks';
import * as content from './content';
import * as micro from './micro';
import { bytes, d, here, hint, HS, loc, mask, now, shown, w, why } from './dom';

/** ビルド時の定数。v1（/v1/tracker.js）は false、v2（/v2/tracker.js）は true。使わない側のコードは成果物に残らない。 */
declare const __V2__: boolean;

type Data = Record<string, any>;
export interface Ev {
  t: number;
  type: EventType;
  path: string;
  data?: Data;
}
/** sessionStorage に保存するセッション状態: i=sid, s=開始時刻, l=最終操作時刻, q=送信済み batch_seq, x=送れなかった件数（v2） */
interface Store {
  i: string;
  s: number;
  l: number;
  q: number;
  x?: number;
}

const SK = '_ubt';

let key = '';
let ep = '';
/** data-content（v2 のみ）。public 以外は許可した部分だけ本文を読む */
let mode: string | null;
let st: Store;
let q: Ev[] = [];

// ---------------------------------------------------------------- PII mask

export { mask };

const txt = (el: Node | null | undefined, n: number) => mask(el && el.textContent, n);
const lc = (el: Element) => el.tagName.toLowerCase();

// ---------------------------------------------------------------- session / queue

const save = () => {
  try {
    sessionStorage.setItem(SK, JSON.stringify(st));
  } catch {}
};

// crypto.randomUUID は https でしか使えないため、getRandomValues で作る
const uuid = (): string =>
  '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) =>
    (+c ^ (crypto.getRandomValues(new Uint8Array(1))[0]! & (15 >> (+c / 4)))).toString(16),
  );

function begin(at: number) {
  if (__V2__) {
    if (st) micro.cut();
    blocks.closeAll();
  }
  if (q.length) flush(true);
  st = { i: uuid(), s: at, l: at, q: 0 };
  const p = new URLSearchParams();
  const utm: Data = {};
  new URLSearchParams(loc.search).forEach((v, k) => {
    if (/^(utm_|ref$)/.test(k)) {
      p.append(k, mask(v, 100));
      if (/^utm_(source|medium|campaign|content)$/.test(k)) utm[k.slice(4)] = mask(v, 100);
    }
  });
  let referrer: string | undefined;
  try {
    referrer = new URL(d.referrer).hostname;
  } catch {}
  const vw = innerWidth;
  track('session_start', {
    url: loc.pathname + (p + '' ? '?' + p : ''),
    referrer: referrer != loc.hostname ? referrer : undefined,
    utm,
    vw,
    device: vw < SP_BREAKPOINT_PX ? 'sp' : 'pc',
  });
  if (__V2__) blocks.reopen();
}

/** イベントを積む。30分無操作なら新しい sid を発番してから積む。at は t の基準時刻（既定: 現在）。 */
export function track(type: EventType, data?: Data, at?: number): Ev {
  const n = now();
  if (n - st.l > SESSION_IDLE_TIMEOUT_MS) begin(n);
  st.l = n;
  save();
  const e: Ev = { t: Math.max(0, (at || n) - st.s), type, path: here(), data };
  q.push(e);
  return e;
}

/** block_view を積む。無操作でも出入りは起こるため、track() と違い最終操作時刻を更新しない。 */
const exposed: Parameters<typeof blocks.observe>[0] = (path, data) => {
  data.s = Math.max(0, data.s - st.s);
  data.e = Math.max(0, data.e - st.s);
  q.push({ t: data.s, type: 'block_view', path: path.slice(0, EVENT_PATH_MAX_CHARS), data });
};

const note: Parameters<typeof micro.listen>[1] = (type, data, at) => {
  const e: Ev = { t: Math.max(0, (at || now()) - st.s), type, path: here(), data };
  q.push(e);
  return () => q.includes(e);
};

/** 離脱時の優先順: 閉じた露出 → 操作 → その他（session_start / section_view）。 */
const prio = (e: Ev) => (e.type == 'block_view' ? 0 : /^se/.test(e.type) ? 2 : 1);

/** 先頭から 1 バッチ分を取り出す。v2 は UTF-8 32KB でも区切る。 */
const take = (): Ev[] => {
  let n = 0;
  if (__V2__)
    for (let size = 512; n < q.length && n < MAX_EVENTS_PER_BATCH; n++) {
      size += bytes(q[n]) + 1;
      if (n && size > BATCH_MAX_BYTES) break;
    }
  return q.splice(0, n || MAX_EVENTS_PER_BATCH);
};

const post = (url: string | URL, body: string, keepalive?: boolean) =>
  fetch(url, { method: 'POST', headers: { 'Content-Type': INGEST_CONTENT_TYPE }, body, keepalive });

/** 応答の need にある版だけを Content Map として送る。応答が読めなければ次の定期送信で尋ね直す。 */
const reply = (asked: string[]) => (j: { need?: string[] }) =>
  asked.forEach((h) => {
    const m = content.maps[h];
    content.maps[h] = 0;
    if (m && j.need && j.need.includes(h))
      post(new URL('content-map', new URL(ep, loc.href)), JSON.stringify({ v: 2, public_key: key, ...m })).catch(() => {});
  });

/**
 * キューを text/plain で送信する。batch_seq は sessionStorage で永続化（MPA遷移を跨いで連番）。
 * v1 は常に sendBeacon 優先。v2 は定期送信を fetch(keepalive)、離脱（leave）だけ sendBeacon にし、離脱用の枠を残す。
 */
export function flush(leave?: boolean) {
  const s = st;
  const max = __V2__ && !leave ? MAX_BATCHES_PER_SESSION - EXIT_RESERVED_BATCHES : MAX_BATCHES_PER_SESSION;
  if (__V2__ && leave) q.sort((a, b) => prio(a) - prio(b));
  while (q.length && s.q < max) {
    const events = take();
    s.q++;
    if (__V2__ && leave && (!q.length || s.q == MAX_BATCHES_PER_SESSION)) {
      // 送れなかった件数の累計を、離脱時の最後のバッチの末尾のイベントに残す
      s.x = (s.x || 0) + q.length;
      q = [];
      const last = events[events.length - 1]!;
      if (s.x) last.data = { ...last.data, truncated: s.x };
    }
    const asked = __V2__ && !leave ? content.asking() : [];
    const body = JSON.stringify({
      v: __V2__ ? 2 : undefined,
      maps: __V2__ ? asked : undefined,
      public_key: key,
      session_id: s.i,
      batch_seq: s.q,
      sent_at: now(),
      events,
    });
    save();
    const nav = navigator;
    if ((__V2__ && !leave) || !(nav.sendBeacon && nav.sendBeacon(ep, new Blob([body], { type: INGEST_CONTENT_TYPE }))))
      post(ep, body, true)
        .then((r) => {
          if (__V2__) {
            if (!r.ok) throw 0; // 429 / 5xx も届かなかった件数に数える
            r.json().then(reply(asked)).catch(() => {});
          }
        })
        .catch(() => {
          if (__V2__) {
            s.x = (s.x || 0) + events.length;
            if (s == st) save();
          }
        });
  }
  // サーバー側上限（30バッチ/セッション）を超える分は送れない。v2 の定期送信枠（26）超過分は離脱まで溜める
  if (!__V2__ || s.q >= MAX_BATCHES_PER_SESSION) q = [];
}

// ---------------------------------------------------------------- section detection (§2.2)

/**
 * 現在閲覧中のセクション識別子。優先順位:
 *  1. 祖先の [data-track-section]  2. section[id] / article[id] / main>div[id]（内部見出し併記）
 *  3. 画面中央より上を最後に通過した h1–h3（"h2:料金プラン"） 4. スクロール深度 "depth:25-50%"
 */
export function section(): string {
  const H = innerHeight;
  const el = d.elementFromPoint(innerWidth / 2, H / 3);
  let a = el && el.closest('[data-track-section]');
  if (a) return mask(a.getAttribute('data-track-section'), 40);
  a = el && el.closest('section[id],article[id],main>div[id]');
  if (a) {
    const h = a.querySelector(HS);
    return '#' + a.id + (h ? ':' + txt(h, SECTION_HEADING_MAX_CHARS) : '');
  }
  let s = '';
  d.querySelectorAll(HS).forEach((h) => {
    const r = h.getBoundingClientRect();
    const t = txt(h, SECTION_HEADING_MAX_CHARS);
    if (r.height && r.top < H / 2 && t) s = lc(h) + ':' + t;
  });
  if (s) return s;
  const b = Math.min(3, (((scrollY + H / 2) / (d.documentElement.scrollHeight || 1)) * 4) | 0);
  return 'depth:' + b * 25 + '-' + (b + 1) * 25 + '%';
}

let cur: string | undefined;
let since = 0;
let y0 = 0;
let dir = 'down';
let lastSv: Ev | undefined;

/** 現在セクションを閉じ、1.5秒以上滞在していれば section_view を積む（直前の同一 sec は合算）。 */
function close() {
  if (!cur) return;
  const dur = now() - since;
  if (dur >= SECTION_MIN_DWELL_MS) {
    if (lastSv && lastSv.data!.sec == cur && q.includes(lastSv)) lastSv.data!.dur_ms += dur;
    else {
      const max = d.documentElement.scrollHeight - innerHeight;
      lastSv = track(
        'section_view',
        { sec: cur, dur_ms: dur, dir, y_pct: max > 0 ? Math.min(100, Math.round((y0 * 100) / max)) : 0 },
        since,
      );
    }
  }
  cur = undefined;
}

export function check() {
  const s = section();
  if (s != cur) {
    close();
    dir = scrollY < y0 ? 'up' : 'down';
    cur = s;
    since = now();
    y0 = scrollY;
  }
}

// ---------------------------------------------------------------- DOM clues (§2.3)

/** el より前（または el を含む）で最も近い h1–h3 のテキスト。 */
const head = (el: Node): string | undefined => {
  let r: Element | undefined;
  d.querySelectorAll(HS).forEach((h) => {
    if (h.compareDocumentPosition(el) & 20) r = h;
  });
  return (r && (__V2__ ? content.say(r, 40) : txt(r, 40))) || undefined;
};

/** 表示テキスト。入力系・contenteditable は中身を読まない（submit/button の value 属性＝ラベルのみ可）。 */
const label = (el: Element): string =>
  /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)
    ? /^(submit|button)$/.test((el as HTMLInputElement).type)
      ? mask(el.getAttribute('value'), CLICK_TXT_MAX_CHARS)
      : ''
    : (el as HTMLElement).isContentEditable
      ? ''
      : txt(el, CLICK_TXT_MAX_CHARS);

const clue = (el: Element): Data => ({
  b: __V2__ ? blocks.blockOf(el) : undefined,
  txt: __V2__ ? content.say(el, CLICK_TXT_MAX_CHARS) : label(el),
  heading: head(el),
  attr: __V2__ ? content.attrOf(el) : mask(hint(el), 60) || undefined,
});

// ---------------------------------------------------------------- listeners

let rc: number[][] = [];
let rage: Ev | undefined;
let rageAt = 0;
let lastSel = '';
let fe: HTMLInputElement | undefined;
let ft = 0;
let typed = false;

const conv = (label?: unknown, el?: Element) => {
  track('conversion', { b: __V2__ && el instanceof Element ? blocks.blockOf(el) : undefined, label: mask(String(label || 'conversion'), 40) });
  flush();
};

function onClick(e: MouseEvent) {
  const el = e.target as Element;
  if (!el || !el.closest) return;
  const n = now();
  const x = e.clientX;
  const y = e.clientY;
  const near = (c: number[]) => Math.hypot(c[0]! - x, c[1]! - y) <= RAGE_CLICK_RADIUS_PX;
  rc = rc.filter((c) => n - c[2]! <= RAGE_CLICK_WINDOW_MS && near(c));
  rc.push([x, y, n]);
  if (rage && n - rageAt <= RAGE_CLICK_WINDOW_MS && near(rc[0]!)) rage.data!.count++;
  else if (rc.length >= RAGE_CLICK_MIN_COUNT) rage = track('rage_click', { ...clue(el), tag: lc(el), count: rc.length });
  else rage = undefined;
  if (rage) rageAt = n;

  const t = el.closest('a,button,[role=button],input[type=submit]');
  if (t) {
    const h = (t.closest('a') || t).getAttribute('href');
    let href: string | undefined;
    try {
      if (h && !(__V2__ && t.closest(content.IGN))) {
        const u = new URL(h, loc.href);
        href = __V2__ ? mask(u.pathname + u.hash, EVENT_PATH_MAX_CHARS) : u.pathname;
      }
    } catch {}
    track('click', { ...clue(t), href });
  }
  const c = el.closest('[data-track-conversion]');
  if (c) conv(c.getAttribute('data-track-conversion'), c);
}

function onSelect() {
  setTimeout(() => {
    const g = getSelection();
    const a = d.activeElement as HTMLElement | null;
    if (!g || (a && (/^(INPUT|TEXTAREA)$/.test(a.tagName) || a.isContentEditable))) return;
    const s = g.toString().replace(/\s+/g, ' ').trim();
    if (s.length >= TEXT_SELECT_MIN_CHARS && s.length <= TEXT_SELECT_MAX_CHARS && s != lastSel) {
      lastSel = s;
      track('text_select', { txt: __V2__ ? content.picked(g, TEXT_SELECT_SEND_CHARS) : mask(s, TEXT_SELECT_SEND_CHARS), sec: __V2__ ? blocks.blockOf(g.anchorNode) : cur || section(), heading: head(g.anchorNode!) });
    }
  });
}

/** form_friction。field は name > id > aria-label > placeholder。password は "password" 固定。 */
const ff = (el: HTMLInputElement, action: string, dur: number, err?: string | null) =>
  track('form_friction', {
    field:
      el.type == 'password'
        ? 'password'
        : mask(el.name || el.id || el.getAttribute('aria-label') || el.getAttribute('placeholder'), FIELD_MAX_CHARS) ||
          lc(el),
    action,
    dur_ms: dur,
    err_txt: mask(err, ERR_TXT_MAX_CHARS) || undefined,
    heading: head(el),
  });

/** aria-describedby 先、または3階層以内の [role=alert] のテキスト。 */
const errNear = (el: Element): string | undefined => {
  const id = el.getAttribute('aria-describedby');
  const t = id && d.getElementById(id);
  if (t && t.textContent) return t.textContent;
  for (let p = el.parentElement, i = 0; p && i < 3; p = p.parentElement, i++) {
    const a = p.querySelector('[role=alert]');
    if (a && a.textContent) return a.textContent;
  }
};

function listen() {
  const on = (tg: EventTarget, ev: string, fn: (e: any) => void) => tg.addEventListener(ev, fn, { capture: true, passive: true });
  let tm = 0;
  const sched = () => {
    tm = tm || (setTimeout(() => ((tm = 0), __V2__ ? blocks.measureAll() : check()), 250) as unknown as number);
  };
  const hide = () => {
    if (__V2__) {
      micro.hide();
      blocks.hide();
    }
    if (!__V2__) close();
    flush(true);
    if (__V2__) save();
  };
  on(w, 'scroll', sched);
  on(d, 'visibilitychange', () => (shown() ? __V2__ ? (blocks.show(), micro.show()) : check() : hide()));
  on(w, 'pagehide', hide);
  on(d, 'click', onClick);
  on(d, 'mouseup', onSelect);
  on(d, 'touchend', onSelect);
  // v2 は field_* で置き換えるため送らない
  if (!__V2__) {
    on(d, 'focusin', (e) => {
      const el = e.target as HTMLInputElement;
      if (el.matches && el.matches('input,textarea,select') && !/^(submit|button|hidden|checkbox|radio|reset|image|file)$/.test(el.type)) {
        fe = el;
        ft = now();
        typed = false;
      }
    });
    on(d, 'input', (e) => {
      if (e.target == fe) typed = true;
    });
    on(d, 'focusout', (e) => {
      if (e.target == fe) {
        const dur = now() - ft;
        if (!typed && dur >= FORM_FRICTION_MIN_DWELL_MS) ff(fe!, 'abandon', dur);
        fe = undefined;
      }
    });
    on(d, 'invalid', (e) => ff(e.target, 'error', 0, why(e.target)));
    on(d, 'submit', (e) => {
      const f = e.target as HTMLFormElement;
      setTimeout(() => f.querySelectorAll('[aria-invalid=true]').forEach((el) => ff(el as HTMLInputElement, 'error', 0, errNear(el))), 800);
    });
  }
  // SPA 遷移: 旧パスのセクションを閉じてから遷移し、描画後に再検知（sid は維持）
  const nav = () => {
    if (!__V2__) close();
    setTimeout(__V2__ ? blocks.scan : check, 300);
  };
  const ps = history.pushState;
  history.pushState = function (this: History, ...a: Parameters<History['pushState']>) {
    nav();
    ps.apply(this, a);
    if (__V2__) blocks.moved();
  };
  on(w, 'popstate', () => (nav(), __V2__ && blocks.moved()));
  setInterval(
    __V2__
      ? blocks.scan
      : () => {
          check();
          flush();
        },
    BATCH_FLUSH_INTERVAL_MS,
  );
  if (!__V2__) check();
  if (__V2__) {
    blocks.observe(exposed, mode);
    on(w, 'pageshow', () => (blocks.show(), micro.show()));
    on(w, 'scroll', blocks.scrolled);
    'scroll wheel pointerdown pointermove keydown touchmove'.split(' ').forEach((ev) =>
      on(w, ev, () => {
        const n = now();
        blocks.activity(n);
        if (n - st.l > SESSION_IDLE_TIMEOUT_MS) begin(n);
        st.l = n;
      }),
    );
    // 操作の記録（セッションの切替）より後に登録する
    micro.listen(on, note);
    // 送信間隔の段階延長（§6.2）
    const loop = () => {
      const age = now() - st.s;
      setTimeout(
        () => {
          flush();
          loop();
        },
        age < FLUSH_STAGE1_UNTIL_MS
          ? BATCH_FLUSH_INTERVAL_MS
          : age < FLUSH_STAGE2_UNTIL_MS
            ? FLUSH_STAGE2_INTERVAL_MS
            : FLUSH_STAGE3_INTERVAL_MS,
      );
    };
    loop();
  }
}

/** 初期化。<script data-key="pk_..." data-endpoint="..."> を読む。v2 のファイルは data-v="2" が無ければ動かない。二重読込は無視。 */
export function start(s = d.currentScript) {
  const g = w as any;
  key = (s && s.getAttribute('data-key')) || '';
  if (!key || g.__ubt) return;
  if (__V2__ && (s!.getAttribute('data-v') != '2' || !g.IntersectionObserver)) return;
  g.__ubt = 1;
  if (__V2__) mode = s!.getAttribute('data-content');
  ep = s!.getAttribute('data-endpoint') || new URL(INGEST_PATH, (s as HTMLScriptElement).src).href;
  let o: Store | undefined;
  try {
    o = JSON.parse(sessionStorage.getItem(SK)!);
  } catch {}
  const n = now();
  if (o && o.i && n - o.l <= SESSION_IDLE_TIMEOUT_MS) st = o;
  else begin(n);
  g.trackConversion = conv;
  // 同じタブの /v2/voice.js が、送信時に session_id と直前の block_id を添付するために読む
  if (__V2__) g.__mtv = () => [st.i, blocks.current()];
  (g.requestIdleCallback || setTimeout)(listen);
}
