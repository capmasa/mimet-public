// @vitest-environment happy-dom
/**
 * data-v="2" の露出計測（SPEC-tracker-v1.1.md §3）と送信制御（§6）。
 * テストごとにモジュールを読み直す。古いインスタンスのリスナーは残るため、public_key で自分の送信だけを見る。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { structureHash, mapHash, sanitizeText, ContentMapPayloadSchema, CONTENT_MAP_MAX_BYTES, BATCH_MAX_BYTES, TypedEventSchema, V2_DATA_SCHEMAS, BlockViewDataSchema, CONTENT_MAP_MAX_BLOCKS, IngestPayloadSchema } from '@repo/shared';

type Core = typeof import('./core');
interface Sent {
  via: 'beacon' | 'fetch';
  type: string;
  json: any;
  raw: string;
}

const T0 = new Date('2026-12-01T00:00:00Z').getTime();
const H = 800;
const W = 390;
let core: Core;
let key = '';
let n = 0;
let all: Sent[] = [];
let beaconOk = true;
let fetchOk = true;
let httpOk = true;
let reply: (asked: string[]) => unknown = () => ({ ok: true });
let observers: FakeIO[] = [];
let vis: 'visible' | 'hidden' = 'visible';

class FakeIO {
  targets = new Set<Element>();
  constructor(
    private cb: (e: any[]) => void,
    readonly opts: { threshold: number[] },
  ) {
    observers.push(this);
  }
  observe(el: Element) {
    this.targets.add(el);
  }
  unobserve(el: Element) {
    this.targets.delete(el);
  }
  disconnect() {
    this.targets.clear();
  }
  fire(el: Element, isIntersecting: boolean) {
    this.cb([{ target: el, isIntersecting }]);
  }
}

const io = () => observers.at(-1)!;
const $ = (s: string) => document.querySelector(s)!;
const sent = () => all.filter((s) => s.json.public_key === key && s.json.batch_seq);
const mapsSent = () => all.filter((s) => s.json.public_key === key && s.json.map_hash);
const settleNet = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const events = () => sent().flatMap((s) => s.json.events as any[]);
const views = () => events().filter((e) => e.type === 'block_view');
const advance = (ms: number) => vi.advanceTimersByTime(ms);
const rect = (el: Element, top: number, height: number, left = 0, width = W) => {
  el.getBoundingClientRect = () => ({ top, left, width, height, bottom: top + height, right: left + width }) as DOMRect;
};
/** ブラウザは observe 直後に必ず 1 回通知する。まだ見えていない状態から始める。 */
const settle = () => io().targets.forEach((el) => io().fire(el, false));
const see = (el: Element) => io().fire(el, true);
const unsee = (el: Element) => io().fire(el, false);
const fire = (type: string) => window.dispatchEvent(new Event(type));
const scrollTo = (y: number) => {
  Object.defineProperty(window, 'scrollY', { value: y, configurable: true, writable: true });
  fire('scroll');
};
const setVisibility = (v: 'visible' | 'hidden') => {
  vis = v;
  document.dispatchEvent(new Event('visibilitychange'));
};
/** 要素（または始点〜終点）を選択する。 */
const select = (a: Element, b = a) => {
  const r = document.createRange();
  r.setStart(a.firstChild!, 0);
  r.setEnd(b.lastChild!, b.lastChild!.nodeType === 3 ? b.lastChild!.textContent!.length : b.lastChild!.childNodes.length);
  vi.stubGlobal('getSelection', () => ({ toString: () => r.toString(), anchorNode: r.startContainer, rangeCount: 1, getRangeAt: () => r }));
  return r;
};
const ids = async () => {
  for (const el of io().targets) see(el);
  setVisibility('hidden');
  return views().map((v) => v.data.b as string);
};

async function boot(html: string, attrs: Record<string, string> = { 'data-v': '2' }, store?: object) {
  vis = 'visible';
  document.body.innerHTML = html;
  sessionStorage.clear();
  if (store) sessionStorage.setItem('_ubt', JSON.stringify(store));
  delete (window as any).__ubt;
  key = 'pk_test_' + ++n;
  const script = document.createElement('script');
  script.src = 'https://cdn.example.com/v2/tracker.js';
  script.setAttribute('data-key', key);
  script.setAttribute('data-endpoint', 'https://app.example.com/api/v1/ingest');
  Object.entries(attrs).forEach(([k, v]) => script.setAttribute(k, v));
  vi.resetModules();
  (globalThis as any).__V2__ = true;
  core = await import('./core');
  core.start(script);
  advance(1);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'], now: T0 });
  all = [];
  observers = [];
  reply = () => ({ ok: true });
  beaconOk = fetchOk = httpOk = true;
  vis = 'visible';
  history.replaceState(null, '', '/lp');
  Object.defineProperty(window, 'scrollY', { value: 0, configurable: true, writable: true });
  Object.defineProperty(window, 'innerWidth', { value: W, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: H, configurable: true });
  Object.defineProperty(document, 'visibilityState', { get: () => vis, configurable: true });
  Object.defineProperty(document.documentElement, 'scrollHeight', { value: 10_000, configurable: true });
  document.documentElement.lang = 'ja';
  document.documentElement.className = '';
  document.hasFocus = () => true;
  document.elementFromPoint = () => null;
  (window as any).requestIdleCallback = undefined;
  vi.stubGlobal('IntersectionObserver', FakeIO);
  (window as any).IntersectionObserver = FakeIO;
  vi.stubGlobal(
    'Blob',
    class {
      raw: string;
      type: string;
      constructor(p: string[], o: { type: string }) {
        this.raw = p.join('');
        this.type = o.type;
      }
    },
  );
  Object.defineProperty(navigator, 'sendBeacon', {
    configurable: true,
    value: (_u: string, b: any) => {
      if (!beaconOk) return false;
      all.push({ via: 'beacon', type: b.type, raw: b.raw, json: JSON.parse(b.raw) });
      return true;
    },
  });
  vi.stubGlobal('fetch', async (_u: string, i: any) => {
    const isMap = String(_u).endsWith('/content-map');
    if (!isMap) expect(i.keepalive).toBe(true);
    if (!fetchOk) throw new Error('offline');
    all.push({ via: 'fetch', type: i.headers['Content-Type'], raw: i.body, json: JSON.parse(i.body) });
    const asked: string[] = JSON.parse(i.body).maps ?? [];
    return { ok: httpOk, json: async () => reply(asked) };
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('有効化', () => {
  it('v2 のファイルは data-v="2" が無ければ動かない', async () => {
    for (const attrs of [{}, { 'data-v': '1' }, { 'data-v': '' }]) {
      await boot('<section id="hero"></section>', attrs as Record<string, string>);
      advance(5000);
      expect(observers).toHaveLength(0);
      expect(sent()).toHaveLength(0);
    }
  });

  it('IntersectionObserver が無い環境では v2 は動かない', async () => {
    (window as any).IntersectionObserver = undefined;
    await boot('<section id="hero"></section>');
    advance(5000);
    expect(sent()).toHaveLength(0);
  });

  it('threshold は仕様どおり', async () => {
    await boot('<section id="hero"></section>');
    expect(io().opts.threshold).toEqual([0, 0.25, 0.5, 0.75, 1]);
  });
});

describe('block_view', () => {
  beforeEach(async () => {
    await boot('<section id="hero">a</section><section id="pricing">b</section>');
    rect($('#hero'), 0, 400);
    rect($('#pricing'), 400, 800);
    settle();
  });

  it('0.2 秒の素通りも記録し、スキーマに合う', () => {
    advance(1000);
    scrollTo(100);
    see($('#pricing'));
    advance(200);
    scrollTo(1500);
    rect($('#pricing'), -1100, 800);
    unsee($('#pricing'));
    setVisibility('hidden');
    const [v] = views();
    expect(v).toMatchObject({ type: 'block_view', path: '/lp', t: 1001 });
    expect(v.data).toEqual({ b: 'pricing', m: expect.stringMatching(/^[0-9a-z]{11}$/), s: 1001, e: 1201, a: 200, r: 50, c: 50, in: 'd', out: 'd' });
    expect(BlockViewDataSchema.safeParse(v.data).success).toBe(true);
    expect(IngestPayloadSchema.safeParse(sent().at(-1)!.json).success).toBe(true);
  });

  it('再入場は合算せず別レコードにし、出入りの向きを持つ', () => {
    scrollTo(100);
    see($('#hero'));
    advance(300);
    scrollTo(900);
    unsee($('#hero'));
    advance(2000);
    scrollTo(50);
    see($('#hero'));
    advance(700);
    setVisibility('hidden');
    expect(views().map((v) => [v.data.e - v.data.s, v.data.in, v.data.out])).toEqual([
      [300, 'd', 'd'],
      [700, 'u', 'x'],
    ]);
  });

  it('最初から見えていたブロックは、スクロール直後でも x', () => {
    document.body.insertAdjacentHTML('beforeend', '<section id="late"></section>');
    scrollTo(100);
    core.check();
    advance(5000);
    scrollTo(200);
    see($('#late'));
    setVisibility('hidden');
    expect(views()[0].data).toMatchObject({ b: 'late', in: 'x' });
  });

  it('スクロールによらない出入りは x', () => {
    scrollTo(10);
    advance(1001);
    see($('#hero'));
    advance(100);
    unsee($('#hero'));
    setVisibility('hidden');
    expect(views()[0].data).toMatchObject({ in: 'x', out: 'x' });
  });

  it('画面より高いブロックは r が 100 にならず、c が 100 になる（通知が無くてもスクロール中に測る）', () => {
    rect($('#pricing'), 790, 4000);
    see($('#pricing'));
    rect($('#pricing'), -1000, 4000);
    scrollTo(1790);
    advance(300);
    setVisibility('hidden');
    expect(views()[0].data).toMatchObject({ b: 'pricing', r: 20, c: 100 });
  });

  it('横幅も占有率に入る', () => {
    rect($('#hero'), 0, 400, 0, W / 2);
    see($('#hero'));
    setVisibility('hidden');
    expect(views()[0].data).toMatchObject({ r: 100, c: 25 });
  });

  it('SPA 遷移で旧パスのまま閉じ、ブロックを探し直す。同じパスの遷移では閉じない', () => {
    see($('#hero'));
    advance(1000);
    history.pushState(null, '', '/lp?q=1#pricing');
    advance(400);
    expect(io().targets.has($('#hero'))).toBe(true);
    history.pushState(null, '', '/next');
    document.body.innerHTML = '<section id="hero">new</section>';
    advance(400);
    see($('#hero'));
    advance(100);
    setVisibility('hidden');
    expect(views().map((v) => [v.path, v.data.b])).toEqual([
      ['/lp', 'hero'],
      ['/next', 'hero'],
    ]);
    expect(views()[0].data.e).toBe(1401);
  });

  it('後から増えたブロックを拾い、消えたブロックは閉じる', () => {
    see($('#hero'));
    $('#hero').remove();
    document.body.insertAdjacentHTML('beforeend', '<section id="late">c</section>');
    advance(5000);
    see($('#late'));
    setVisibility('hidden');
    expect(views().map((v) => v.data.b)).toEqual(['hero', 'late']);
  });

  it('30 分無操作の後の操作で、開いている露出を旧セッションに閉じてから新セッションで開き直す', () => {
    see($('#hero'));
    advance(31 * 60_000);
    fire('pointermove');
    advance(1000);
    setVisibility('hidden');
    const bySid = sent().filter((s) => s.json.events.some((e: any) => e.type === 'block_view'));
    expect(new Set(bySid.map((s) => s.json.session_id)).size).toBe(2);
    expect(views().map((v) => [v.data.s, v.data.e, v.data.a])).toEqual([
      [1, 31 * 60_000 + 1, 29_999], // 最後の操作（読み込み）は露出の 1ms 前
      [0, 1000, 1000],
    ]);
  });

  it('無操作のまま隠れても新しいセッションを始めない', () => {
    see($('#hero'));
    advance(31 * 60_000);
    setVisibility('hidden');
    expect(new Set(views().map((v) => v.data.b))).toEqual(new Set(['hero']));
    const sid = sent()[0]!.json.session_id;
    expect(sent().find((s) => s.json.events.some((e: any) => e.type === 'block_view'))!.json.session_id).toBe(sid);
  });
});

describe('active_ms', () => {
  beforeEach(async () => {
    await boot('<section id="a"></section><section id="b"></section>');
    advance(999);
  });
  const run = (idle: number) => {
    fire('pointerdown');
    see($('#a'));
    advance(idle);
    unsee($('#a'));
    setVisibility('hidden');
    return views()[0].data.a;
  };

  it.each([
    [29_999, 29_999],
    [30_000, 30_000],
    [30_001, 30_000],
    [90_000, 30_000],
  ])('放置の境界: %i ms → %i ms', (idle, a) => expect(run(idle)).toBe(a));

  it.each(['scroll', 'wheel', 'pointermove', 'keydown', 'touchmove'])('%s で再開し、放置していた間は数えない', (ev) => {
    fire('pointerdown');
    see($('#a'));
    advance(40_000);
    fire(ev);
    advance(5_000);
    unsee($('#a'));
    setVisibility('hidden');
    expect(views()[0].data.a).toBe(35_000);
  });

  it('hidden の間は数えない。隠れた時点で閉じ、戻ったら開き直す', () => {
    fire('pointerdown');
    see($('#a'));
    advance(1_000);
    setVisibility('hidden');
    advance(10_000);
    setVisibility('visible');
    advance(2_000);
    setVisibility('hidden');
    expect(views().map((v) => [v.data.e - v.data.s, v.data.a, v.data.out])).toEqual([
      [1_000, 1_000, 'x'],
      [2_000, 2_000, 'x'],
    ]);
  });

  it('非表示の間に通知が来ても開かない', () => {
    setVisibility('hidden');
    see($('#a'));
    advance(5_000);
    unsee($('#a'));
    setVisibility('visible');
    setVisibility('hidden');
    expect(views()).toHaveLength(0);
  });

  it('visibilitychange と pagehide が続いても二重に送らず、pageshow（bfcache）で開き直す', () => {
    see($('#a'));
    advance(100);
    fire('pagehide');
    fire('pagehide');
    expect(views()).toHaveLength(1);
    fire('pageshow');
    advance(100);
    fire('pagehide');
    expect(views()).toHaveLength(2);
  });

  it('window の blur は除外しない', () => {
    fire('pointerdown');
    see($('#a'));
    fire('blur');
    advance(3_000);
    setVisibility('hidden');
    expect(views()[0].data.a).toBe(3_000);
  });

  it('同時に見えているブロックにはそれぞれ加算する', () => {
    fire('pointerdown');
    see($('#a'));
    advance(1_000);
    see($('#b'));
    advance(1_000);
    setVisibility('hidden');
    expect(views().map((v) => [v.data.b, v.data.a])).toEqual([
      ['a', 2_000],
      ['b', 1_000],
    ]);
  });
});

describe('背景タブ', () => {
  it('30 秒以上隠れて戻っても、操作するまでは数えない（復帰は操作とみなさない）', async () => {
    await boot('<section id="a"></section>');
    see($('#a'));
    setVisibility('hidden');
    advance(40_000);
    setVisibility('visible');
    advance(2_000);
    fire('pointermove');
    advance(3_000);
    setVisibility('hidden');
    expect(views().at(-1).data.a).toBe(3_000);
  });

  it('見えないまま開かれたタブは、初めて見えた時から数える', async () => {
    await boot('<section id="a"></section>');
    vis = 'hidden';
    vi.resetModules();
    delete (window as any).__ubt;
    const s = document.createElement('script');
    s.setAttribute('data-key', (key = 'pk_test_' + ++n));
    s.setAttribute('data-endpoint', 'https://app.example.com/api/v1/ingest');
    s.setAttribute('data-v', '2');
    (await import('./core')).start(s);
    advance(60_000);
    see($('#a'));
    setVisibility('visible');
    advance(2_000);
    setVisibility('hidden');
    expect(views().map((v) => v.data.a)).toEqual([2_000]);
  });
});

describe('block_id', () => {
  it('data-mt-block → data-track-section → id の順', async () => {
    await boot(`<section data-mt-block="m" data-track-section="t" id="i"></section>
      <section data-track-section="t" id="i2"></section><section id="i3"></section>`);
    expect(await ids()).toEqual(['m', 't', 'i3']);
  });

  it('重複は出現順に -2, -3。64 文字に収める', async () => {
    const long = 'x'.repeat(70);
    await boot(
      `<section data-mt-block="card"></section>`.repeat(3) + `<section data-mt-block="${long}"></section>`.repeat(11),
    );
    const got = await ids();
    expect(got.slice(0, 3)).toEqual(['card', 'card-2', 'card-3']);
    expect(got[3]).toBe('x'.repeat(64));
    expect(got[4]).toBe('x'.repeat(62) + '-2');
    expect(got[12]).toBe('x'.repeat(61) + '-10');
    expect(new Set(got).size).toBe(14);
    expect(got.every((b) => b.length <= 64)).toBe(true);
  });

  it('見出しと同名内の順番のハッシュ。class と本文には依存しない', async () => {
    const html = (c: string, body: string) =>
      `<section class="${c}"><h2>料金</h2><p>${body}</p></section><section><h2>料金</h2></section>`;
    await boot(html('a', '1'));
    const first = await ids();
    await boot('<div></div>' + html('b', '2'));
    const second = await ids();
    expect(first).toHaveLength(2);
    expect(first[0]).toMatch(/^[0-9a-z]{11}$/);
    expect(first[0]).not.toBe(first[1]);
    expect(second).toEqual(first);
  });

  it('見出しの無い箱は構造パスのハッシュ', async () => {
    await boot('<main><div>a</div><div>b</div></main>');
    const got = await ids();
    expect(new Set(got).size).toBe(2);
    expect(got.every((b) => /^[0-9a-z]{11}$/.test(b))).toBe(true);
  });

  it('属性値もマスクし、制御・不可視文字を除く', async () => {
    await boot(`<section data-mt-block="taro@example.com"></section><section data-mt-block="a​b️"></section>`);
    expect(await ids()).toEqual(['[EMAIL]', 'ab']);
  });

  it('不可視文字を挟んだメールもマスクする', async () => {
    await boot('<section data-mt-block="ta\u200bro@exam\u202eple.com"></section>');
    expect(await ids()).toEqual(['[EMAIL]']);
  });

  it('切り詰めで絵文字を割らない', async () => {
    const id = 'x'.repeat(61) + '😀y';
    await boot(`<section data-mt-block="${id}"></section>`.repeat(2));
    const got = await ids();
    expect(got).toEqual([id, 'x'.repeat(61) + '-2']);
  });

  it('改行は空白にし、切り詰めた末尾の空白を残さない', async () => {
    await boot(`<section data-mt-block="a\nb"></section><section data-mt-block="${'x'.repeat(62)} 😀"></section>`);
    expect(await ids()).toEqual(['a b', 'x'.repeat(62)]);
  });

  it('body や html に属性があっても落ちない', async () => {
    document.documentElement.setAttribute('data-mt-block', '');
    await boot('<section id="a"></section>');
    expect(await ids()).toContain('a');
    document.documentElement.removeAttribute('data-mt-block');
  });
});

describe('ブロックの抽出', () => {
  const targets = () => [...io().targets];

  it('フォーム・主要 CTA・article を対象にし、data-mt-ignore の中は外す', async () => {
    await boot(`<article id="ar"></article><form id="f"><button id="s">送信</button></form>
      <a href="/x" id="plain">x</a><a data-track-conversion="signup" id="cta">申込</a>
      <div data-mt-ignore><section id="ig"></section></div>`);
    expect(targets().map((e) => e.id).sort()).toEqual(['ar', 'cta', 'f', 's']);
  });

  it('見出しで区切られた範囲は次の見出しの手前まで。一部が見えていれば露出中', async () => {
    await boot(`<div><h2 id="h1">A</h2><p id="p1">1</p><p id="p2">2</p><h2 id="h2">B</h2><p id="p3">3</p></div>`);
    expect(targets().map((e) => e.id)).toEqual(['h1', 'p1', 'p2', 'h2', 'p3']);
    rect($('#h1'), -100, 100);
    rect($('#p1'), 0, 200);
    rect($('#p2'), 200, 100);
    see($('#h1'));
    see($('#p1'));
    unsee($('#h1'));
    advance(100);
    unsee($('#p1'));
    setVisibility('hidden');
    expect(views()).toHaveLength(1);
    expect(views()[0].data).toMatchObject({ b: 'h1', r: 75 });
  });

  it('範囲の中の data-mt-ignore は除き、後から増えた兄弟要素は足す', async () => {
    await boot('<div><h2 id="h1">A</h2><p id="ig" data-mt-ignore></p></div><h2 id="h2">B</h2>');
    expect(targets().map((e) => e.id)).not.toContain('ig');
    await boot('<div id="w"><h2 id="h1">A</h2><h2 id="h2">B</h2></div>');
    $('#w').insertAdjacentHTML('beforeend', '<p id="p"></p><p id="q" data-mt-ignore></p>');
    advance(5_000);
    expect(targets().map((e) => e.id)).toEqual(['h1', 'h2', 'p']);
    see($('#p'));
    advance(1_000);
    $('#p').remove();
    advance(4_000);
    const closed = Date.now() - T0;
    advance(60_000);
    setVisibility('hidden');
    expect(views().map((v) => v.data.b)).toEqual(['h2']);
    expect(views()[0].data.e).toBeLessThanOrEqual(closed); // 消えた時点の再走査で閉じる
  });

  it('data-mt-ignore の中の見出しは、外側の箱をブロックにせず、ハッシュにも使わない', async () => {
    await boot('<div id="o"><div data-mt-ignore><h2>秘密</h2></div></div>');
    expect(targets()).toHaveLength(0);
    const html = (s: string) => `<section><div data-mt-ignore><h2>${s}</h2></div></section>`;
    await boot(html('A'));
    const a = await ids();
    await boot(html('B'));
    expect(await ids()).toEqual(a);
  });

  it('明示指定した見出しは、外側の箱と重ねない', async () => {
    await boot('<div id="o"><h2 id="h" data-mt-block="x">A</h2></div>');
    expect(targets().map((e) => e.id)).toEqual(['h']);
  });

  it('カードは見出しを 1 つだけ含む最大の箱。section の唯一の見出しは重ねない', async () => {
    await boot(`<section id="s1"><div><h2>料金</h2></div></section>
      <div id="grid"><div id="c1"><div><h3>A</h3></div><p>1</p></div><div id="c2"><h3>B</h3></div></div>`);
    expect(targets().map((e) => e.id)).toEqual(['s1', 'c1', 'c2']);
  });

  it(`${CONTENT_MAP_MAX_BLOCKS} 件まで。明示指定は後ろにあっても残る`, async () => {
    await boot('<section></section>'.repeat(100) + '<button data-mt-block="last"></button>');
    expect(io().targets.size).toBe(CONTENT_MAP_MAX_BLOCKS);
    expect(io().targets.has($('button'))).toBe(true);
  });
});

describe('送信', () => {
  const fill = (k = 1, txt = 'x') => {
    for (let i = 0; i < k; i++) core.track('click', { txt: txt + i });
  };

  it('v: 2・text/plain。定期は fetch(keepalive)、離脱は sendBeacon', async () => {
    await boot('<section id="a"></section>');
    advance(5_000);
    see($('#a'));
    setVisibility('hidden');
    expect(sent().map((s) => [s.via, s.json.v, s.json.batch_seq])).toEqual([
      ['fetch', 2, 1],
      ['beacon', 2, 2],
    ]);
    for (const s of sent()) {
      expect(s.type).toMatch(/^text\/plain/);
      expect(IngestPayloadSchema.safeParse(s.json).success).toBe(true);
    }
  });

  it('送信間隔は 30 秒まで 5 秒、3 分まで 15 秒、以降 60 秒。定期は 26 バッチで止まる', async () => {
    await boot('');
    for (let i = 0; i < 1200; i++) {
      fill();
      advance(1_000);
    }
    const at = sent().map((s) => Math.round((s.json.sent_at - T0) / 1000));
    expect(at).toEqual([
      ...[5, 10, 15, 20, 25, 30],
      ...[45, 60, 75, 90, 105, 120, 135, 150, 165, 180],
      ...[240, 300, 360, 420, 480, 540, 600, 660, 720, 780],
    ]);
    expect(sent().every((s) => s.via === 'fetch')).toBe(true);
  });

  it('離脱 4 バッチを予約し、閉じた露出 → 操作 → その他の順に送り、残りを truncated に残す', async () => {
    const now = Date.now();
    await boot('<section id="a"></section>', { 'data-v': '2' }, { i: crypto.randomUUID(), s: now, l: now, q: 26 });
    for (let i = 0; i < 10; i++) core.track('section_view', { sec: 'z' });
    fill(450);
    advance(200_000);
    expect(sent()).toHaveLength(0);
    see($('#a'));
    advance(100);
    setVisibility('hidden');
    expect(sent().map((s) => [s.via, s.json.batch_seq, s.json.events.length])).toEqual([
      ['beacon', 27, 100],
      ['beacon', 28, 100],
      ['beacon', 29, 100],
      ['beacon', 30, 100],
    ]);
    expect(events()[0].type).toBe('block_view');
    expect(events().slice(1).every((e) => e.type === 'click')).toBe(true);
    const extra = events().filter((e) => e.data.truncated);
    expect(extra).toHaveLength(1);
    expect(extra[0]).toBe(events().at(-1));
    expect(extra[0].data.truncated).toBeGreaterThanOrEqual(61); // 450 + 1 + 10 - 400
    fill(5);
    setVisibility('visible');
    setVisibility('hidden');
    expect(sent()).toHaveLength(4);
  });

  it('1 バッチは UTF-8 32KB まで（日本語は 1 文字 3 バイトで数える）', async () => {
    await boot('');
    fill(90, 'あ'.repeat(300));
    advance(5_000);
    expect(sent().length).toBeGreaterThan(1);
    for (const s of sent()) expect(new TextEncoder().encode(s.raw).length).toBeLessThanOrEqual(BATCH_MAX_BYTES);
    expect(events().filter((e) => e.type === 'click')).toHaveLength(90);
  });

  it.each(['通信エラー', 'HTTP エラー'])('送信に失敗した件数を次の離脱バッチに残す（%s）', async (kind) => {
    await boot('<section id="a"></section>');
    fill(3);
    if (kind === '通信エラー') fetchOk = false;
    else httpOk = false;
    advance(5_000);
    for (let i = 0; i < 5; i++) await Promise.resolve();
    see($('#a'));
    setVisibility('hidden');
    expect(events().at(-1).data.truncated).toBe(4); // session_start + click 3
  });

  it('CV は fetch で即時に送り、sendBeacon が false なら離脱も fetch に切り替える', async () => {
    await boot('<section id="a"></section>');
    (window as any).trackConversion('signup');
    expect(sent().map((s) => s.via)).toEqual(['fetch']);
    beaconOk = false;
    see($('#a'));
    setVisibility('hidden');
    expect(sent().map((s) => s.via)).toEqual(['fetch', 'fetch']);
    expect(views()).toHaveLength(1);
  });

  it('popstate でパスが変わったら旧パスのまま閉じる', async () => {
    await boot('<section id="a"></section>');
    see($('#a'));
    history.replaceState(null, '', '/back');
    fire('popstate');
    advance(400);
    setVisibility('hidden');
    expect(views().map((v) => v.path)).toEqual(['/lp']);
  });

  it('欠落の累計は MPA 遷移を跨いで引き継ぐ', async () => {
    const t = Date.now();
    await boot('<section id="a"></section>', { 'data-v': '2' }, { i: crypto.randomUUID(), s: t, l: t, q: 3, x: 7 });
    see($('#a'));
    setVisibility('hidden');
    expect(events().at(-1).data.truncated).toBe(7);
  });

  it('欠落が無ければ truncated を付けない', async () => {
    await boot('<section id="a"></section>');
    see($('#a'));
    setVisibility('hidden');
    expect(sent()[0]!.raw).not.toContain('truncated');
  });

  it('入力値・本文・見出しの文字列を block_view に含めない', async () => {
    await boot(
      `<form id="f"><h2>MARK-heading</h2><input id="i" name="n"><textarea>MARK-area</textarea><p contenteditable>MARK-edit</p></form>`,
    );
    ($('#i') as HTMLInputElement).value = 'MARK-input';
    for (const el of io().targets) see(el);
    advance(5_000);
    setVisibility('hidden');
    expect(views().length).toBeGreaterThan(0);
    expect(JSON.stringify(views())).not.toContain('MARK');
  });
});

describe('Content Map', () => {
  const PUB = { 'data-v': '2', 'data-content': 'public' };
  /** 定期送信 → need → Content Map の送信まで進める。 */
  const exchange = async () => {
    reply = (asked) => ({ ok: true, need: asked });
    advance(5_000);
    await settleNet();
  };
  const blocksOf = () => mapsSent().at(-1)!.json.blocks as any[];

  it('need にある版だけを、サーバーと同じハッシュ・text/plain で 1 回だけ送る', async () => {
    await boot('<section id="a"><h2>料金</h2><p>月額 9,800円</p><a>申し込む</a></section>', PUB);
    await exchange();
    expect(sent()[0]!.json.maps).toHaveLength(1);
    expect(IngestPayloadSchema.safeParse(sent()[0]!.json).success).toBe(true);
    const [m] = mapsSent();
    expect(m!.type).toMatch(/^text\/plain/);
    const j = ContentMapPayloadSchema.parse(m!.json);
    expect(j.structure_hash).toBe(structureHash(j.path, j.blocks));
    expect(j.map_hash).toBe(mapHash(j.structure_hash, j.blocks));
    expect(j.map_hash).toBe(sent()[0]!.json.maps[0]);
    expect(j.blocks).toEqual([{ b: 'a', heading: '料金', txt: '料金 月額 9,800円 申し込む', cta: ['申し込む'], attr: 'a' }]);
    see($('#a'));
    setVisibility('hidden');
    expect(views()[0].data.m).toBe(j.map_hash);
    core.track('click', { txt: 'x' });
    setVisibility('visible');
    advance(10_000);
    await settleNet();
    expect(sent().at(-1)!.json.maps).toEqual([]);
    expect(mapsSent()).toHaveLength(1);
  });

  it('保存済み（need に無い）なら送らない。離脱の送信では尋ねない', async () => {
    await boot('<section id="a">x</section>', PUB);
    reply = () => ({ ok: true, need: [] });
    advance(5_000);
    await settleNet();
    expect(mapsSent()).toHaveLength(0);
    await boot('<section id="a">x</section>', PUB);
    see($('#a'));
    setVisibility('hidden');
    expect(sent()[0]!.json.maps).toEqual([]);
  });

  it.each([
    ['通信エラー', () => (fetchOk = false)],
    ['HTTP エラー', () => (httpOk = false)],
    ['読めない応答', () => (reply = () => Promise.reject(new Error('not json')))],
  ])('%s のときは次の定期送信で尋ね直す', async (_l, fail) => {
    await boot('<section id="a">x</section>', PUB);
    fail();
    advance(5_000);
    await settleNet();
    expect(mapsSent()).toHaveLength(0);
    fetchOk = httpOk = true;
    core.track('click', { txt: 'x' });
    await exchange();
    expect(mapsSent()).toHaveLength(1);
  });

  it('クォータ超過（need なし）なら送らず、尋ね直さない', async () => {
    await boot('<section id="a">x</section>', PUB);
    reply = () => ({ ok: true, dropped: 'quota_exceeded' });
    advance(5_000);
    await settleNet();
    core.track('click', { txt: 'x' });
    await exchange();
    expect(mapsSent()).toHaveLength(0);
  });

  it.each([undefined, 'allowlist', '', 'PUBLIC'])('data-content=%s は許可リスト方式（見出し・文言・属性を送らず、長さだけ）', async (mode) => {
    await boot(
      '<section id="a" aria-label="MARK"><h2>MARK見出し</h2><button>MARK</button>MARK</section>',
      mode === undefined ? { 'data-v': '2' } : { 'data-v': '2', 'data-content': mode },
    );
    await exchange();
    expect(mapsSent()[0]!.raw).not.toContain('MARK');
    expect(blocksOf()[0]).toEqual({ b: 'a', len: 15 });
  });

  it('data-mt-content=allow の中だけを読む（その中の除外要素は読まない）', async () => {
    await boot(`<section id="a"><h2>MARK見出し</h2><p>MARK氏名</p>
      <div data-mt-content="allow"><h3>公開見出し</h3><p>公開本文</p><a>公開リンク</a><p data-mt-ignore>MARK</p><p contenteditable>MARK</p></div>
      <a>MARKリンク</a></section>`);
    await exchange();
    expect(mapsSent()[0]!.raw).not.toContain('MARK');
    const a = blocksOf().find((x) => x.b === 'a');
    expect(a).toEqual({ b: 'a', heading: '公開見出し', txt: '公開見出し 公開本文 公開リンク', cta: ['公開リンク'] });
  });

  it('data-content=off は文言もハッシュも作らない', async () => {
    await boot('<section id="a">MARK</section>', { 'data-v': '2', 'data-content': 'off' });
    see($('#a'));
    await exchange();
    setVisibility('hidden');
    expect(mapsSent()).toHaveLength(0);
    expect(views()[0].data).not.toHaveProperty('m');
    expect(sent().every((x) => !x.json.maps.length)).toBe(true);
  });

  it('PII の負のテスト: public でも除外要素の文字列はどの送信にも出ない', async () => {
    const EXCLUDED = [
      '<input placeholder="MARK" value="MARK">',
      '<textarea>MARK</textarea>',
      '<select><option>MARK</option></select>',
      '<datalist><option>MARK</option></datalist>',
      '<p contenteditable="true">MARK</p>',
      '<div role="textbox">MARK</div>',
      '<script type="text/template">MARK</script>',
      '<style>.MARK{}</style>',
      '<noscript>MARK</noscript>',
      '<template><p>MARK</p></template>',
      '<iframe>MARK</iframe>',
      '<svg><title>MARK</title><text>MARK</text></svg>',
      '<canvas>MARK</canvas>',
      '<p hidden>MARK</p>',
      '<p aria-hidden="true">MARK</p>',
      '<p style="display:none">MARK</p>',
      '<p style="visibility:hidden">MARK</p>',
      '<div data-mt-ignore><p>MARK</p><button>MARK</button><a>MARK</a></div>',
      '<!-- MARK -->',
      '<form><label>MARK</label><input autocomplete="billing CC-number"><button>MARK</button></form>',
    ];
    await boot(`<main><section id="a"><p>本文</p>${EXCLUDED.join('')}</section></main>`, PUB);
    ($('input') as HTMLInputElement).value = 'MARK';
    ($('textarea') as HTMLTextAreaElement).value = 'MARK';
    for (const el of io().targets) see(el);
    await exchange();
    setVisibility('hidden');
    expect(blocksOf().find((x) => x.b === 'a').txt).toBe('本文');
    for (const x of [...sent(), ...mapsSent()]) expect(x.raw).not.toContain('MARK');
  });

  it('除外領域・非表示の祖先の中にあるブロックは読まない', async () => {
    await boot(
      '<div style="display:none"><section id="a">MARK</section></div><div aria-hidden="true"><section id="b">MARK</section></div>',
      PUB,
    );
    await exchange();
    expect(blocksOf()).toEqual([
      { b: 'a', len: 0 },
      { b: 'b', len: 0 },
    ]);
  });

  it('マスク → 切り詰め → ハッシュの順。サーバーの再サニタイズで変わらない', async () => {
    await boot(
      `<section id="a" data-testid="mail taro@example.com"><h2>連絡 ta\u200bro@example.com</h2><p>〒100-0001 090-1234-5678 token=abc ${'あ'.repeat(700)}</p><a>taro@example.com</a></section>`,
      PUB,
    );
    await exchange();
    const raw = mapsSent()[0]!.raw;
    expect(raw).not.toMatch(/taro|1234|0001|abc/);
    const [a] = blocksOf();
    expect(a.heading).toBe('連絡 [EMAIL]');
    expect(a.txt).toHaveLength(600);
    expect(a.attr).toBe('mail [EMAIL]');
    expect(sanitizeText(a.txt, 600)).toBe(a.txt);
  });

  it('先頭の見出しが非表示なら、その属性も送らない', async () => {
    await boot('<h2 id="a" style="display:none" aria-label="MARK" data-testid="MARK">MARK</h2><p>本文</p>', PUB);
    await exchange();
    expect(mapsSent()[0]!.raw).not.toContain('MARK');
    expect(blocksOf()[0].txt).toBe('本文');
  });

  it('見出しの中の除外要素は block_id のハッシュにも入れない', async () => {
    const id = async (inner: string) => {
      await boot(`<section><h2>ようこそ${inner}</h2></section>`, PUB);
      await exchange();
      return blocksOf()[0].b;
    };
    expect(await id('<span data-mt-ignore>MARK</span>')).toBe(await id('<span data-mt-ignore>別の名前</span>'));
  });

  it('見出しと属性だけで 48KB を超えても、上限内・スキーマどおりに収める', async () => {
    const block = (i: number) =>
      `<section data-mt-block="${i + '枠'.repeat(60)}" data-testid="${'属'.repeat(80)}"><h2>${'見'.repeat(100)}</h2>${`<a>${'リ'.repeat(50)}</a>`.repeat(12)}</section>`;
    await boot(Array.from({ length: 80 }, (_, i) => block(i)).join(''), PUB);
    await exchange();
    const m = mapsSent()[0]!;
    expect(new TextEncoder().encode(m.raw).length).toBeLessThanOrEqual(CONTENT_MAP_MAX_BYTES);
    const j = ContentMapPayloadSchema.parse(m.json);
    expect(j.blocks.every((b) => b.txt && b.heading && !b.attr && !b.cta)).toBe(true);
    expect(j.map_hash).toBe(mapHash(j.structure_hash, j.blocks));
  });

  it.each([null, { need: 1 }, 'x'])('想定外の応答 %j でも例外を漏らさない', async (body) => {
    const errs: unknown[] = [];
    const on = (e: unknown) => errs.push(e);
    process.on('unhandledRejection', on);
    await boot('<section id="a">x</section>', PUB);
    reply = () => body;
    advance(5_000);
    await settleNet();
    vi.useRealTimers();
    await new Promise((r) => setTimeout(r, 5));
    vi.useFakeTimers();
    process.off('unhandledRejection', on);
    expect(errs).toEqual([]);
    expect(mapsSent()).toHaveLength(0);
  });

  it('48KB を超えたら本文から切って truncated を付け、全件をスキーマどおり送る', async () => {
    await boot(`<section><h2>${'見'.repeat(100)}</h2><p>${'あ'.repeat(700)}</p>${`<a>${'リ'.repeat(50)}</a>`.repeat(12)}</section>`.repeat(80), PUB);
    await exchange();
    const m = mapsSent()[0]!;
    expect(new TextEncoder().encode(m.raw).length).toBeLessThanOrEqual(CONTENT_MAP_MAX_BYTES);
    const j = ContentMapPayloadSchema.parse(m.json);
    expect(j.truncated).toBe(true);
    expect(j.blocks).toHaveLength(80);
    expect(j.map_hash).toBe(mapHash(j.structure_hash, j.blocks));
  });

  it('文言が変われば別の版になる。SPA 遷移後は新しいパスの版になる', async () => {
    await boot('<section id="a">1</section>', PUB);
    await exchange();
    $('#a').textContent = '2';
    core.track('click', { txt: 'x' });
    advance(5_000);
    core.track('click', { txt: 'x' });
    await exchange();
    history.pushState(null, '', '/next');
    advance(400);
    core.track('click', { txt: 'x' });
    await exchange();
    expect(mapsSent().map((m) => [m.json.path, m.json.blocks[0].txt])).toEqual([
      ['/lp', '1'],
      ['/lp', '2'],
      ['/next', '2'],
    ]);
    const [a, b, c] = mapsSent().map((m) => m.json);
    expect(a.structure_hash).toBe(b.structure_hash);
    expect(c.structure_hash).not.toBe(b.structure_hash);
  });

  it('表示が変わり続けても 1 ページ 20 版まで', async () => {
    await boot('<section id="a">0</section>', PUB);
    for (let i = 1; i < 40; i++) {
      $('#a').textContent = 'v' + i;
      core.track('click', { txt: 'x' });
      await exchange();
    }
    advance(120_000);
    await settleNet();
    expect(mapsSent().length).toBeLessThanOrEqual(20);
    expect(sent().every((s) => s.json.maps.length <= 20)).toBe(true);
  });

  it('見つけた時期によらず、ブロックは文書順に並ぶ', async () => {
    await boot('<section id="b">b</section>', PUB);
    document.body.insertAdjacentHTML('afterbegin', '<section id="a">a</section>');
    advance(5_000);
    core.track('click', { txt: 'x' });
    await exchange();
    expect(blocksOf().map((x) => x.b)).toEqual(['a', 'b']);
  });
});

describe('ブラウザの自動翻訳', () => {
  const PUB = { 'data-v': '2', 'data-content': 'public' };
  const html = document.documentElement;
  const PAGE = '<section id="a"><h2>料金</h2><p id="p">月額</p><button id="b">申し込む</button></section>';
  const exchange = async () => {
    reply = (asked) => ({ ok: true, need: asked });
    advance(5_000);
    await settleNet();
  };
  /** Chrome の翻訳と同じく、文言を置き換えて html に印を付ける。 */
  const translate = (how: 'class' | 'lang') => {
    $('#p').textContent = 'TRANSLATED';
    $('#b').textContent = 'TRANSLATED';
    if (how === 'class') html.classList.add('translated-ltr');
    else html.lang = 'en';
  };
  const restore = () => {
    $('#p').textContent = '月額';
    $('#b').textContent = '申し込む';
    html.classList.remove('translated-ltr', 'translated-rtl');
    html.lang = 'ja';
  };

  it.each(['class', 'lang'] as const)('翻訳中（%s）は版を作らず送らない。露出・クリックは文言なしで送る', async (how) => {
    await boot(PAGE, PUB);
    await exchange();
    expect(mapsSent()).toHaveLength(1);
    translate(how);
    advance(5_000); // 定期の再走査（DOM が変わったので翻訳前なら新しい版になる）
    see($('#a'));
    ($('#b') as HTMLElement).click();
    await exchange();
    setVisibility('hidden');
    expect(mapsSent()).toHaveLength(1);
    expect(sent().slice(1).every((x) => !x.json.maps?.length)).toBe(true);
    expect(all.map((x) => x.raw).join()).not.toContain('TRANSLATED');
    const click = events().find((e) => e.type === 'click')!;
    expect(click.data).toMatchObject({ b: 'b', txt: '', attr: 'b' }); // ボタンは独立したブロック
    expect(click.data.heading).toBeUndefined();
    const view = views().find((v) => v.data.b === 'a')!;
    expect(view.data.m).toBeUndefined();
  });

  it('読み込み時から翻訳済み（translated-rtl）なら、最初から版を作らない', async () => {
    html.classList.add('translated-rtl');
    await boot(PAGE, PUB);
    await exchange();
    expect(sent()[0]!.json.maps).toEqual([]);
    expect(mapsSent()).toHaveLength(0);
  });

  it('許可領域（data-mt-content=allow）の文言も、翻訳中は送らない', async () => {
    await boot('<section id="a" data-mt-content="allow"><p id="p">月額</p><button id="b">申し込む</button></section>');
    translate('lang');
    ($('#b') as HTMLElement).click();
    setVisibility('hidden');
    expect(events().find((e) => e.type === 'click')!.data.txt).toBe('');
  });

  it('lang は正規化して比べる。翻訳を戻せば再び版を作る', async () => {
    html.lang = ' JA ';
    await boot(PAGE, PUB);
    html.lang = 'ja';
    await exchange();
    expect(mapsSent()).toHaveLength(1);
    translate('lang');
    await exchange();
    expect(mapsSent()).toHaveLength(1);
    restore();
    $('#p').textContent = '月額 9,800円';
    advance(5_000); // 再走査で新しい版を作る
    core.track('click', { txt: 'x' });
    await exchange();
    expect(mapsSent()).toHaveLength(2);
    expect(mapsSent()[1]!.json.blocks[0].txt).toContain('9,800円');
  });
});

describe('v2 で送らない種別', () => {
  it('section_view と form_friction を送らず、text_select の sec は block_id', async () => {
    document.elementFromPoint = () => $('#in');
    await boot('<section id="out"><h2>x</h2><article id="in"><p id="p">料金表</p></article><form><input id="i" name="n" required></form></section>');
    const i = $('#i');
    i.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    advance(6_000);
    i.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    i.dispatchEvent(new Event('invalid'));
    select($('#p'));
    document.dispatchEvent(new Event('mouseup'));
    advance(10);
    setVisibility('hidden');
    const types = events().map((e) => e.type);
    expect(types).not.toContain('section_view');
    expect(types).not.toContain('form_friction');
    expect(events().find((e) => e.type === 'text_select').data.sec).toBe('in');
  });
});

describe('マイクロ行動', () => {
  const PUB = { 'data-v': '2', 'data-content': 'public' };
  const of = (type: string) => events().filter((e) => e.type === type);
  const on = (el: Element, type: string, init: object = {}) => {
    const e = new Event(type, { bubbles: type !== 'invalid' }); // invalid はバブリングしない
    Object.entries(init).forEach(([k, v]) => Object.defineProperty(e, k, { value: v }));
    el.dispatchEvent(e);
  };
  const leave = () => {
    setVisibility('hidden');
    for (const e of events()) {
      const schema = (V2_DATA_SCHEMAS as any)[e.type];
      if (schema) expect(schema.strict().safeParse(e.data).error, e.type).toBeUndefined();
      else expect(TypedEventSchema.safeParse(e).error, e.type).toBeUndefined();
    }
  };
  /** :placeholder-shown を、値を読まずに制御する。 */
  const shownAs = (el: Element, empty: () => boolean) => {
    const m = el.matches.bind(el);
    el.matches = (s: string) => (s === ':placeholder-shown' ? empty() : m(s));
  };

  describe('scroll_turn', () => {
    it('反転した点だけを、位置と移動量つきで送る', async () => {
      await boot('<section id="a">x</section>');
      for (const y of [100, 500, 900]) scrollTo(y);
      advance(1000);
      for (const y of [700, 400]) scrollTo(y);
      advance(1000);
      scrollTo(450);
      leave();
      expect(of('scroll_turn').map((e) => e.data)).toEqual([
        { dir: 'u', y: 900, d: 900, n: 1 },
        { dir: 'd', y: 400, d: 500, n: 1 },
      ]);
      expect(of('scroll_turn').map((e) => e.t)).toEqual([1001, 2001]);
    });

    it.each([
      [249, 1, 3],
      [250, 3, 1],
    ])('%dms 間隔の連続反転', async (gap, count, n) => {
      await boot('<section id="a">x</section>');
      scrollTo(500);
      for (const y of [400, 500, 400]) {
        scrollTo(y);
        advance(gap);
      }
      leave();
      expect(of('scroll_turn')).toHaveLength(count);
      expect(of('scroll_turn')[0].data.n).toBe(n);
    });

    it('送信済みの記録には束ねない。端のバウンスと SPA 遷移は数えない', async () => {
      await boot('<section id="a">x</section>');
      scrollTo(500);
      advance(4_900);
      scrollTo(400);
      advance(120); // 定期送信
      scrollTo(450);
      history.pushState(null, '', '/b');
      scrollTo(0);
      scrollTo(-50);
      scrollTo(0);
      leave();
      expect(of('scroll_turn').map((e) => e.data.dir)).toEqual(['u', 'd']);
    });
  });

  describe('hover', () => {
    const over = (el: Element, pointerType = 'mouse') => on(el, 'pointerover', { pointerType });

    it.each([
      [199, 0],
      [200, 1],
    ])('%dms', async (ms, count) => {
      await boot('<section id="s"><button id="b"><span>申し込む</span></button><p>x</p></section>', PUB);
      over($('#b span'));
      advance(ms);
      over($('p'));
      leave();
      expect(of('hover')).toHaveLength(count);
      if (count) expect(of('hover')[0].data).toEqual({ b: 'b', txt: '申し込む', attr: 'b', tag: 'button', ms: 200 });
    });

    it('押した・タッチ・無視領域・操作できない要素は送らない。離脱時は閉じる', async () => {
      await boot('<button id="b">x</button><div data-mt-ignore><a id="i">x</a></div><p id="p">x</p><a id="z" href="#">y</a>', PUB);
      over($('#b'));
      advance(500);
      on($('#b'), 'pointerdown');
      over($('#p'));
      advance(500);
      over($('#b'), 'touch');
      advance(500);
      over($('#i'));
      advance(500);
      over($('#z'));
      advance(300);
      on($('#z'), 'pointerout', { relatedTarget: null });
      advance(300);
      leave();
      fire('pagehide');
      expect(of('hover').map((e) => [e.data.attr, e.data.ms])).toEqual([['z', 300]]);
    });
  });

  describe('tab', () => {
    it('blur → hidden → visible → focus を 1 件にまとめる', async () => {
      await boot('<section>x</section>');
      advance(1000);
      fire('blur');
      advance(10);
      setVisibility('hidden');
      document.hasFocus = () => false;
      advance(3000);
      setVisibility('visible');
      advance(50);
      expect(of('tab')).toHaveLength(0);
      document.hasFocus = () => true;
      fire('focus');
      leave();
      expect(of('tab').map((e) => [e.t, e.data])).toEqual([[1001, { how: 'hidden', ms: 3060 }]]);
    });

    it('blur だけの離席も記録し、30 分を超えても新しいセッションを作らない', async () => {
      await boot('<section>x</section>');
      fire('blur');
      advance(31 * 60_000);
      fire('focus');
      leave();
      expect(of('tab')[0].data).toEqual({ how: 'blur', ms: 31 * 60_000 });
      expect(new Set(sent().map((s) => s.json.session_id)).size).toBe(1);
    });
  });

  describe('field_*', () => {
    it('短いフォーカスも送り、入力の有無と空かどうかを値を読まずに持つ', async () => {
      await boot('<form id="f"><input id="a" name="mail" type="email" placeholder="例"><input id="b" name="note"><select id="c" name="pref" required></select></form>');
      shownAs($('#a'), () => false);
      on($('#a'), 'focusin');
      on($('#a'), 'input');
      advance(200);
      on($('#a'), 'focusout');
      on($('#b'), 'focusin');
      on($('#b'), 'focusout');
      leave();
      expect(of('field_focus').map((e) => e.data)).toEqual([
        { b: 'f', field: 'mail', ms: 200, typed: true, empty: false },
        { b: 'f', field: 'note', ms: 0, typed: false, empty: 'unknown' },
      ]);
    });

    it('required は validity.valueMissing で判定する', async () => {
      await boot('<form id="f"><input id="a" name="n" required></form>');
      Object.defineProperty($('#a'), 'willValidate', { value: true });
      Object.defineProperty($('#a'), 'validity', { value: { valueMissing: true } });
      on($('#a'), 'focusin');
      on($('#a'), 'focusout');
      leave();
      expect(of('field_focus')[0].data.empty).toBe(true);
    });

    it('入力後に空になったら field_clear。判定できない項目では送らない', async () => {
      await boot('<form id="f"><input id="a" name="a" placeholder="例"><input id="b" name="b"></form>');
      let empty = true;
      shownAs($('#a'), () => empty);
      on($('#a'), 'focusin');
      for (const v of [false, true, true, false, true]) {
        empty = v;
        on($('#a'), 'input');
      }
      on($('#a'), 'focusout');
      on($('#b'), 'focusin');
      on($('#b'), 'input');
      leave();
      expect(of('field_clear').map((e) => e.data)).toEqual([
        { b: 'f', field: 'a' },
        { b: 'f', field: 'a' },
      ]);
    });

    it('入力途中の離脱も 1 回だけ送り、30 分放置後でも新しいセッションを作らない', async () => {
      await boot('<form id="f"><input id="a" name="a"></form>');
      on($('#a'), 'focusin');
      advance(31 * 60_000);
      leave();
      fire('pagehide');
      expect(of('field_focus')).toHaveLength(1);
      expect(new Set(sent().map((s) => s.json.session_id)).size).toBe(1);
    });

    it('非表示の後の focusout で重複せず、フォーカスが移っていれば再開しない', async () => {
      await boot('<form id="f"><input id="a" name="a"><input id="b" name="b"></form>');
      ($('#a') as HTMLElement).focus();
      advance(100);
      setVisibility('hidden');
      on($('#a'), 'focusout');
      expect(of('field_focus')).toHaveLength(1);
      ($('#a') as HTMLElement).blur();
      fire('pageshow'); // まだ非表示
      setVisibility('visible');
      advance(60_000);
      leave();
      expect(of('field_focus')).toHaveLength(1);
      expect(of('tab')).toHaveLength(1);
    });

    it('フォーカスが残っていれば、復帰後の続きを別に測る', async () => {
      await boot('<form id="f"><input id="a" name="a" autofocus></form>');
      ($('#a') as HTMLElement).focus();
      advance(100);
      setVisibility('hidden');
      advance(5000);
      setVisibility('visible');
      advance(300);
      leave();
      expect(of('field_focus').map((e) => e.data.ms)).toEqual([100, 300]);
    });

    it('30 分放置後の操作では、途中の記録を古いセッションで閉じる', async () => {
      await boot('<form id="f"><input id="a" name="a"></form>');
      on($('#a'), 'focusin');
      advance(31 * 60_000);
      on(document.body, 'keydown');
      advance(200);
      leave();
      const [x, y] = sent().filter((s) => s.json.events.some((e: any) => e.type === 'field_focus'));
      expect(x!.json.session_id).not.toBe(y!.json.session_id);
      expect(of('field_focus').map((e) => e.data.ms)).toEqual([31 * 60_000, 200]);
    });

    it('空白だけの name は使わない。送信時は role=alert だけのエラーも拾う', async () => {
      await boot('<form id="f"><div><input id="a" name="  "><p role="alert">必須です</p></div><div><input id="b" name="b" aria-invalid="true" aria-describedby=" h e"><p id="h">補足</p><p id="e">不正です</p></div></form>', PUB);
      on($('form'), 'submit');
      advance(500);
      leave();
      expect(of('field_error').map((e) => [e.data.field, e.data.err_txt])).toEqual([
        ['input', '必須です'],
        ['b', '不正です'],
      ]);
    });

    it('password は名前も送らず、無視領域と入力以外は対象外', async () => {
      await boot('<form id="f"><input id="p" type="password" name="MARK"><input id="c" type="checkbox" name="c"><div data-mt-ignore><input id="i" name="MARK"></div></form>');
      for (const s of ['#p', '#c', '#i']) {
        on($(s), 'focusin');
        on($(s), 'focusout');
        on($(s), 'invalid');
      }
      advance(500);
      leave();
      expect(of('field_focus').map((e) => e.data.field)).toEqual(['password']);
      expect(sent().map((x) => x.raw).join()).not.toContain('MARK');
    });

    it('送信が起きなくても、離れた後のエラー表示を拾う。同じエラーは繰り返さない', async () => {
      await boot(
        '<form id="f"><div><input id="a" name="a" aria-describedby="e"><p id="e">形式が違います taro@example.com</p></div><div><input id="b" name="b"><p role="alert">必須です</p></div><div><input id="c" name="c"><p role="alert" hidden>MARK</p></div></form>',
        PUB,
      );
      $('#a').setAttribute('aria-invalid', 'true');
      for (const s of ['#a', '#b', '#c', '#a']) {
        on($(s), 'focusin');
        on($(s), 'focusout');
        advance(500);
      }
      on($('form'), 'submit');
      advance(500);
      leave();
      expect(of('field_error').map((e) => e.data)).toEqual([
        { b: 'f', field: 'a', why: 'aria', err_txt: '形式が違います [EMAIL]' },
        { b: 'f', field: 'b', why: 'alert', err_txt: '必須です' },
      ]);
    });

    it('invalid は validity の種別だけを送り、validationMessage を読まない', async () => {
      await boot('<form id="f"><input id="a" name="a"></form>', PUB);
      Object.defineProperty($('#a'), 'validity', { value: { valid: false, typeMismatch: true, valueMissing: false } });
      Object.defineProperty($('#a'), 'validationMessage', {
        get: () => {
          throw new Error('読んではいけない');
        },
      });
      on($('#a'), 'invalid');
      leave();
      expect(of('field_error')[0].data).toEqual({ b: 'f', field: 'a', why: 'typeMismatch' });
    });
  });

  describe('copy / click', () => {
    it('copy は clipboardData を読まず、選択文字列と block_id を送る', async () => {
      await boot('<section id="s"><p id="p">連絡先 taro@example.com</p></section>', PUB);
      select($('#p'));
      const e = new Event('copy', { bubbles: true });
      Object.defineProperty(e, 'clipboardData', {
        get: () => {
          throw new Error('読んではいけない');
        },
      });
      $('#p').dispatchEvent(e);
      leave();
      expect(of('copy').map((e) => e.data)).toEqual([{ b: 's', txt: '連絡先 [EMAIL]' }]);
    });

    it('入力欄・contenteditable・無視領域の copy は送らない', async () => {
      await boot('<div contenteditable><p id="a">MARK</p></div><div data-mt-ignore><p id="b">MARK</p></div><p id="c">x</p><input id="i">', PUB);
      for (const s of ['#a', '#b']) {
        select($(s));
        on($(s), 'copy');
      }
      select($('#c'));
      ($('#i') as HTMLElement).focus();
      on($('#i'), 'copy');
      leave();
      expect(of('copy')).toHaveLength(0);
    });

    it('href は # 以降を残し、クエリを除く', async () => {
      await boot('<section id="s"><a id="a" href="/plan?x=1#faq">x</a></section>', PUB);
      ($('#a') as HTMLElement).click();
      leave();
      expect(of('click')[0].data).toMatchObject({ b: 's', txt: 'x', href: '/plan#faq' });
    });

    it('conversion は block_id を持つ', async () => {
      await boot('<section id="s"><div id="d" data-track-conversion="buy">x</div></section>');
      ($('#d') as HTMLElement).click();
      (window as any).trackConversion('api');
      leave();
      expect(of('conversion').map((e) => e.data)).toEqual([{ b: expect.any(String), label: 'buy' }, { label: 'api' }]);
    });
  });

  describe('PII の負のテスト: 文言の送信', () => {
    const PAGE = `<section id="s" aria-label="MARK"><h2>MARK見出し</h2><p id="p">MARK本文</p>
      <button id="b" aria-label="MARK">MARKボタン</button><input id="sub" type="submit" value="MARK">
      <div><input id="f" aria-label="MARK" placeholder="MARK"><p role="alert">MARKエラー</p></div></section>
      <section id="ok" data-mt-content="allow"><h2>公開見出し</h2><p id="q">公開本文<span data-mt-ignore>MARK</span></p>
      <button id="c">公開ボタン<span hidden>MARK</span></button></section>`;
    const act = (...els: string[]) => {
      for (const s of els) {
        on($(s), 'pointerover', { pointerType: 'mouse' });
        advance(300);
        for (let i = 0; i < 3; i++) ($(s) as HTMLElement).click();
        advance(2000);
      }
      on($('#f'), 'focusin');
      on($('#f'), 'focusout');
      advance(500);
      on($('#f'), 'invalid');
    };
    const pick = (a: Element, b = a) => {
      select(a, b);
      document.dispatchEvent(new Event('mouseup'));
      advance(10);
      on(a, 'copy');
    };

    it.each([undefined, 'allowlist', 'off', '', 'PUBLIC'])('data-content=%s: 許可していない文言はどの送信にも出ず、block_id は残る', async (mode) => {
      await boot(PAGE, mode === undefined ? { 'data-v': '2' } : { 'data-v': '2', 'data-content': mode });
      act('#b', '#sub', '#c', '#p');
      pick($('#p'));
      pick($('#q'));
      pick($('#p'), $('#q'));
      reply = (asked) => ({ ok: true, need: asked });
      advance(5_000);
      await settleNet();
      leave();
      for (const x of [...sent(), ...mapsSent()]) expect(x.raw).not.toContain('MARK');
      for (const t of ['click', 'rage_click', 'text_select', 'copy', 'hover', 'field_focus', 'field_error']) expect(of(t), t).not.toHaveLength(0);
      expect(of('click')[0].data).toMatchObject({ b: 'b', txt: '', attr: 'b' });
      expect(of('text_select')[0].data).toMatchObject({ txt: '', sec: 's' });
      const allowed = of('click').filter((e) => e.data.attr === 'c')[0].data;
      expect(allowed.txt).toBe(mode === 'off' ? '' : '公開ボタン');
      expect(of('copy').map((e) => e.data.txt)).toEqual(mode === 'off' ? ['', '', ''] : ['', '公開本文', expect.stringContaining('公開')]);
    });

    it.each(['data-mt-ignore', 'contenteditable', 'role="textbox"', 'aria-hidden="true"', 'hidden', 'style="display:none"'])('public でも、%s の子孫を選択・クリック・hover した文言は送らない', async (attr) => {
      await boot(`<section id="s"><div ${attr}><p id="p">MARK<a id="a" href="#MARK">MARK</a></p></div><input id="f" name="f"></section>`, PUB);
      act('#p', '#a');
      pick($('#p'));
      leave();
      // href は文言ではないが、無視領域では送らない
      for (const e of events()) if (attr === 'data-mt-ignore' || !e.data.href) expect(JSON.stringify(e.data)).not.toContain('MARK');
      for (const e of of('click')) expect(e.data.txt).toBe('');
    });

    it('public でも、除外要素の中の文言は送らない', async () => {
      await boot(
        '<section id="s"><h2>見出し<span data-mt-ignore>MARK</span></h2><button id="b">押す<span aria-hidden="true">MARK</span></button><div data-mt-ignore><button id="i" aria-label="MARK">MARK</button></div><p id="p">前<b data-mt-ignore>MARK</b>後</p><input id="f" name="f"></section>',
        PUB,
      );
      act('#b', '#i');
      pick($('#p'));
      leave();
      expect(sent().map((x) => x.raw).join()).not.toContain('MARK');
      expect(of('copy')[0].data.txt).toBe('前後');
      expect(of('click')[0].data).toMatchObject({ txt: '押す', heading: '見出し' });
    });
  });
});
