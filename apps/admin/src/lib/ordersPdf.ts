/**
 * Open the print sheet for these orders in a new tab. It opens the browser's
 * print dialog by itself; "Save as PDF" there gives the file. Printing beats
 * a PDF library here: the browser has DM Sans and the GH₵ sign already.
 */
export function openOrdersPdf(ids: string[]) {
  if (ids.length === 0) return;
  window.open(`/print/orders?ids=${ids.map(encodeURIComponent).join(",")}`, "_blank", "noopener");
}
