/*! voice.js — MIT License. Auditable micro feedback widget for mimet (/v2/voice.js). */
/*
 * 本番サイトに置く超軽量マイクロフィードバック（POST /api/v1/voice、0009_user_voices.sql）。
 *
 * 監査ポイント:
 *   - 送るのは、利用者が自分で書いた本文（不可視文字の除去 → PII マスク → 300 文字）、カテゴリ、パス、端末種別だけ。
 *   - 同じタブで /v2/tracker.js が動いていれば、その session_id と直前の block_id を添付する（行動タイムラインと結び付けるため）。
 *   - 入力欄の .value は使わない。本文は自前の contenteditable の textContent から読む。ページの入力欄には触れない。
 *   - ルートに data-mt-ignore を付け、tracker の計測対象（ブロック・クリック・Content Map）から外す。
 *   - 送信は Content-Type: text/plain（プリフライトなし）。Cookie・localStorage は使わない。
 *
 * 使い方: <script src="https://mimet.dev/v2/voice.js" data-key="pk_live_..." defer></script>
 *   任意: data-endpoint（送信先の上書き）、data-lang="ja"（日本語表示）
 */
import { SP_BREAKPOINT_PX, VOICE_CATEGORIES, VOICE_MESSAGE_MAX_CHARS } from '@repo/shared/constants';
import { clean, d, here, w } from './dom';

export const VOICE_PATH = '/api/v1/voice';

const TEXT = {
  en: ['Feedback', 'Confusing', 'Missing info', 'Bug', 'Other', 'What happened? Please do not include personal information.', 'Send', 'Thanks for your feedback!', 'Could not send. Please try again later.', 'Close'],
  ja: ['フィードバック', 'わかりにくい', '情報が足りない', '不具合', 'その他', '何が起きましたか？ 個人情報は書かないでください。', '送信', 'ありがとうございました！', '送信できませんでした。時間をおいてお試しください。', '閉じる'],
};

const CSS =
  ':host{all:initial;position:fixed;right:16px;bottom:16px;z-index:2147483646;font:13px/1.4 system-ui,sans-serif;color:#1a1a1a}' +
  'button{font:inherit;cursor:pointer;border:1px solid #c8c8c8;border-radius:6px;background:#fff;color:inherit;padding:6px 10px}' +
  'button:focus-visible,[role=textbox]:focus-visible{outline:2px solid #2563eb;outline-offset:1px}' +
  '#t{opacity:.85;box-shadow:0 1px 4px #0002}#t:hover{opacity:1}' +
  '#p{position:absolute;right:0;bottom:44px;width:280px;max-width:calc(100vw - 32px);background:#fff;border:1px solid #c8c8c8;border-radius:8px;padding:12px;box-shadow:0 4px 16px #0003;box-sizing:border-box}' +
  '#p[hidden]{display:none}#c{display:flex;flex-wrap:wrap;gap:4px;margin-bottom:8px}' +
  '[aria-pressed=true]{background:#1a1a1a;color:#fff;border-color:#1a1a1a}' +
  '[role=textbox]{min-height:64px;max-height:160px;overflow:auto;border:1px solid #c8c8c8;border-radius:6px;padding:6px;white-space:pre-wrap;word-break:break-word}' +
  '[role=textbox]:empty:before{content:attr(data-ph);color:#6b6b6b}' +
  '#f{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:8px}#s:disabled{opacity:.5;cursor:default}#m{font-size:12px}';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 送信する本文（JSON 文字列）を作る。純粋関数（テスト用に公開）。 */
export function payload(key: string, category: string, text: string | null, linked: unknown): string | null {
  const message = clean(text, VOICE_MESSAGE_MAX_CHARS);
  if (!message) return null;
  const [sid, block] = Array.isArray(linked) ? linked : [];
  return JSON.stringify({
    public_key: key,
    ...(typeof sid == 'string' && UUID.test(sid) ? { session_id: sid } : {}),
    path: here() || '/',
    ...(typeof block == 'string' && block ? { block_id: block.slice(0, 64) } : {}),
    category,
    message,
    device: innerWidth < SP_BREAKPOINT_PX ? 'sp' : 'pc',
  });
}

/** 初期化。<script data-key="pk_..."> を読む。二重読込は無視。戻り値（closed な ShadowRoot）はテスト用。 */
export function start(s = d.currentScript): ShadowRoot | undefined {
  const g = w as any;
  const key = (s && s.getAttribute('data-key')) || '';
  if (!key || g.__mtvoice || !d.documentElement.attachShadow) return;
  g.__mtvoice = 1;
  const ep = s!.getAttribute('data-endpoint') || new URL(VOICE_PATH, (s as HTMLScriptElement).src).href;
  const L = s!.getAttribute('data-lang') == 'ja' ? TEXT.ja : TEXT.en;

  const host = d.createElement('div');
  host.setAttribute('data-mt-ignore', '');
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML =
    `<style>${CSS}</style><div id=p role=dialog aria-label="${L[0]}" hidden><div id=c role=group aria-label="${L[0]}"></div>` +
    `<div id=x role=textbox aria-multiline=true contenteditable=true aria-label="${L[5]}" data-ph="${L[5]}"></div>` +
    `<div id=f><span id=m role=status></span><button id=s disabled>${L[6]}</button></div></div><button id=t aria-expanded=false>${L[0]}</button>`;
  const $ = (id: string) => root.getElementById(id) as HTMLElement;
  const panel = $('p');
  const toggle = $('t');
  const box = $('x');
  const send = $('s') as HTMLButtonElement;
  const status = $('m');
  let cat = '';

  const ready = () => (send.disabled = !cat || !(box.textContent || '').trim());
  const show = (open: boolean) => {
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', '' + open);
    toggle.textContent = open ? L[9]! : L[0]!;
    if (open) box.focus();
  };

  VOICE_CATEGORIES.forEach((c, i) => {
    const b = d.createElement('button');
    b.textContent = L[i + 1]!;
    b.setAttribute('aria-pressed', 'false');
    b.onclick = () => {
      cat = c;
      $('c').querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', '' + (x == b)));
      ready();
    };
    $('c').append(b);
  });

  toggle.onclick = () => show(panel.hidden);
  box.oninput = ready;
  panel.onkeydown = (e) => e.key == 'Escape' && (show(false), toggle.focus());
  send.onclick = () => {
    const body = payload(key, cat, box.textContent, g.__mtv && g.__mtv());
    if (!body) return;
    send.disabled = true;
    fetch(ep, { method: 'POST', body, keepalive: true, headers: { 'Content-Type': 'text/plain;charset=UTF-8' } })
      .then((r) => {
        if (!r.ok) throw 0;
        box.textContent = '';
        status.textContent = L[7]!;
      })
      .catch(() => {
        status.textContent = L[8]!;
        ready();
      });
  };

  // defer なしで <head> に置かれても動くよう、body ができてから差し込む
  d.body ? d.body.append(host) : d.addEventListener('DOMContentLoaded', () => d.body.append(host));
  return root;
}
