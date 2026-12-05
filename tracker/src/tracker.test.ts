// @vitest-environment happy-dom
/**
 * start() → DOM 操作 → flush() → 送信ペイロード（text/plain）までの結合テスト。
 * core.ts は Date.now をモジュール読込時に束縛するため、fake timers を有効化してから動的 import する。
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

type Core = typeof import('./core');
interface Sent {
  url: string;
  contentType: string;
  json: any;
  raw: string;
}

const T0 = new Date('2026-12-01T00:00:00Z').getTime();
const KEY = 'pk_test_abc123';
const ENDPOINT = 'https://app.example.com/api/v1/ingest';
const SECRET_INPUT = 'typed-secret@example.com';

let core: Core;
let sent: Sent[] = [];
let beaconOk = true;
const pending: Promise<void>[] = [];

const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);
const tick = () => new Promise<void>((r) => setTimeout(r, 0));
const events = () => sent.flatMap((s) => s.json.events as any[]);
const ofType = (t: string) => events().filter((e) => e.type === t);

async function flushAndCollect(): Promise<Sent[]> {
  core.flush();
  await Promise.all(pending.splice(0));
  return sent;
}

function click(el: Element, x: number, y: number) {
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: x, clientY: y }));
}

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval'] });
  vi.setSystemTime(T0);

  Object.defineProperty(navigator, 'sendBeacon', {
    configurable: true,
    value: vi.fn((url: string, blob: Blob) => {
      if (!beaconOk) return false;
      pending.push(
        blob.text().then((raw) => {
          sent.push({ url, contentType: blob.type, json: JSON.parse(raw), raw });
        }),
      );
      return true;
    }),
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const raw = String(init.body);
      sent.push({ url, contentType: (init.headers as Record<string, string>)['Content-Type']!, json: JSON.parse(raw), raw });
      return new Response(null, { status: 202 });
    }),
  );
  document.elementFromPoint = vi.fn(() => null);
  document.body.innerHTML = `
    <div>
      <h1>1行でわかるユーザー行動</h1>
      <h2>料金プラン</h2>
      <span id="badge" data-testid="badge-ent" class="px-2 py-1 text-sm rounded bg-gray-100">エンタープライズ詳細</span>
      <a id="cta" href="/signup?plan=pro&email=x@example.com" class="inline-flex items-center">無料で試す</a>
      <button id="contact" aria-label="問い合わせ送信">送信 taro@example.com 09012345678</button>
      <button data-track-conversion="signup">登録完了</button>
      <h2>お問い合わせ</h2>
      <form>
        <input id="company" name="company_url" type="url" placeholder="https://">
        <input id="pw" name="user_password_field" type="password">
        <input id="email" name="email" type="email">
      </form>
    </div>`;
  (document.getElementById('email') as HTMLInputElement).value = SECRET_INPUT;
  (document.getElementById('pw') as HTMLInputElement).value = 'hunter2-SECRET';

  const script = document.createElement('script');
  script.src = 'https://cdn.example.com/v1/tracker.js';
  script.setAttribute('data-key', KEY);
  script.setAttribute('data-endpoint', ENDPOINT);

  core = await import('./core');
  core.start(script);
  await new Promise((r) => setTimeout(r, 20)); // requestIdleCallback / setTimeout(listen)
});

beforeEach(() => {
  sent = [];
  beaconOk = true;
});

afterEach(async () => {
  await Promise.all(pending.splice(0));
});

describe('送信形式（text/plain 固定）', () => {
  it('sendBeacon に text/plain の Blob で SPEC §2.4 準拠の JSON を送る', async () => {
    await flushAndCollect();
    expect(sent).toHaveLength(1);
    const s = sent[0]!;
    expect(s.url).toBe(ENDPOINT);
    expect(s.contentType).toMatch(/^text\/plain/i);
    expect(s.contentType).not.toMatch(/json/i);
    expect(s.json).toMatchObject({ public_key: KEY, batch_seq: 1, sent_at: expect.any(Number) });
    expect(s.json.session_id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(s.json.events[0]).toMatchObject({ t: 0, type: 'session_start', path: '/lp' });
    // utm_* のみ残し、トークン・メール等のクエリは除外。デバイスは vw(390) < 768 → sp
    expect(s.json.events[0].data).toEqual({
      url: '/lp?utm_source=google&utm_campaign=pricing_lp',
      utm: { source: 'google', campaign: 'pricing_lp' },
      vw: 390,
      device: 'sp',
    });
    expect(s.raw).not.toMatch(/SECRET_TOKEN|leak/);
  });

  it('sendBeacon が false を返したら fetch(keepalive, text/plain) にフォールバックする', async () => {
    beaconOk = false;
    core.track('click', { txt: 'x' });
    await flushAndCollect();
    expect(fetch).toHaveBeenCalledTimes(1);
    const init = vi.mocked(fetch).mock.calls[0]![1]!;
    expect(init).toMatchObject({ method: 'POST', keepalive: true });
    expect((init.headers as Record<string, string>)['Content-Type']).toMatch(/^text\/plain/);
    expect(sent[0]!.json.batch_seq).toBe(2); // batch_seq は連番
  });

  it('100件を超えるキューは複数バッチ（連番）に分割する', async () => {
    for (let i = 0; i < 150; i++) core.track('click', { txt: String(i) });
    await flushAndCollect();
    expect(sent.map((s) => s.json.events.length)).toEqual([100, 50]);
    expect(sent.map((s) => s.json.batch_seq)).toEqual([3, 4]);
  });
});

describe('click / rage_click / conversion', () => {
  it('同一座標30px以内・1.5秒以内の3回以上クリックで rage_click（count は継続加算）', async () => {
    const badge = document.getElementById('badge')!;
    click(badge, 100, 100);
    advance(300);
    click(badge, 105, 102);
    advance(300);
    click(badge, 98, 110); // 3回目 → rage_click(count=3)
    advance(300);
    click(badge, 101, 99); // 継続 → count=4
    advance(2000);
    click(badge, 100, 100); // 1.5秒超の間隔 → 新しいバーストの1回目（rage なし）
    await flushAndCollect();
    const rage = ofType('rage_click');
    expect(rage).toHaveLength(1);
    expect(rage[0].data).toEqual({
      txt: 'エンタープライズ詳細',
      heading: '料金プラン',
      attr: 'badge-ent',
      tag: 'span',
      count: 4,
    });
    expect(ofType('click')).toHaveLength(0); // span は click 対象外
  });

  it('離れた座標の連続クリックは rage_click にならない', async () => {
    const badge = document.getElementById('badge')!;
    click(badge, 0, 0);
    click(badge, 100, 0);
    click(badge, 200, 0);
    await flushAndCollect();
    expect(ofType('rage_click')).toHaveLength(0);
  });

  it('click は grep 可能な手がかり（txt/heading/attr/href）のみ送り、class 列やクエリは送らない', async () => {
    advance(5000);
    click(document.getElementById('cta')!, 10, 500);
    advance(5000);
    click(document.getElementById('contact')!, 10, 700);
    await flushAndCollect();
    const [cta, contact] = ofType('click');
    expect(cta.data).toEqual({ txt: '無料で試す', heading: '料金プラン', attr: 'cta', href: '/signup' });
    expect(contact.data).toEqual({ txt: '送信 [EMAIL] [NUM]', heading: '料金プラン', attr: 'contact' });
    expect(sent[0]!.raw).not.toMatch(/inline-flex|px-2|rounded|x@example\.com|taro@|09012345678/);
  });

  it('[data-track-conversion] クリックと window.trackConversion() で conversion を即時送信する', async () => {
    advance(5000);
    click(document.querySelector('[data-track-conversion]')!, 10, 900);
    await Promise.all(pending.splice(0));
    expect(ofType('conversion').map((e) => e.data.label)).toEqual(['signup']);
    (window as any).trackConversion('purchase');
    await Promise.all(pending.splice(0));
    expect(ofType('conversion').map((e) => e.data.label)).toEqual(['signup', 'purchase']);
  });
});

describe('form_friction（value は読まない）', () => {
  const focus = (el: Element) => el.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
  const blur = (el: Element) => el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));

  it('focus 後に未入力のまま1秒以上で blur すると abandon（field は name 優先）', async () => {
    const company = document.getElementById('company')!;
    focus(company);
    advance(9200);
    blur(company);
    await flushAndCollect();
    expect(ofType('form_friction')[0].data).toEqual({
      field: 'company_url',
      action: 'abandon',
      dur_ms: 9200,
      heading: 'お問い合わせ',
    });
  });

  it('1秒未満、または入力（input イベント）があった場合は記録しない', async () => {
    const company = document.getElementById('company')!;
    focus(company);
    advance(500);
    blur(company);
    focus(company);
    company.dispatchEvent(new Event('input', { bubbles: true }));
    advance(3000);
    blur(company);
    await flushAndCollect();
    expect(ofType('form_friction')).toHaveLength(0);
  });

  it('password は field 名すら送らず "password" 固定。入力値はペイロードに一切含まれない', async () => {
    const pw = document.getElementById('pw')!;
    focus(pw);
    advance(2000);
    blur(pw);
    const email = document.getElementById('email')!;
    focus(email);
    advance(2000);
    blur(email);
    // Chrome の validationMessage は入力値そのものを含む
    Object.defineProperty(email, 'validationMessage', { configurable: true, get: () => `「${SECRET_INPUT}」内に「@」がありません` });
    Object.defineProperty(email, 'validity', { configurable: true, value: { valid: false, valueMissing: false, typeMismatch: true } });
    email.dispatchEvent(new Event('invalid'));
    await flushAndCollect();
    const ff = ofType('form_friction');
    expect(ff.map((e) => e.data.field)).toEqual(['password', 'email', 'email']);
    expect(ff[2].data).toMatchObject({ action: 'error', err_txt: 'typeMismatch' });
    const raw = sent.map((s) => s.raw).join('');
    expect(raw).not.toContain(SECRET_INPUT);
    expect(raw).not.toContain('hunter2');
    expect(raw).not.toContain('user_password_field');
  });
});

describe('section_view', () => {
  it('1.5秒以上の滞在のみ記録し、上方向への戻りを dir:"up" とする', async () => {
    const at = (sec: string, y: number) => {
      document.body.insertAdjacentHTML('beforeend', `<div data-track-section="${sec}" id="s-${sec}-${y}"></div>`);
      document.elementFromPoint = vi.fn(() => document.getElementById(`s-${sec}-${y}`));
      Object.defineProperty(window, 'scrollY', { value: y, configurable: true });
      core.check();
    };
    at('hero', 0);
    advance(6000);
    at('pricing', 1200);
    advance(800); // 1.5秒未満 → 記録しない
    at('faq', 2000);
    advance(3000);
    at('hero', 100); // 戻り
    advance(5000);
    at('pricing', 1300);
    await flushAndCollect();
    const sv = ofType('section_view').filter((e) => ['hero', 'pricing', 'faq'].includes(e.data.sec));
    expect(sv.map((e) => [e.data.sec, e.data.dur_ms, e.data.dir])).toEqual([
      ['hero', 6000, 'down'],
      ['faq', 3000, 'down'],
      ['hero', 5000, 'up'],
    ]);
    // t はセクション進入時刻（ストーリーの並び順に使う）
    expect(sv[1].t).toBeLessThan(sv[2].t);
    expect(sv.every((e) => e.data.y_pct >= 0 && e.data.y_pct <= 100)).toBe(true);
  });
});

describe('セッション', () => {
  it('30分無操作後のイベントで新しい sid を発番し、session_start と batch_seq=1 から送り直す', async () => {
    await flushAndCollect();
    const prevSid = sent.at(-1)?.json.session_id ?? JSON.parse(sessionStorage.getItem('_ubt')!).i;
    sent = [];
    advance(31 * 60 * 1000);
    core.track('click', { txt: 'after idle' });
    await flushAndCollect();
    const last = sent.at(-1)!.json;
    expect(last.session_id).not.toBe(prevSid);
    expect(last.batch_seq).toBe(1);
    expect(last.events.map((e: any) => e.type)).toEqual(['session_start', 'click']);
    expect(last.events[0].t).toBe(0);
  });
});
