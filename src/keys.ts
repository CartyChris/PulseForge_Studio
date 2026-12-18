/** Is this key meant for the control that has focus (a text box, a slider's arrow keys) rather than the
 *  studio? A fader or checkbox you just clicked keeps focus, and must not swallow Space or ⌘Z. */
export function keyIsTaken(el: Pick<HTMLElement, "tagName" | "isContentEditable"> | null, key: string): boolean {
  if (!el) return false;
  if (el.isContentEditable || el.tagName === "TEXTAREA") return true;
  if (el.tagName === "SELECT") return key.startsWith("Arrow");
  if (el.tagName !== "INPUT") return false;
  const type = (el as HTMLInputElement).type;
  if (type === "range") return /^(Arrow|Home|End|Page)/.test(key);
  if (type === "checkbox" || type === "radio") return key === " " || key.startsWith("Arrow");
  return !["button", "submit", "reset", "color", "file"].includes(type);
}
