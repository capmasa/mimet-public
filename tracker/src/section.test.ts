// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mask, section } from './core';

describe('mask（PII）', () => {
  it('メールアドレスを [EMAIL] に置換する', () => {
    expect(mask('連絡先: taro.yamada+lp@example.co.jp まで', 100)).toBe('連絡先: [EMAIL] まで');
  });

  it('10桁以上の数字列（区切り・全角含む）を [NUM] に置換し、9桁以下は残す', () => {
    expect(mask('TEL 09012345678', 100)).toBe('TEL [NUM]');
    expect(mask('TEL 090-1234-5678', 100)).toBe('TEL [NUM]');
    expect(mask('カード 4111 1111 1111 1111', 100)).toBe('カード [NUM]');
    expect(mask('電話 ０９０－１２３４－５６７８', 100)).toBe('電話 [NUM]');
    expect(mask('注文番号 123456789', 100)).toBe('注文番号 123456789');
    expect(mask('月額 ¥29,800', 100)).toBe('月額 ¥29,800');
  });

  it('空白を正規化し、マスク後に切り詰める（マスク前に切るとPIIの断片が残るため）', () => {
    expect(mask('  a\n\n b  ', 10)).toBe('a b');
    expect(mask('abcdefghij foo@example.com', 13)).toBe('abcdefghij [E');
    expect(mask(null, 10)).toBe('');
  });
});

describe('section()（4段階フォールバック §2.2）', () => {
  const rect = (top: number, height = 40) =>
    ({ top, height, bottom: top + height, left: 0, right: 0, width: 0, x: 0, y: top, toJSON() {} }) as DOMRect;
  const probe = (el: Element | null) => {
    document.elementFromPoint = vi.fn(() => el);
  };
  const setScroll = (y: number, docHeight: number) => {
    Object.defineProperty(window, 'scrollY', { value: y, configurable: true });
    Object.defineProperty(document.documentElement, 'scrollHeight', { value: docHeight, configurable: true });
  };

  beforeEach(() => {
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
    setScroll(0, 4000);
  });
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('1. 祖先の [data-track-section] を最優先する', () => {
    document.body.innerHTML = `
      <section id="plans"><div data-track-section="pricing"><h2>料金プラン</h2><span id="p">¥0</span></div></section>`;
    probe(document.getElementById('p'));
    expect(section()).toBe('pricing');
  });

  it('2. section[id] / article[id] / main>div[id] の id を使い、内部見出しを併記する', () => {
    document.body.innerHTML = `
      <section id="plans"><h2>料金プラン（月額・年額・エンタープライズ）を比較してください</h2><p id="a">x</p></section>
      <main><div id="faq"><p id="b">y</p></div></main>
      <article id="news"><p id="c">z</p></article>`;
    probe(document.getElementById('a'));
    expect(section()).toBe('#plans:' + '料金プラン（月額・年額・エンタープライズ）を比較してください'.slice(0, 24));
    expect(section().length).toBe('#plans:'.length + 24);
    probe(document.getElementById('b'));
    expect(section()).toBe('#faq');
    probe(document.getElementById('c'));
    expect(section()).toBe('#news');
  });

  it('3. div主体LPでは画面中央より上を最後に通過した h1–h3 を使う（非表示見出しは無視）', () => {
    document.body.innerHTML = `
      <div><div><h1 id="h1">1行でわかるユーザー行動</h1></div>
      <div><h2 id="h2a">主な機能</h2></div>
      <div><h2 id="hidden">モバイルメニュー</h2></div>
      <div><h2 id="h2b">料金プラン</h2><p id="t">¥0</p></div>
      <div><h2 id="h2c">お問い合わせ</h2></div></div>`;
    const tops: Record<string, [number, number?]> = {
      h1: [-900],
      h2a: [-300],
      hidden: [0, 0],
      h2b: [250],
      h2c: [700], // 中央(400)より下 → まだ通過していない
    };
    for (const [id, [top, h]] of Object.entries(tops)) {
      document.getElementById(id)!.getBoundingClientRect = () => rect(top, h ?? 40);
    }
    probe(document.getElementById('t'));
    expect(section()).toBe('h2:料金プラン');
  });

  it('4. 見出しも取れない画像LPではスクロール深度バケットにフォールバックする', () => {
    document.body.innerHTML = `<div><img id="img" src="hero.png"></div>`;
    probe(document.getElementById('img'));
    setScroll(0, 4000); // 中心 400/4000 = 10%
    expect(section()).toBe('depth:0-25%');
    setScroll(1300, 4000); // 中心 1700/4000 = 42.5%
    expect(section()).toBe('depth:25-50%');
    setScroll(2400, 4000); // 70%
    expect(section()).toBe('depth:50-75%');
    setScroll(3200, 4000); // 90%
    expect(section()).toBe('depth:75-100%');
  });

  it('elementFromPoint が null でも見出し/深度で解決する', () => {
    probe(null);
    expect(section()).toMatch(/^depth:/);
  });
});
