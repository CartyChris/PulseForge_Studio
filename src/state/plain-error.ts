/** "Import failed: TypeError: no notes in it" -> "Import failed: no notes in it". The name of the exception helps nobody who makes music. */
export const plainError = (text: string): string => text.replace(/(^|[:.] ?)(?:Uncaught )?\w*(?:Error|Exception): /g, "$1");
