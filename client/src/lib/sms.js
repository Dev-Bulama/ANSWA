/** SMS pages the way networks bill them: 160 GSM characters (153 when split), 70 (67) otherwise. */
const GSM =
  /^[\n\r @£$¥èéùìòÇØøÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ!"#¤%&'()*+,\-./0-9:;<=>?¡A-ZÄÖÑÜ§¿a-zäöñüà^{}\\[~\]|€]*$/;

export const isGsm = (text) => GSM.test(String(text ?? ''));

export function smsPages(text) {
  const s = String(text ?? '');
  const [single, multi] = isGsm(s) ? [160, 153] : [70, 67];
  return s.length <= single ? 1 : Math.ceil(s.length / multi);
}

/** Characters that make a text cost more, e.g. ₦ or an emoji. */
export function costlyChars(text) {
  return [...new Set([...String(text ?? '')].filter((ch) => !GSM.test(ch)))];
}
