// Amazon next to the local marketplaces: product links of every Amazon store, the Associates link (the user's own
// tracking ID, "tag=xxx-20") and the statement Amazon requires wherever that link is shared.
// The product page itself is read by linkscan.js like any shop (#productTitle, #feature-bullets, big images).

const STORES = 'com|ca|com\\.mx|com\\.br|co\\.uk|de|fr|it|es|nl|se|pl|com\\.be|com\\.tr|ae|sa|eg|in|sg|com\\.au|co\\.jp';
export const AMAZON_HOST = new RegExp('(^|\\.)amazon\\.(' + STORES + ')$', 'i');
// Amazon's own short links (from SiteStripe / the app share button): already the user's link, kept as they are
const SHORT_HOST = /^(amzn\.(to|asia|eu)|a\.co)$/i;

const hostOf = (url) => { try { return new URL(String(url || '')).hostname.replace(/^(www|smile|m)\./i, '').toLowerCase(); } catch (e) { return ''; } };

export const isAmazon = (url) => { const h = hostOf(url); return !!h && (AMAZON_HOST.test(h) || SHORT_HOST.test(h)); };

/** The 10-character product id (ASIN) of a product link, or ''. */
export function asinOf(url) {
  try {
    const u = new URL(String(url || ''));
    const m = u.pathname.match(/\/(?:dp|gp\/product|gp\/aw\/d|exec\/obidos\/asin|o\/asin)\/([A-Z0-9]{10})(?=[/?#]|$)/i);
    return m ? m[1].toUpperCase() : '';
  } catch (e) { return ''; }
}

/** "affiauto-20", "myshop0a-21": letters, digits and dashes, ending in -2 digits (the store's code). */
export const validTag = (tag) => /^[a-z0-9][a-z0-9-]{1,60}-\d{2}$/i.test(String(tag || '').trim());

/**
 * The link that goes into the caption: the clean product link (no tracking of the page it was found on) with the
 * user's tracking ID. A short link (amzn.to) is already the user's own link and is returned unchanged; a link
 * without an ASIN or a tag that is not a tracking ID gives ''.
 */
export function amazonLink(url, tag) {
  const h = hostOf(url);
  if (SHORT_HOST.test(h)) return String(url).trim();
  const asin = asinOf(url);
  if (!asin || !AMAZON_HOST.test(h) || !validTag(tag)) return '';
  return 'https://www.' + h + '/dp/' + asin + '?tag=' + String(tag).trim();
}

/** Does this link already carry an Associates tag (or is it an Amazon short link)? */
export const hasTag = (url) => { if (SHORT_HOST.test(hostOf(url))) return true; try { return validTag(new URL(url).searchParams.get('tag')); } catch (e) { return false; } };

// Amazon Associates Operating Agreement: this statement must be shown where the link is shared
export const ASSOCIATE_DISCLOSURE = {
  English: 'As an Amazon Associate I earn from qualifying purchases.',
  Indonesia: 'Sebagai Amazon Associate, saya mendapat komisi dari pembelian yang memenuhi syarat.',
  Malaysia: 'Sebagai Amazon Associate, saya mendapat komisen daripada pembelian yang layak.'
};

/** The spoken / written CTA of an Amazon product: TikTok and Shopee have no cart for it, the link is in the bio. */
export const ctaPlatform = (platform, url) => (isAmazon(url) && (!platform || platform === 'tiktok' || platform === 'shopee') ? 'reels' : platform);
