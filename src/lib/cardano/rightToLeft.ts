/**
 * One letter from the blocks Unicode defaults to Bidi_Class R or AL, merged.
 * Such a letter reorders the characters around it with no control character at
 * all, so the order on screen is not the order in the bytes. Every screen that
 * prints text chosen by a website asks this (`printableText`, `attachedData`);
 * the ranges are explained at `printableText`.
 */
export const RIGHT_TO_LEFT = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u;
