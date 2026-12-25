// Adopted from Affiauto v07.1 shopeeaff.js: the Shopee Affiliate countries, link cleaning and the page function that
// fills "Custom Link" and reads the short links back. Opening the page is Flowpilot's (src/affiliate/engine/postaff.ts).
/** The Shopee countries the affiliate links work for: the shop site and its own affiliate site. */
export const COUNTRIES = {
  id: { label: 'Indonesia', site: 'shopee.co.id', aff: 'affiliate.shopee.co.id' },
  my: { label: 'Malaysia', site: 'shopee.com.my', aff: 'affiliate.shopee.com.my' }
};
const C = (c) => COUNTRIES[c] || COUNTRIES.id;
export const affUrl = (c) => 'https://' + C(c).aff + '/offer/custom_link';
export const affOrigin = (c) => 'https://' + C(c).aff + '/*';
export const AFF_URL = affUrl('id');
export const AFF_ORIGIN = affOrigin('id');
/** Pengaturan → Pasar: Malaysia uses the Malaysian affiliate site, every other market the Indonesian one. */
export const countryOfMarket = (market) => (market === 'MY' ? 'my' : 'id');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const esc = (x) => x.replace(/\./g, '\\.');

/** Which Shopee a link belongs to: 'my' (shopee.com.my, s.shopee.com.my), 'id' (shopee.co.id, shope.ee), or ''. */
export function countryOf(url) {
  const u = String(url || '');
  if (!/^https?:\/\//i.test(u) || /affiliate\.shopee/i.test(u)) return '';
  if (/^https?:\/\/([a-z0-9-]+\.)*shopee\.com\.my\//i.test(u)) return 'my';
  if (/^https?:\/\/([a-z0-9-]+\.)*(shopee\.co\.id|shope\.ee)\//i.test(u)) return 'id';
  return '';
}
/** A Shopee product link (any spelling: shopee.co.id/x-i.1.2, /product/1/2, s.shopee.co.id or s.shopee.com.my short link). */
export const isShopee = (url) => !!countryOf(url);
/** The clean product link (shop/item id) on its own country's site, so tracking query parts never go into the affiliate link. */
export function cleanProduct(url) {
  const u = String(url || '');
  return productOf(u) || u.split('?')[0];
}
/** The clean product link when the address names a shop and an item (…-i.1.2, /product/1/2, /<shop>/1/2), else ''. */
export function productOf(url) {
  const u = String(url || '');
  if (!countryOf(u)) return '';
  const path = u.split(/[?#]/)[0];
  const m = path.match(/-i\.(\d+)\.(\d+)/) || path.match(/^https?:\/\/[^/]+\/[^/]+\/(\d+)\/(\d+)\/?$/);
  return m ? 'https://' + C(countryOf(u)).site + '/product/' + m[1] + '/' + m[2] : '';
}
/** An affiliate short link of Shopee's Custom Link page (s.shopee.co.id/…, s.shopee.com.my/…). */
export const isAffShort = (url) => /^https?:\/\/s\.shopee\.(co\.id|com\.my)\/\S+/i.test(String(url || ''));
/** Any Shopee short link: its redirect says which product it is. */
export const isShort = (url) => isAffShort(url) || /^https?:\/\/([a-z0-9-]+\.)?(shope|shp)\.ee\/\S+/i.test(String(url || ''));

/** Runs inside the affiliate page (MAIN world): fill, press "Buat Link", read the short links. */
export function fillAndRead(urls) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  return (async () => {
    if (/login|signin/i.test(location.pathname) || /\/login/.test(location.href)) return { login: true };
    const shown = (m) => getComputedStyle(m).display !== 'none';
    for (const m of document.querySelectorAll('.ant-modal-wrap')) if (shown(m)) { const c = m.querySelector('.ant-modal-close'); if (c) c.click(); }
    await wait(500);
    let ta = null;
    for (let i = 0; i < 30 && !ta; i++) { ta = Array.from(document.querySelectorAll('textarea')).find((t) => !t.closest('.ant-modal') && !t.disabled); if (!ta) await wait(300); }
    if (!ta) return { error: 'Kotak Link Khusus tidak ditemukan di halaman Shopee Affiliate' };
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    set.call(ta, urls.join('\n'));
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(300);
    // "Buat Link" on the Indonesian site, "Get Link" / "Generate Link" on the Malaysian (English) one
    const btns = Array.from(document.querySelectorAll('button')).filter((b) => !b.closest('.ant-modal') && !b.disabled);
    const btn = btns.find((b) => /^(buat link|get link|generate link|dapatkan link|jana pautan)$/i.test((b.innerText || '').trim())) || btns.find((b) => b.classList.contains('ant-btn-primary') && /link|pautan/i.test(b.innerText || ''));
    if (!btn) return { error: 'Tombol "Buat Link" / "Get Link" tidak ditemukan' };
    btn.click();
    for (let i = 0; i < 40; i++) {
      await wait(300);
      const box = Array.from(document.querySelectorAll('.ant-modal-wrap')).filter(shown).map((m) => m.querySelector('textarea')).find((t) => t && t.value);
      if (box) {
        const links = box.value.split(/\s+/).filter((x) => /^https?:\/\//.test(x));
        const wrap = box.closest('.ant-modal-wrap'); const c = wrap && wrap.querySelector('.ant-modal-close'); if (c) c.click();
        return { links };
      }
      const err = Array.from(document.querySelectorAll('.ant-form-explain, .ant-message-error, .ant-message-notice')).map((e) => e.innerText.trim()).find(Boolean);
      if (err && i > 4) return { error: err };
    }
    return { error: 'Shopee Affiliate tidak mengembalikan link (cek apakah link produknya valid)' };
  })();
}

/** A login / sign-in page (Shopee's own or the affiliate site's), where the user still has to log in. */
const isLogin = (url, c) => /\/(buyer\/)?login|signin|sign_in|\/accounts?\/|verify|captcha/i.test(String(url || '')) || (!!url && !onAff(url, c) && new RegExp(esc(C(c).site), 'i').test(url));
const onAff = (url, c) => new RegExp('^https://' + esc(C(c).aff) + '/', 'i').test(String(url || ''));

export { isLogin, onAff };
/** fillAndRead(urls) as page code for browser_eval (it runs in the affiliate page itself). */
export const fillAndReadCode = (urls) => 'return await (' + fillAndRead.toString() + ')(' + JSON.stringify(urls) + ');';
