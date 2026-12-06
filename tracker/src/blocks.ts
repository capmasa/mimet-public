/*
 * 露出計測（/v2/tracker.js だけに入る。docs/SPEC-tracker-v1.1.md §3）。
 *
 * 監査ポイント:
 *   - 送るのは block_id・時刻・割合・方向だけ。本文は送らない（見出しはマスクしてからハッシュにする）。
 *   - 足切りをしない。0.2 秒の素通りも、再入場も、それぞれ 1 件として送る。
 *   - class は使わない。入力値は読まない。[data-mt-ignore] の中は対象にしない。
 */
import { ACTIVE_IDLE_MS, BLOCK_ID_MAX_CHARS, CONTENT_MAP_MAX_BLOCKS } from '@repo/shared/constants';
import { contentHash } from '@repo/shared/content-hash';
import { read, setMode, snapshot } from './content';
import { resetScroll } from './micro';
import { clean, cut, d, HS, loc, now, shown } from './dom';

type Dir = 'u' | 'd' | 'x';
interface Exposure {
  b: string;
  /** map_hash。data-content="off" では付けない */
  m?: string;
  /** 開始 / 終了（epoch ms。セッション開始からの相対値への変換は呼び出し側で行う） */
  s: number;
  e: number;
  /** 開いている間は開始時点の active 累計、閉じた後は active_ms */
  a: number;
  r: number;
  c: number;
  in: Dir;
  out: Dir;
}
interface Block {
  id: string;
  /** 見出しで区切られた範囲は複数の兄弟要素からなる */
  els: Element[];
  /** 今見えている要素 */
  seen: Element[];
  x?: Exposure;
  path: string;
  /** 初回通知が済んだか。済む前に見えていたなら、スクロールで入ったのではない */
  k?: boolean;
}
type Emit = (path: string, data: Exposure) => void;

let emit: Emit;
let io: IntersectionObserver;
let blocks: Block[] = [];
let path = '';
let visible = false;
let mode: string | null;
let map: string | undefined;
/** 最後に閉じたブロック（/v2/voice.js が添付する「直前のブロック」の代わり） */
let last = '';

// ---------------------------------------------------------------- active time

let acc = 0; // active の累計
let tickAt = 0;
let actAt = 0; // 最後の操作

/** active の累計を n まで進める。放置の上限（最後の操作 + ACTIVE_IDLE_MS）を超えた分は数えない。 */
const clock = (n: number): number => {
  if (visible) acc += Math.max(0, Math.min(n, actAt + ACTIVE_IDLE_MS) - tickAt);
  tickAt = n;
  return acc;
};

export const activity = (n: number) => {
  clock(n);
  actAt = n;
};

// ---------------------------------------------------------------- scroll direction

let top = 0;
let dir: Dir = 'x';
let dirAt = 0;

/** ページの縦スクロールの向きを覚える（内側のスクロール領域は対象外 = x）。 */
export const scrolled = () => {
  const y = scrollY;
  if (y == top) return;
  dir = y > top ? 'd' : 'u';
  dirAt = now();
  top = y;
};

/** 直前 1 秒（通知の遅れを見込む）にスクロールしていなければ、出入りの理由はスクロールではない（表示切替など）。 */
const move = (): Dir => (now() - dirAt < 1000 ? dir : 'x');

// ---------------------------------------------------------------- exposure

/** 可視率 r と画面占有率 c の最大値を更新する。画面より高いブロックは通知の刻みだけでは測れないため、実測する。 */
const measure = (b: Block) => {
  const x = b.x;
  if (!x) return;
  const W = innerWidth;
  const H = innerHeight;
  let area = 0;
  let vis = 0;
  b.els.forEach((el) => {
    const r = el.getBoundingClientRect();
    area += r.width * r.height;
    const part = (from: number, to: number, size: number) => Math.max(0, Math.min(to, size) - Math.max(from, 0));
    vis += part(r.left, r.right, W) * part(r.top, r.bottom, H);
  });
  const max = (v: number, whole: number) => Math.max(v, Math.min(100, Math.round((vis * 100) / (whole || 1))));
  x.r = max(x.r, area);
  x.c = max(x.c, W * H);
};

export const measureAll = () => blocks.forEach(measure);

const open = (b: Block, by: Dir) => {
  const n = now();
  b.x = { b: b.id, m: map, s: n, e: 0, a: clock(n), r: 0, c: 0, in: by, out: by };
  measure(b);
};

const shut = (b: Block, by: Dir) => {
  const x = b.x;
  if (!x) return;
  b.x = undefined;
  last = b.id;
  x.e = now();
  x.a = clock(x.e) - x.a;
  x.out = by;
  emit(b.path, x);
};

/** 露出中の全ブロックを閉じる（離脱・非表示・セッション切替）。 */
export const closeAll = () => {
  measureAll();
  clock(now());
  blocks.forEach((b) => shut(b, 'x'));
};

/** いま画面を最も占めているブロック。無ければ最後に閉じたブロック（/v2/voice.js 用）。 */
export const current = (): string => {
  let id = last;
  let c = -1;
  measureAll();
  blocks.forEach((b) => b.x && b.x.c > c && ((c = b.x.c), (id = b.id)));
  return id;
};

/** 見えているのに閉じているブロックを開き直す。 */
export const reopen = () =>
  blocks.forEach((b) => {
    if (visible && b.seen.length && !b.x) open(b, 'x');
  });

const onSee = (entries: IntersectionObserverEntry[]) =>
  entries.forEach((en) =>
    blocks.forEach((b) => {
      if (!b.els.includes(en.target)) return;
      b.seen = b.seen.filter((el) => el != en.target);
      if (en.isIntersecting) b.seen.push(en.target);
      const by = b.k ? move() : 'x';
      b.k = true;
      if (!visible) return;
      measure(b);
      if (b.seen.length) b.x || open(b, by);
      else shut(b, move());
    }),
  );

// ---------------------------------------------------------------- blocks (§3.1)

const headings = (el: Element) => el.querySelectorAll(HS).length;

/** 見出しで区切られた範囲。見出しが 1 つだけの最大の箱（カードなど）と、次の見出しまでの兄弟要素。 */
const range = (h: Element, taken: (el: Element) => boolean): Element[] | undefined => {
  if (taken(h) || h.closest('[data-mt-ignore]')) return;
  let el = h;
  for (let p = el.parentElement; p && p != d.body && p.tagName != 'MAIN' && headings(p) == 1; p = p.parentElement) {
    el = p;
    if (taken(el)) return; // 既にブロックになっている箱の唯一の見出し
  }
  const els = [el];
  for (let s = el.nextElementSibling; s && !s.matches(HS) && !headings(s) && !taken(s); s = s.nextElementSibling)
    if (!s.matches('[data-mt-ignore]')) els.push(s);
  return els;
};

/** 優先度順に上限まで選び、文書順に並べる。 */
const find = (): Element[][] => {
  const out: Element[][] = [];
  const taken = (el: Element) => out.some((els) => els[0] == el);
  // 優先度順。見出しだけは範囲に広げる
  ['[data-mt-block],[data-track-section]', 'section,article,main>*', 'form', HS, '[data-track-conversion],[type=submit],button,[role=button]'].forEach(
    (sel) =>
      d.querySelectorAll(sel).forEach((el) => {
        const els = sel == HS ? range(el, taken) : [el];
        if (els && out.length < CONTENT_MAP_MAX_BLOCKS && !taken(els[0]!) && !els[0]!.closest('[data-mt-ignore]')) out.push(els);
      }),
  );
  return out.sort((a, b) => (a[0]!.compareDocumentPosition(b[0]!) & 4 ? -1 : 1));
};

/** 構造パス（タグと兄弟順）。 */
const trail = (el: Element): string => {
  let s = '';
  for (let e = el, p: Element | null; (p = e.parentElement); e = p) s = e.tagName + [...p.children].indexOf(e) + '/' + s;
  return s;
};

/** data-mt-block → data-track-section → id → 見出しのハッシュ → 構造パスのハッシュ。重複は出現順に -2, -3 を付ける。 */
const name = (els: Element[], used: Block[]): string => {
  const el = els[0]!;
  const attr = (k: string) => clean(el.getAttribute(k), BLOCK_ID_MAX_CHARS);
  const own = attr('data-mt-block') || attr('data-track-section') || attr('id');
  const h = own ? null : [el, ...el.querySelectorAll(HS)].find((x) => x.matches(HS) && !x.closest('[data-mt-ignore]'));
  // 除外要素を除いて読む。送るのはハッシュだけ
  const base = own || contentHash(h ? h.tagName + ':' + clean(read([h])[1], 80) : trail(el));
  for (let i = 1; ; i++) {
    const tail = i > 1 ? '-' + i : '';
    const id = cut(base, BLOCK_ID_MAX_CHARS - tail.length) + tail;
    if (!used.some((b) => b.id == id)) return id;
  }
};

/** パスが変わっていたら、開いている露出を元のパスで閉じて作り直しに備える。 */
export const moved = () => {
  if (path == loc.pathname) return;
  closeAll();
  io.disconnect();
  blocks = [];
  path = loc.pathname;
  resetScroll();
};

/** ブロックを探し直す。既にあるブロックの id と露出は保つ。 */
export const scan = () => {
  moved();
  const found = find();
  const old = blocks.filter((b) => found.some((els) => els[0] == b.els[0]) || shut(b, 'x'));
  blocks = [];
  // 文書順に並べ直す（map の並びと blockOf が、見つけた時期に左右されないように）
  found.forEach((els) => {
    const b = old.find((x) => x.els[0] == els[0]) || { id: name(els, old.concat(blocks)), els: [], seen: [], path };
    const had: Element[] = b.els;
    b.els = els;
    b.seen = b.seen.filter((el) => els.includes(el));
    if (!b.seen.length) shut(b, 'x');
    blocks.push(b);
    els.forEach((el) => {
      if (had.includes(el)) return;
      // 監視済みの要素は observe し直しても初回通知が来ないため、一度外す
      io.unobserve(el);
      io.observe(el);
    });
  });
  // 翻訳中は版を作らず、露出にも map_hash を付けない
  map = mode != 'off' ? snapshot(blocks) : undefined;
};

/** node を含む最も内側のブロックの id。 */
export const blockOf = (node: Node | null): string => {
  let id = '';
  blocks.forEach((b) => {
    if (b.els.some((el) => el.contains(node))) id = b.id; // 文書順なので後の一致ほど内側
  });
  return id;
};

export const hide = () => {
  closeAll();
  visible = false;
};

export const show = () => {
  if (visible) return;
  clock(now());
  actAt = actAt || now();
  visible = shown();
  reopen();
};

export const observe = (fn: Emit, contentMode: string | null) => {
  emit = fn;
  mode = contentMode;
  setMode(mode);
  visible = shown();
  tickAt = now();
  actAt = visible ? tickAt : 0; // 読み込み（背景タブなら初めて見えた時）を最初の操作とみなす
  top = scrollY;
  path = loc.pathname;
  io = new IntersectionObserver(onSee, { threshold: [0, 0.25, 0.5, 0.75, 1] });
  scan();
};
