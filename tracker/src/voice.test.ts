// @vitest-environment happy-dom
/** /v2/voice.js（マイクロフィードバック）。送信内容の PII マスクと、tracker との紐付け・DOM の隔離を確かめる。 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VoicePayloadSchema } from '@repo/shared';
import { payload, start, VOICE_PATH } from './voice';

const KEY = 'pk_test_voice1';
const SID = '550e8400-e29b-41d4-a716-446655440099';

afterEach(() => {
  delete (window as any).__mtvoice;
  delete (window as any).__mtv;
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('payload', () => {
  it('PII（負のテスト）: メール・電話・カード番号・トークンは送らない。不可視文字を挟んでもマスクする', () => {
    const secrets = ['taro@example.co.jp', '090-1234-5678', '4111111111111111', 'password=hunter2'];
    const body = JSON.parse(payload(KEY, 'bug', `連絡は ${secrets.join(' ')} と ta​ro@ex‮ample.com`, null)!);
    for (const s of [...secrets, 'example.com']) expect(body.message).not.toContain(s);
    expect(body.message).toContain('[EMAIL]');
    expect(VoicePayloadSchema.safeParse(body).success).toBe(true);
  });

  it('tracker の session_id と block_id を添付する。形式が違う session_id は付けない', () => {
    expect(JSON.parse(payload(KEY, 'confusing', 'わかりにくい', [SID, 'pricing'])!)).toEqual({
      public_key: KEY,
      session_id: SID,
      path: '/lp',
      block_id: 'pricing',
      category: 'confusing',
      message: 'わかりにくい',
      device: 'sp',
    });
    const b = JSON.parse(payload(KEY, 'other', 'x', ['not-a-uuid', ''])!);
    expect(b).not.toHaveProperty('session_id');
    expect(b).not.toHaveProperty('block_id');
  });

  it('空白・不可視文字だけなら送らない。300 文字で切る', () => {
    expect(payload(KEY, 'other', ' ​\n ', null)).toBeNull();
    expect(JSON.parse(payload(KEY, 'other', 'あ'.repeat(500), null)!).message).toHaveLength(300);
  });
});

describe('widget', () => {
  function mount(attrs: Record<string, string> = {}) {
    const s = document.createElement('script');
    s.src = 'https://mimet.dev/v2/voice.js';
    for (const [k, v] of Object.entries({ 'data-key': KEY, ...attrs })) s.setAttribute(k, v);
    return start(s)!;
  }

  it('ルートは data-mt-ignore 付きの Shadow DOM。二重読込・data-key なしは何もしない', () => {
    const root = mount();
    const hosts = document.body.querySelectorAll('[data-mt-ignore]');
    expect(hosts).toHaveLength(1);
    expect(root.getElementById('t')!.textContent).toBe('Feedback');
    expect(mount()).toBeUndefined();
    expect(document.body.querySelectorAll('[data-mt-ignore]')).toHaveLength(1);
    delete (window as any).__mtvoice;
    const s = document.createElement('script');
    expect(start(s)).toBeUndefined();
  });

  it('カテゴリと本文がそろうと送信でき、text/plain で session_id・block_id 付きで送る', async () => {
    const fetchMock = vi.fn(async (_u: string, _i: RequestInit) => new Response(null, { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);
    (window as any).__mtv = () => [SID, 'hero'];
    const root = mount({ 'data-lang': 'ja' });
    const toggle = root.getElementById('t') as HTMLButtonElement;
    const send = root.getElementById('s') as HTMLButtonElement;
    toggle.click();
    expect(root.getElementById('p')!.hidden).toBe(false);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(send.disabled).toBe(true);
    (root.querySelectorAll('#c button')[1] as HTMLButtonElement).click();
    const box = root.getElementById('x')!;
    box.textContent = '連絡先 a@b.co の欄がわからない';
    box.dispatchEvent(new Event('input'));
    expect(send.disabled).toBe(false);
    send.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`https://mimet.dev${VOICE_PATH}`);
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('text/plain;charset=UTF-8');
    expect(JSON.parse(init.body as string)).toMatchObject({ session_id: SID, block_id: 'hero', category: 'missing_info', message: '連絡先 [EMAIL] の欄がわからない' });
    expect(root.getElementById('m')!.textContent).toBe('ありがとうございました！');
    expect(box.textContent).toBe('');
  });

  it('送信失敗は表示して再送できる。data-endpoint で送信先を変えられる', async () => {
    const fetchMock = vi.fn(async (_u: string, _i?: RequestInit) => new Response(null, { status: 429 }));
    vi.stubGlobal('fetch', fetchMock);
    const root = mount({ 'data-endpoint': 'https://collect.example.com/voice' });
    (root.querySelectorAll('#c button')[0] as HTMLButtonElement).click();
    const box = root.getElementById('x')!;
    box.textContent = 'x';
    box.dispatchEvent(new Event('input'));
    (root.getElementById('s') as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchMock.mock.calls[0]![0]).toBe('https://collect.example.com/voice');
    expect(root.getElementById('m')!.textContent).toMatch(/Could not send/);
    expect((root.getElementById('s') as HTMLButtonElement).disabled).toBe(false);
  });
});

