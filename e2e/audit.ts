/** What a person would trip over on a page, measured in the browser: text that is hard to read or cut off, controls that are
 *  covered, tiny or nameless. Give it to page.evaluate(). Each finding is one line, the same line for the same finding. */
import type { Page } from "@playwright/test";

export interface AuditOptions { /** also ask for controls big enough for a finger: 40 px high, and 28 wide where several stand in a row */ touch?: boolean; /** look only inside this */ within?: string }

export function audit(page: Page, options: AuditOptions = {}): Promise<string[]> {
  return page.evaluate(({ touch, within }) => {
    type Rgba = [number, number, number, number];
    const root = (within ? [...document.querySelectorAll(within)].at(-1) : null) ?? document.body;
    const probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    const seen = new Map<string, Rgba>();
    const rgba = (css: string): Rgba => {
      let c = seen.get(css);
      if (!c) { probe.clearRect(0, 0, 1, 1); probe.fillStyle = "#000"; probe.fillStyle = css; probe.fillRect(0, 0, 1, 1); const d = probe.getImageData(0, 0, 1, 1).data; c = [d[0]!, d[1]!, d[2]!, d[3]! / 255]; seen.set(css, c); }
      return c;
    };
    const over = (top: Rgba, under: Rgba): Rgba => [0, 1, 2].map((i) => top[i]! * top[3] + under[i]! * (1 - top[3])).concat(1) as Rgba;
    const lum = (c: Rgba) => { const [r, g, b] = c.slice(0, 3).map((v) => { const x = v! / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!; };
    const ratio = (a: Rgba, b: Rgba) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
    const COLOR = /(?:rgba?|color|oklab|oklch|color-mix)\((?:[^()]|\([^()]*\))*\)|#[0-9a-f]{3,8}/gi;
    /** what may lie behind an element: one colour, or the stops of a gradient */
    const behind = (el: Element): Rgba[] => {
      const layers: Rgba[][] = [];
      for (let e: Element | null = el; e; e = e.parentElement) {
        const r = e.getBoundingClientRect(), q = el.getBoundingClientRect(), x = q.left + q.width / 2, y = q.top + q.height / 2;
        if (x < r.left || x > r.right || y < r.top || y > r.bottom) continue; // hangs out of it
        const s = getComputedStyle(e), flat = rgba(s.backgroundColor), stops = s.backgroundImage.includes("gradient") && s.backgroundClip !== "text" ? (s.backgroundImage.match(COLOR) ?? []).map(rgba) : [];
        if (stops.length) layers.push(stops);
        if (flat[3] > 0) layers.push([flat]);
        if (flat[3] === 1 || (stops.length && stops.every((c) => c[3] === 1))) break;
      }
      let under: Rgba[] = [rgba(getComputedStyle(document.body).backgroundColor)];
      for (const l of layers.reverse()) under = l.flatMap((c) => under.map((u) => over(c, u))).slice(0, 12);
      return under;
    };
    const visible = (el: Element) => { const r = el.getBoundingClientRect(); return r.width > 1 && r.height > 1 && r.right > 0 && r.left < innerWidth && r.bottom > 0 && r.top < innerHeight && el.checkVisibility({ opacityProperty: true, visibilityProperty: true }); };
    const name = (el: Element) => `${el.tagName.toLowerCase()}${typeof el.className === "string" && el.className ? `.${el.className.trim().split(/\s+/).filter((c) => !/^(on|active)$/.test(c)).slice(0, 2).join(".")}` : ""}`;
    const words = (el: Element) => (el.getAttribute("aria-label") || (el as HTMLElement).innerText || el.getAttribute("title") || (el as HTMLInputElement).placeholder || "").trim().replace(/\s+/g, " ").slice(0, 36);
    const out = new Set<string>();
    // text
    for (const el of root.querySelectorAll<HTMLElement>("*")) {
      if (el.closest("svg, option, .toasts") || !visible(el)) continue;
      const own = [...el.childNodes].filter((n) => n.nodeType === 3 && n.textContent!.trim()).map((n) => n.textContent!.trim()).join(" ");
      const field = el instanceof HTMLInputElement && !/range|checkbox|color|radio|file/.test(el.type) || el instanceof HTMLSelectElement;
      if (!own && !field) continue;
      const s = getComputedStyle(el), color = rgba(s.color);
      const off = el.closest(":disabled, [aria-disabled=true], .muted");
      let alpha = 1; for (let e: Element | null = el; e; e = e.parentElement) alpha *= Number(getComputedStyle(e).opacity);
      if (!off && s.backgroundClip !== "text" && s.webkitTextFillColor !== "rgba(0, 0, 0, 0)" && /\w/.test(own || "x")) {
        const big = parseFloat(s.fontSize) >= 24 || (parseFloat(s.fontSize) >= 18.6 && Number(s.fontWeight) >= 700);
        const worst = Math.min(...behind(el).map((b) => ratio(over([color[0], color[1], color[2], color[3] * alpha], b), b)));
        if (worst < (big ? 3 : 4.5)) out.add(`contrast ${worst.toFixed(1)} ${name(el)} "${own.slice(0, 30)}"`);
      }
      if (/hidden|clip/.test(s.overflowX) && el.scrollWidth > el.clientWidth + 1 && own) out.add(`cut off ${name(el)} "${own.slice(0, 50)}" ${el.clientWidth}/${el.scrollWidth}${el.closest("[title]") ? " (has title)" : ""}`);
      if (parseFloat(s.fontSize) < 9.5) out.add(`small text ${s.fontSize} ${name(el)} "${own.slice(0, 30)}"`);
    }
    // controls
    const CONTROL = "button, a[href], input:not([type=file]), select, textarea, [role=button], [role=menuitem], [role=switch], [role=radio], [role=slider], [role=spinbutton], [role=tab], summary, [tabindex='0']";
    for (const el of root.querySelectorAll<HTMLElement>(CONTROL)) {
      if (!visible(el) || getComputedStyle(el).pointerEvents === "none") continue;
      const label = el.closest("label") ?? (el.id ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`) : null);
      const named = words(el) || el.getAttribute("aria-labelledby") || label?.textContent?.trim();
      if (!named) out.add(`no name ${name(el)}`);
      const target = /checkbox|radio/.test((el as HTMLInputElement).type ?? "") && label ? (label as HTMLElement) : el;
      const r = target.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
      // scrolled out of its box: reachable by scrolling
      let hidden = x < 0 || x > innerWidth || y < 0 || y > innerHeight;
      for (let b = target.parentElement; b && !hidden; b = b.parentElement) { if (/auto|scroll|hidden|clip/.test(getComputedStyle(b).overflow)) { const q = b.getBoundingClientRect(); hidden = x < q.left + 2 || x > q.right - 2 || y < q.top + 2 || y > q.bottom - 2; } }
      if (hidden) continue;
      const mine = (e: Element | null) => !!e && (target.contains(e) || e.contains(target) || !!label?.contains(e));
      const at = document.elementFromPoint(x, y);
      if (!mine(at) && !at?.closest(".toasts")) out.add(`covered ${name(el)} "${words(el)}" by ${at ? name(at) : "nothing"}`);
      if (touch && !el.matches("[role=slider], input[type=range], .st, .step")) {
        const hit = (dx: number, dy: number) => { const e = document.elementFromPoint(x + dx, y + dy); return !!e && (target.contains(e) || !!label?.contains(e)); };
        const w = Math.max(r.width, hit(-19, 0) && hit(19, 0) ? 40 : 0), h = Math.max(r.height, hit(0, -19) && hit(0, 19) ? 40 : 0);
        if (w < 27.5 || h < 39.5) out.add(`tiny ${name(el)} ${Math.round(w)}x${Math.round(h)} "${words(el)}"`);
      }
    }
    if (document.documentElement.scrollWidth > innerWidth + 1) out.add(`page wider than the screen ${document.documentElement.scrollWidth}/${innerWidth}`);
    return [...out];
  }, options);
}
