// Adopted from Affiauto v07.1 linkscan.js: the product page reader (runs inside the shop page through browser_eval,
// so it stays self-contained) and the helpers that turn its reading into an intake. Tab handling is Flowpilot's
// (src/affiliate/reader.ts).

/** Runs inside the product page (through browser_eval, so it must be self-contained). */
async function readProductPage() {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms)); // runs in the product page: no imports here
  const clean =(s) => String(s || '').replace(/\s+/g, ' ').trim();
  const meta = (k) => { const m = document.querySelector('meta[property="' + k + '"], meta[name="' + k + '"], meta[itemprop="' + k + '"]'); return m ? clean(m.getAttribute('content')) : ''; };
  const MONEY = /(?:Rp|RM|S\$|US\$|HK\$|NT\$|A\$|\$|₱|PHP|฿|THB|₫|VND|€|£|¥|₹|IDR|MYR|SGD)\s?\d[\d.,]*(?:\s?[-–]\s?(?:Rp|RM|S\$|US\$|\$|₱|฿|₫|€|£|¥|₹)?\s?\d[\d.,]*)?/g;

  // client-rendered shops (Shopee, TikTok Shop, Lazada) fill the page after load: wait for a title and a price
  for (let i = 0; i < 30; i++) {
    const head = (document.body.innerText || '').slice(0, 8000);
    if (((document.querySelector('h1') || document.title) && (head.match(MONEY) || []).length) || document.querySelector('script[type="application/ld+json"]')) break;
    await sleep(500);
  }
  await sleep(500);
  window.scrollTo(0, document.body.scrollHeight * 0.4); // lazy sections (description/specs)
  await sleep(700);
  // collapsed descriptions: "Lihat selengkapnya", "See more", "Baca selengkapnya"…
  for (const b of Array.from(document.querySelectorAll('button, a, span, div[role="button"]')).filter((e) => e.children.length <= 1 && /^(lihat selengkapnya|selengkapnya|baca selengkapnya|tampilkan (lebih banyak|semua)|see more|read more|show more|view more|lihat lebih banyak)$/i.test(clean(e.textContent))).slice(0, 4)) {
    // never a link to another page (absolute or relative: Amazon's review "Read more" is "/portal/customer-reviews/…",
    // clicking it left the product page before it was read)
    const link = b.closest('a[href]'), href = link ? String(link.getAttribute('href') || '').trim() : '';
    try { if (!href || /^(#|javascript:)/i.test(href)) b.click(); } catch (e) { /* ignore */ }
  }
  await sleep(400);
  // back to the top at once (shops with smooth scrolling were still far down when the gallery was read, and some
  // unmount the gallery while it is off screen): give it a moment to render again
  window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  await sleep(500);

  // ---- 1. JSON-LD (Product, app, place) — also inside @graph / arrays
  const KINDS = [[/product|productgroup|book|vehicle|offer/i, 'product'], [/softwareapplication|mobileapplication|webapplication/i, 'app'], [/hotel|lodging|restaurant|foodestablishment|localbusiness|touristattraction|place|resort/i, 'place']];
  // the page's own title: Shopee/Tokopedia pages also embed recommended and "similar" items with name, price and photos,
  // and those must never be taken for the product
  const titleWords = (t) => clean(t).toLowerCase().replace(/\s*[|\-–]\s*(shopee|tokopedia|lazada|blibli|tiktok)[^|]*$/i, '').split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1);
  // Amazon puts a hidden accessibility h1 ("Product summary presents key product information") before #productTitle
  const pageTitle = titleWords((document.querySelector('#productTitle') || document.querySelector('h1') || {}).innerText || meta('og:title') || document.title);
  const likeTitle = (n) => {
    if (!pageTitle.length) return 1;
    const w = new Set(titleWords(n));
    return pageTitle.filter((x) => w.has(x)).length / Math.min(pageTitle.length, Math.max(1, w.size));
  };
  // a shop that changes product without reloading (Shopee: the user clicks another product in the same tab) can keep the
  // previous product's JSON-LD blocks in the page: the block that matches the page title is the product, a block or
  // breadcrumb about another product is never used (its photos, category and specs leaked into the new project)
  let ld = null, kind = '', crumbs = [], ldScore = -1, crumbScore = -1;
  for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const j = JSON.parse(s.textContent);
      for (const x of [].concat(j, j['@graph'] || [])) {
        if (!x) continue;
        const t = [].concat(x['@type'] || '').join(' ');
        if (/breadcrumblist/i.test(t)) {
          const c = [].concat(x.itemListElement || []).map((e) => clean(e.name || (e.item && e.item.name))).filter(Boolean);
          const sc = c.length > 1 ? likeTitle(c[c.length - 1]) : 0;
          if (c.length && sc >= 0.3 && sc > crumbScore) { crumbs = c; crumbScore = sc; }
        }
        const k = KINDS.find(([re]) => re.test(t));
        if (k) {
          const sc = x.name ? likeTitle(x.name) : 0.5;
          if (sc >= 0.3 && sc > ldScore) { ld = x; kind = k[1]; ldScore = sc; }
        }
      }
    } catch (e) { /* ignore broken blocks */ }
  }
  // ProductGroup: the variants carry the offers
  if (ld && ld.hasVariant && !ld.offers) ld.offers = [].concat(ld.hasVariant).map((v) => v.offers).filter(Boolean)[0];
  const offers = ld && [].concat(ld.offers || [])[0];

  // ---- 2. microdata (itemprop) for shops without JSON-LD
  const micro = (() => {
    const root = document.querySelector('[itemtype*="schema.org/Product"]');
    if (!root) return null;
    const ip = (k) => { const e = root.querySelector('[itemprop="' + k + '"]'); return e ? clean(e.getAttribute('content') || e.getAttribute('src') || e.innerText) : ''; };
    return { name: ip('name'), description: ip('description'), price: [ip('priceCurrency'), ip('price')].filter(Boolean).join(' '), image: ip('image'), brand: ip('brand') };
  })();

  // ---- 3. data the page embeds for its own scripts (Shopee/Lazada/TikTok Shop/Next.js shops): the product-like object
  const host = location.hostname;
  const shopeeImg = (h) => /^[0-9a-f]{32}$|^[a-z]{2}-[0-9a-z-]{20,}$/i.test(h) ? 'https://down-' + (/\.com\.my$/.test(host) ? 'my' : ((host.match(/shopee\.(co\.)?(\w+)$/) || [])[2] || 'id').replace('com', 'id')) + '.img.susercontent.com/file/' + h : h;
  const pickStr = (o, keys) => { for (const k of keys) { const v = o[k]; if (typeof v === 'string' && clean(v)) return clean(v); if (v && typeof v === 'object' && typeof v.text === 'string') return clean(v.text); } return ''; };
  const imgList = (v) => [].concat(v || []).map((x) => typeof x === 'string' ? x : x && (x.url || x.src || x.image || x.origin || (x.url_list && x.url_list[0]) || (x.thumb_url_list && x.thumb_url_list[0]))).filter(Boolean).map((u) => shopeeImg(String(u))).filter((u) => /^https?:|^\/\//.test(u)).map((u) => u.startsWith('//') ? 'https:' + u : u);
  const urlIds = (() => { const m = location.pathname.match(/-i\.(\d+)\.(\d+)|\/product\/(\d+)\/(\d+)/); return m ? { shop: m[1] || m[3], item: m[2] || m[4] } : null; })();
  const otherItem = (o) => { if (!urlIds) return false; const id = o.itemid != null ? o.itemid : o.item_id != null ? o.item_id : o.itemId; return id != null && String(id) !== urlIds.item; };
  function embedded() {
    const blobs = [];
    for (const s of document.querySelectorAll('script:not([src])')) {
      const t = s.textContent || '';
      if (t.length < 200 || t.length > 3e6) continue;
      if (/json/i.test(s.type)) { try { blobs.push(JSON.parse(t)); } catch (e) { /* not JSON */ } continue; }
      const m = t.match(/=\s*(\{[\s\S]*\})\s*;?\s*$/);
      if (m) { try { blobs.push(JSON.parse(m[1])); } catch (e) { /* JS, not JSON */ } }
    }
    let best = null, bestScore = 0, seen = 0;
    const walk = (o, depth) => {
      if (!o || typeof o !== 'object' || depth > 14 || ++seen > 60000) return;
      if (Array.isArray(o)) { for (const x of o.slice(0, 200)) walk(x, depth + 1); return; }
      const name = pickStr(o, ['name', 'title', 'product_name', 'productName', 'itemName', 'item_name', 'productTitle']);
      if (name && name.length > 3 && name.length < 300 && !otherItem(o)) {
        let score = 1;
        if (pickStr(o, ['description', 'desc', 'product_description', 'productDescription', 'highlights', 'detail'])) score += 2;
        if (['price', 'salePrice', 'sale_price', 'finalPrice', 'price_min', 'priceMin', 'minPrice', 'min_price', 'price_info', 'priceInfo', 'real_price', 'originalPrice'].some((k) => o[k] !== undefined)) score += 3;
        if (imgList(o.images || o.image || o.imageUrls || o.item_images || o.gallery || o.media || o.product_images || o.cover).length) score += 2;
        if (o.brand || o.shop_name || o.sold || o.historical_sold || o.rating || o.item_rating || o.reviews) score += 1;
        const sim = likeTitle(name);
        if (sim >= 0.6) score += 6; else if (sim < 0.3) score -= 4;
        if (score > bestScore) { bestScore = score; best = o; }
      }
      for (const k of Object.keys(o)) walk(o[k], depth + 1);
    };
    blobs.forEach((b) => walk(b, 0));
    if (!best || bestScore < 5 || likeTitle(pickStr(best, ['name', 'title', 'product_name', 'productName', 'itemName', 'item_name', 'productTitle'])) < 0.3) return null;
    const rawPrice = ['price', 'salePrice', 'sale_price', 'finalPrice', 'price_min', 'priceMin', 'minPrice', 'min_price', 'real_price'].map((k) => best[k]).find((v) => v !== undefined && v !== null && v !== '');
    let price = '';
    if (rawPrice && typeof rawPrice === 'object') price = clean(rawPrice.text || rawPrice.value || rawPrice.amount || '');
    else if (rawPrice !== undefined) {
      let n = Number(rawPrice);
      if (/shopee/.test(host) && n > 1e7) n = n / 100000; // Shopee API prices are ×100000
      // Shopee Malaysia: ringgit ×100000 stays under 1e7 (RM12.90 = 1290000), and the amount is said as RM
      const my = /shopee\.com\.my$/.test(host);
      if (my && Number.isInteger(n) && n >= 1e5) n = n / 100000;
      price = isFinite(n) && n > 0 ? (my ? 'RM' + n.toFixed(2) : String(n)) : clean(rawPrice);
    }
    const r = best.item_rating || best.rating || {};
    return {
      name: pickStr(best, ['name', 'title', 'product_name', 'productName', 'itemName', 'item_name', 'productTitle']),
      description: pickStr(best, ['description', 'desc', 'product_description', 'productDescription', 'highlights', 'detail']),
      price, currency: pickStr(best, ['currency', 'priceCurrency']),
      images: imgList(best.images || best.image || best.imageUrls || best.item_images || best.gallery || best.product_images || best.cover),
      brand: typeof best.brand === 'string' ? best.brand : (best.brand && best.brand.name) || best.shop_name || '',
      sold: String(best.historical_sold || best.sold || best.sold_count || ''),
      rating: String(typeof r === 'object' ? (r.rating_star || r.score || r.average || '') : r).slice(0, 4)
    };
  }
  const emb = embedded();

  const body = document.body.innerText || '';

  // ---- 4. elements the shop tags itself (Tokopedia data-testid="pdpProductPrice", Lazada class "pdp-price", Blibli…)
  const tagged = (re, not) => Array.from(document.querySelectorAll('[data-testid], [id], [class], [itemprop]')).filter((e) => {
    const tag = [e.getAttribute('data-testid'), e.id, typeof e.className === 'string' ? e.className : '', e.getAttribute('itemprop')].join(' ');
    return re.test(tag) && !(not && not.test(tag));
  });
  const tagText = (re, not, test) => { for (const e of tagged(re, not)) { const t = clean(e.innerText); if (t && (!test || test(t))) return t; } return ''; };
  const money1 = (t) => (t.match(MONEY) || [])[0] || '';
  const hasMoney = (t) => !!(t.match(MONEY) || []).length; // MONEY is /g: .test() would keep state between calls
  const tag = {
    price: money1(tagText(/(pdp|product|current|sale|final|main)[-_]?(product)?[-_]?price|price[-_]?(current|sale|now|final)/i, /slash|original|before|strike|old|discount|range/i, (t) => hasMoney(t) && t.length < 60)),
    original: money1(tagText(/slash|original[-_]?price|price[-_]?(before|original|old)|strike/i, null, (t) => hasMoney(t) && t.length < 80)),
    description: tagged(/description|deskripsi|desc(ription)?produk|product[-_]?desc/i, /meta|short|title|btn|button|label$/i).map((e) => clean(e.innerText)).filter((t) => t.length > 40).sort((a, b) => b.length - a.length)[0] || '',
    info: tagged(/infoproduk|product[-_]?info|spec|attribute/i, /btn|button|tab/i).flatMap((e) => Array.from(e.querySelectorAll('li')).map((li) => clean(li.innerText))).filter((t) => /^[^:：]{2,40}[:：]\s*\S/.test(t)).map((t) => t.split(/[:：]\s*/)).map(([k, ...v]) => [clean(k), clean(v.join(': '))]),
    // the smallest tagged box that holds at least two options (an outer "variant" wrapper also holds the cart buttons)
    variants: (() => {
      const NOT_OPTION = /^(pilih|select|choose|terpilih|selected|promosi|\+ ?keranjang|keranjang|beli|buy|add to cart|chat|wishlist|share|bagikan|lihat|see)\b/i;
      const options = (box) => Array.from(box.querySelectorAll('button, [role="radio"], [role="option"], li, div')).filter((e) => e.children.length === 0 || e.matches('button,[role="radio"],[role="option"]')).map((e) => clean(e.innerText)).filter((t, i, all) => t && t.length < 40 && !NOT_OPTION.test(t) && all.indexOf(t) === i);
      const boxes = tagged(/variant|variasi|sku[-_]?(prop|option|selector)/i, /title|label|name$/i).map((e) => ({ len: clean(e.innerText).length, opts: options(e) })).filter((x) => x.opts.length >= 2 && x.len < 600).sort((a, b) => a.len - b.len);
      return boxes.length ? boxes[0].opts : [];
    })()
  };

  // a heading followed by its section text ("Deskripsi Produk", "Product Details", "About this item"…)
  function sectionAfter(re, max) {
    const heads = Array.from(document.querySelectorAll('h1,h2,h3,h4,div,span,section')).filter((e) => e.children.length <= 2 && re.test(clean(e.textContent)) && clean(e.textContent).length < 40);
    for (const h of heads) {
      let box = h.parentElement;
      for (let i = 0; i < 4 && box && clean(box.innerText).length < 80; i++) box = box.parentElement;
      const t = box ? clean(box.innerText).replace(clean(h.textContent), '').trim() : '';
      if (t.length > 40) return t.slice(0, max);
    }
    return '';
  }

  function specs() {
    const out = [];
    const head = Array.from(document.querySelectorAll('h1,h2,h3,h4,div,span')).find((e) => e.children.length <= 2 && /^(spesifikasi( produk)?|specifications?|product specifications|detail produk|informasi produk|product details|technical details|spesifikasi teknis)$/i.test(clean(e.textContent)));
    let box = head && head.parentElement;
    for (let i = 0; i < 3 && box && box.querySelectorAll('tr, dt, label, div').length < 6; i++) box = box.parentElement;
    const root = box || document.querySelector('#productDetails_techSpec_section_1, #detailBullets_feature_div, #prodDetails') || document;
    for (const tr of root.querySelectorAll('tr')) { const c = tr.querySelectorAll('th,td'); if (c.length === 2) out.push([clean(c[0].innerText), clean(c[1].innerText)]); }
    for (const dt of root.querySelectorAll('dt')) { const dd = dt.nextElementSibling; if (dd) out.push([clean(dt.innerText), clean(dd.innerText)]); }
    if (box && !out.length) {
      for (const row of box.querySelectorAll('div')) {
        const kids = Array.from(row.children);
        if (kids.length === 2 && !kids[0].children.length) { const k = clean(kids[0].innerText), v = clean(kids[1].innerText); if (k && v && k.length < 40 && v.length < 200) out.push([k, v]); }
      }
    }
    if (ld && ld.additionalProperty) for (const p of [].concat(ld.additionalProperty)) if (p && p.name && p.value) out.push([clean(p.name), clean(p.value)]);
    const seen = new Set();
    return out.filter(([k, v]) => k && v && k.length < 60 && !seen.has(k) && seen.add(k)).slice(0, 30);
  }

  // short selling points: Amazon "About this item", Lazada/Blibli highlights, app feature lists
  function features() {
    const box = document.querySelector('#feature-bullets, .pdp-product-highlights, [class*="highlight" i] ul, [data-testid*="highlight" i]');
    // Amazon bullets run long ("【Large Capacity】The 10 tier …"): kept, cut at a sentence near 300 characters
    const cut = (t) => (t.length <= 300 ? t : (t.slice(0, 300).match(/^.*[.!?。](?=\s|$)/) || [t.slice(0, 300)])[0]);
    const items = box ? Array.from(box.querySelectorAll('li')).map((li) => clean(li.innerText)).filter((t) => t.length > 3 && t.length < 1200).map(cut) : [];
    if (ld && ld.featureList) items.push(...[].concat(ld.featureList).map(clean));
    return items.slice(0, 12);
  }

  function images() {
    // shop logos, seller profile pictures, store covers and promo banners are never product photos
    const BAD_SRC = /logo|avatar|profil|profile|seller|mlogo|badge|banner|promo|voucher|payday|campaign|tag-label|icon|sprite|flag|\/siva\/asset|\/fs\/asset|cover-image|shop[_-]?(img|image|pic|photo)|store[_-]?(img|image|pic)|default[_-]?user/i;
    const BAD_ALT = /\b(logo|avatar|profil|profile|toko|store|flagship|seller|penjual|banner|promo|voucher)\b|official shop/i;
    const bad = (u, alt) => !u || /\.svg(\?|$)|^data:/i.test(u) || BAD_SRC.test(u.split('?')[0]) || (alt && BAD_ALT.test(alt));
    const norm = (u) => { u = String(u || '').replace(/_tn(\.\w+)?$/, '').replace(/(\.(jpe?g|png|webp))@resize_w\d+.*$/i, '$1').replace(/\._[A-Z0-9,_]+_(\.\w+)$/, '$1'); return u.startsWith('//') ? 'https:' + u : u; };
    // one photo in several sizes is one photo: its id is the long hex token of the path, or the file name without size marks
    const idOf = (u) => {
      const path = String(u).split(/[?#]/)[0];
      const hex = path.match(/[0-9a-f]{24,}/i);
      if (hex) return hex[0].toLowerCase();
      return (path.split('/').pop() || path).replace(/\.(jpe?g|png|webp|image)$/i, '').replace(/([_-](tn|thumb|small|medium|large|\d+x\d+|w\d+)|@.*)$/i, '').toLowerCase();
    };
    const sizeOf = (u) => {
      const s = String(u);
      const nums = (s.match(/(?::|resize_w|[?&]w=|\/|_|-)(\d{2,4})(?=[:x_\-./?&]|$)/g) || []).map((x) => Number(x.replace(/\D/g, ''))).filter((n) => n >= 40 && n <= 5000);
      let n = nums.length ? Math.max(...nums) : 600;
      if (/\/full\/|hires|original|origin/i.test(s)) n += 2000;
      if (/\/thumbnail\/|_tn\b|thumb/i.test(s)) n = Math.min(n, 150);
      return n;
    };
    // every image link the page carries (also the ones inside its JSON, with escaped slashes), to find big versions
    const html = document.documentElement.innerHTML.replace(/\\u002F/gi, '/').replace(/\\\//g, '/');
    const pageUrls = (html.match(/https?:\/\/[^"'\s<>)\\]+/g) || []).map((u) => u.replace(/&amp;/g, '&')).filter((u) => /\.(jpe?g|png|webp)|\.image\b|~tplv-|\/img\//i.test(u));
    const biggest = (u) => {
      const id = idOf(u);
      let best = u;
      for (const v of pageUrls) if (idOf(v) === id && !bad(v) && sizeOf(v) > sizeOf(best)) best = v;
      return best;
    };
    const urls = [], ids = new Set();
    const add = (u, alt) => {
      u = norm(u);
      if (!/^https?:/.test(u) || bad(u, alt)) return;
      u = biggest(u);
      const id = idOf(u);
      if (ids.has(id)) return;
      ids.add(id);
      urls.push(u);
    };
    // apps: the screenshots show the app, the icon comes last
    if (ld) [].concat(ld.screenshot || [], ld.photo || [], ld.image || []).forEach((im) => add(typeof im === 'string' ? im : im && (im.url || im.contentUrl)));
    if (emb) emb.images.forEach((u) => add(u));
    if (micro && micro.image) add(micro.image);
    add(meta('og:image'));
    // Amazon keeps the full-size files in data attributes
    const land = document.querySelector('#landingImage, #imgBlkFront');
    if (land) { add(land.getAttribute('data-old-hires')); try { Object.keys(JSON.parse(land.getAttribute('data-a-dynamic-image') || '{}')).forEach((u) => add(u)); } catch (e) { /* ignore */ } }
    // the page data already gave the product's own gallery: pictures guessed from the layout (the biggest image,
    // thumbnails nearby) can be a recommended item, so they are only used when the data had no gallery
    if (urls.length >= 2) return urls.slice(0, 8);
    // the main photo: the biggest image at the top of the page
    const visible = Array.from(document.images).map((im) => ({ im, r: im.getBoundingClientRect(), src: im.currentSrc || im.src, alt: clean(im.alt) }))
      .filter((x) => x.r.width >= 40 && x.r.top + window.scrollY < 1400 && !bad(x.src, x.alt));
    const main = visible.filter((x) => (x.im.naturalWidth || x.r.width) >= 250).sort((a, b) => (b.r.width * b.r.height) - (a.r.width * a.r.height))[0];
    if (main) add(main.src, main.alt);
    // the gallery: the small pictures next to / under the main photo (same caption or same folder on the shop's CDN);
    // a page without a big picture (Blibli) uses the product photo from its data as the anchor
    const dir = (u) => String(u).split(/[?#]/)[0].split('/').slice(0, -1).join('/').replace(/\/(thumbnails?|thumb|full|small|medium|large|original)(?=\/|$)/gi, '/');
    if (main) {
      const near = (r) => r.top < main.r.bottom + 260 && r.bottom > main.r.top - 40 && r.left < main.r.right + 260 && r.right > main.r.left - 260;
      visible.filter((x) => x !== main && x.r.width < main.r.width && near(x.r) && ((main.alt && x.alt === main.alt) || dir(x.src) === dir(main.src)))
        .sort((a, b) => a.r.top - b.r.top || a.r.left - b.r.left).forEach((x) => add(x.src, x.alt));
    } else if (urls.length) {
      const anchor = dir(urls[0]);
      visible.filter((x) => dir(x.src) === anchor).sort((a, b) => a.r.top - b.r.top || a.r.left - b.r.left).forEach((x) => add(x.src, x.alt));
    }
    if (urls.length >= 2) return urls.slice(0, 8);
    // other big images at the top (shops without a recognisable gallery)
    visible.filter((x) => (x.im.naturalWidth || x.r.width) >= 250).sort((a, b) => (b.r.width * b.r.height) - (a.r.width * a.r.height)).forEach((x) => add(x.src, x.alt));
    // gallery thumbnails that carry the file in background-image
    for (const el of document.querySelectorAll('[style*="background-image"]')) { const m = el.getAttribute('style').match(/url\(["']?([^"')]+)/); const r = el.getBoundingClientRect(); if (m && r.width >= 60 && r.top < 1400) add(m[1], el.getAttribute('aria-label') || ''); }
    return urls.slice(0, 8);
  }

  const priceText = (body.slice(0, 20000).match(MONEY) || []).map(clean).filter((p) => /\d{2}/.test(p)).slice(0, 4);
  // Amazon: the stars, review count and "8K+ bought in past month" sit in their own elements
  const amzText = (sel, attr) => { const e = document.querySelector(sel); return e ? clean(attr ? e.getAttribute(attr) || e.innerText : e.innerText) : ''; };
  const amzRating = (amzText('#acrPopover', 'title').match(/([0-5][.,]\d)\s*out of 5/i) || [])[1] || '';
  const amzCount = (amzText('#acrCustomerReviewText').match(/\d[\d.,]*/) || [])[0] || '';
  const amzBought = (amzText('#social-proofing-faceout-title-tk_bought').match(/(\d[\d.,]*\s*[kKmM]?\+?)\s*bought/i) || [])[1] || '';
  const ratingM = body.match(/(?:^|\s)([0-5][.,]\d)\s*(?:\/\s*5|dari 5|out of 5|\n|\s)[^\n\d]{0,30}?(\d[\d.,]*\s*(?:rb|jt|k)?)\s*(?:penilaian|ulasan|rating|ratings|reviews?|penarafan)/i);
  const soldM = body.match(/(\d[\d.,]*\s*(?:rb|jt|k|RB|K)?\+?)\s*(?:terjual|sold|dijual)/i) || body.match(/(?:terjual|sold)\s*:?\s*(\d[\d.,]*\s*(?:rb|jt|k|RB|K)?\+?)/i);
  const ratingN = body.match(/(?:^|\n)\s*([0-5](?:[.,]\d)?)\s*\n?\s*\(\s*(\d[\d.,]*\s*(?:rb|jt|k)?)\s*(?:rating|ratings|ulasan|penilaian|reviews?)\s*\)/i);
  const variantHead = Array.from(document.querySelectorAll('div,span,label,h3,h4')).find((e) => e.children.length === 0 && /^(pilih\s+)?(variasi|varian|warna|ukuran|color|colour|size|model|pilihan|style|kapasitas)\s*:?(\s*\S.{0,25})?$/i.test(clean(e.textContent)));
  let variants = tag.variants.slice(0, 15);
  if (variantHead && !variants.length) { let box = variantHead.parentElement; for (let i = 0; i < 2 && box && box.querySelectorAll('button, [role="radio"], li').length < 2; i++) box = box.parentElement; if (box) variants = Array.from(box.querySelectorAll('button, [role="radio"], label, li')).map((b) => clean(b.innerText)).filter((t) => t && t.length < 40 && !/^(variasi|varian|warna|ukuran|color|size)$/i.test(t)).slice(0, 15); }

  const domName = (document.querySelector('#productTitle') || document.querySelector('h1') || {}).innerText;
  const SHOP = /\s*[|\-–]\s*(Shopee|Tokopedia|Lazada|Blibli|TikTok( Shop)?|Bukalapak|Zalora|Amazon(\.\w+)*|eBay|AliExpress|Etsy|JD\.ID|Sociolla|Matahari|Google Play|App Store)[^|]*$/i;
  const name = clean((ld && ld.name) || (emb && emb.name) || (micro && micro.name) || domName || meta('og:title') || document.title).replace(SHOP, '').replace(/^(jual|beli)\s+/i, '');
  const amazonDesc = clean((document.querySelector('#productDescription') || {}).innerText);
  const description = clean((ld && ld.description) || (emb && emb.description) || (micro && micro.description) || sectionAfter(/^(deskripsi( produk)?|description|product description|tentang produk|about this item|tentang item ini|keterangan produk|penerangan produk)$/i, 3000) || tag.description || amazonDesc || meta('og:description') || meta('description')).slice(0, 3000);
  const embPrice = emb && emb.price ? clean([emb.currency, emb.price].filter(Boolean).join(' ')) : '';
  const amazonPrice = clean((document.querySelector('#corePrice_feature_div .a-offscreen, .a-price .a-offscreen') || {}).innerText);
  const brand = clean((ld && ld.brand && (ld.brand.name || ld.brand)) || (emb && emb.brand) || (micro && micro.brand) || (ld && ld.author && (ld.author.name || ld.author)) || (document.querySelector('#bylineInfo') || {}).innerText || meta('product:brand') || meta('og:site_name'));

  // Shopee sends visitors without a session to /verify/traffic ("Masuk Diperlukan"); other shops show captchas
  const wall = /\/(verify|captcha|login|signin|sign-in)\b/i.test(location.pathname) || (/(captcha|verifikasi keamanan|silakan login|masuk diperlukan|masuk untuk melanjutkan|log in to continue|access denied|are you a robot|robot check|unusual traffic)/i.test(body.slice(0, 3000)) && !priceText.length && !ld);
  return {
    url: location.href,
    site: host.replace(/^www\./, ''),
    kind: kind || (/play\.google\.com|apps\.apple\.com/.test(host) ? 'app' : /traveloka|agoda|booking\.com|tiket\.com|airbnb|maps\.google|google\.\w+\/maps/.test(location.href) ? 'place' : 'product'),
    name,
    brand: brand.replace(/^(visit the|kunjungi)\s+|\s+store$/gi, '').slice(0, 80),
    category: crumbs.slice(1, -1).join(' › ') || clean(ld && ld.category) || clean(ld && ld.applicationCategory),
    price: offers ? clean([offers.priceCurrency, offers.price || offers.lowPrice].filter(Boolean).join(' ')) : (embPrice || (micro && micro.price) || tag.price || amazonPrice || (meta('product:price:amount') ? clean(meta('product:price:currency') + ' ' + meta('product:price:amount')) : (priceText[0] || ''))),
    // the struck-out price the shop shows next to the price (a discount); '' when there is none
    priceOld: tag.original || '',
    priceAll: [tag.price, tag.original].concat(priceText).filter((x, i, all) => x && all.indexOf(x) === i).slice(0, 4),
    rating: clean((ld && ld.aggregateRating && ld.aggregateRating.ratingValue) || (emb && emb.rating) || amzRating || (ratingM && ratingM[1]) || (ratingN && ratingN[1]) || ''),
    ratingCount: clean((ld && ld.aggregateRating && (ld.aggregateRating.reviewCount || ld.aggregateRating.ratingCount)) || amzCount || (ratingM && ratingM[2]) || (ratingN && ratingN[2]) || '').trim(),
    sold: clean(amzBought || (soldM ? soldM[1] : '') || (emb && emb.sold && emb.sold !== '0' ? emb.sold : '')),
    description,
    features: features(),
    specs: (() => { const a = specs(), seen = new Set(a.map((x) => x[0])); return a.concat(tag.info.filter(([k]) => k && !seen.has(k))).slice(0, 30); })(),
    variants,
    images: images(),
    blocked: wall
  };
}

/** Read the product from an already open tab. */

/** The reader as page code for browser_eval: returns its result. */
export const READ_PRODUCT_PAGE = 'return await (' + readProductPage.toString() + ')();';

/** What identifies one reading of a product page (name, category, specs, photos). */
export const readingSig = (d) => JSON.stringify([d.name, d.category, (d.specs || []).slice(0, 12), (d.images || []).slice(0, 4)]);


export function linkSummary(d) {
  if (!d) return null;
  return {
    site: d.site, name: d.name, brand: d.brand || undefined, price: d.price, priceRange: d.priceAll && d.priceAll.length > 1 ? d.priceAll.slice(0, 3).join(' | ') : undefined,
    rating: d.rating ? d.rating + (d.ratingCount ? ' (' + d.ratingCount + ' penilaian)' : '') : undefined, sold: d.sold || undefined,
    variants: d.variants && d.variants.length ? d.variants.slice(0, 10).join(', ') : undefined,
    kind: d.kind, category: d.category || undefined,
    features: d.features && d.features.length ? d.features.slice(0, 8).join(' | ').slice(0, 800) : undefined,
    specs: d.specs && d.specs.length ? d.specs.slice(0, 20).map(([k, v]) => k + ': ' + v).join('; ').slice(0, 1200) : undefined,
    description: (d.description || '').slice(0, 1500)
  };
}

/** The product as one block of text for the "Deskripsi produk" field: what the GPT read from the link. */
export function describeProduct(d) {
  const lines = [];
  lines.push(d.name + (d.brand && !d.name.toLowerCase().includes(d.brand.toLowerCase()) ? ' — ' + d.brand : ''));
  if (d.category) lines.push('Kategori: ' + d.category);
  if (d.price) lines.push('Harga: ' + d.price + (d.priceAll && d.priceAll.length > 1 ? ' (' + d.priceAll.slice(0, 3).join(' | ') + ')' : ''));
  const social = [d.rating ? 'rating ' + d.rating + (d.ratingCount ? ' (' + d.ratingCount + ' penilaian)' : '') : '', d.sold ? d.sold + ' terjual' : ''].filter(Boolean).join(' · ');
  if (social) lines.push(social.charAt(0).toUpperCase() + social.slice(1));
  if (d.variants && d.variants.length) lines.push('Varian: ' + d.variants.slice(0, 10).join(', '));
  if (d.features && d.features.length) lines.push('Keunggulan:\n' + d.features.slice(0, 8).map((f) => '- ' + f).join('\n'));
  if (d.specs && d.specs.length) lines.push('Spesifikasi: ' + d.specs.slice(0, 12).map(([k, v]) => k + ': ' + v).join('; '));
  if (d.description) lines.push('Deskripsi: ' + d.description.slice(0, 1200));
  return lines.join('\n');
}

// intake field → value from the scanned page (only fields the content type actually asks for are filled)
const FILL = {
  namaProduk: (d) => d.name,
  produkClient: (d) => d.name,
  namaBrand: (d) => d.brand || d.name,
  namaApp: (d) => (d.kind === 'app' ? d.name : ''),
  namaTempat: (d) => d.name,
  deskripsiProduk: describeProduct,
  fiturUnggulan: (d) => (d.kind === 'app' ? (d.features.length ? d.features : d.specs.map(([k, v]) => k + ': ' + v)).slice(0, 8).map((f) => '- ' + f).join('\n') : ''),
  offer: (d) => (d.price ? 'Harga ' + d.price + (d.priceAll && d.priceAll.length > 1 ? ' (' + d.priceAll.slice(0, 2).join(' / ') + ')' : '') : '')
};

/**
 * Fill the content type's intake fields from the scan. A field the user typed is never overwritten; a field this
 * scan (or an earlier one) filled is refreshed. Returns the ids that were filled.
 */
export function fillIntake(project, d) {
  const ids = (project.contentType && project.contentType.intake) || [];
  const auto = (project.autoFill = project.autoFill || {});
  const filled = [];
  for (const id of ids) {
    const fn = FILL[id];
    const v = fn ? String(fn(d) || '').trim() : '';
    if (!v) continue;
    const cur = String(project.intake[id] || '').trim();
    if (cur && cur !== auto[id]) continue;
    project.intake[id] = v;
    auto[id] = v;
    filled.push(id);
  }
  return filled;
}

/** Which intake field holds the link for this content type ('' = the type has no product/app/place to scan). */
export function linkField(ct) {
  const ids = (ct && ct.intake) || [];
  for (const k of ['linkProduk', 'linkApp', 'linkBrand']) if (ids.includes(k)) return k;
  if (ids.includes('lokasiLink')) return 'lokasiLink';
  if (ct && (ct.kind === 'produk' || ids.some((k) => /^(namaProduk|namaBrand|produkClient|namaTempat|namaApp)$/.test(k)))) return 'linkProduk';
  return '';
}
