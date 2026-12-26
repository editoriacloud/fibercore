/**
 * GPON serial forms shared by every driver. FiberCore stores the vendor form
 * (4-letter vendor id + 8 hex digits, e.g. ZTEGC0FFEE01); some OLTs print the
 * 16-hex form (the vendor id as ASCII hex, e.g. 5A544547C0FFEE01).
 */

/** 16-hex form → vendor form; anything else is returned upper-cased. */
export function vendorSerial(s: string): string {
  const h = s.trim().toUpperCase();
  if (/^[0-9A-F]{16}$/.test(h)) {
    const v = Buffer.from(h.slice(0, 8), 'hex').toString('latin1');
    if (/^[A-Z0-9]{4}$/.test(v)) return v + h.slice(8);
  }
  return h;
}

/** Vendor form → 16-hex form (what Huawei tables print). */
export function hexSerial(s: string): string {
  const v = s.trim().toUpperCase();
  return /^[A-Z0-9]{4}[0-9A-F]{8}$/.test(v) ? Buffer.from(v.slice(0, 4), 'latin1').toString('hex').toUpperCase() + v.slice(4) : v;
}
