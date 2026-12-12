/**
 * App-height fix for home-screen web apps on iPhone.
 *
 * In iOS 26/27 standalone mode with `black-translucent`, WebKit draws the page from the very
 * top of the screen (under the status bar) but reports a layout viewport (`innerHeight`,
 * `100vh`, `100dvh`) that is short by the status-bar height. A full-height app therefore
 * stops ~60–70 pt above the bottom edge and the tab bar floats with an empty strip under it
 * (WebKit bugs 301994 and 316008). We measure the real visible height and publish it as
 * `--app-h`; CSS uses it for html/body/#root.
 */

export interface ViewportSample {
  innerWidth: number;
  innerHeight: number;
  screenWidth: number;
  screenHeight: number;
  /** env(safe-area-inset-top) in CSS px */
  safeTop: number;
  standalone: boolean;
  ios: boolean;
}

/** Height the app shell should fill. Pure so it can be unit-tested. */
export function appHeight(s: ViewportSample): number {
  const base = s.innerHeight;
  if (!s.standalone || !s.ios || s.safeTop <= 0) return base;
  const portrait = s.innerHeight >= s.innerWidth;
  const long = Math.max(s.screenWidth, s.screenHeight);
  const short = Math.min(s.screenWidth, s.screenHeight);
  const full = portrait ? long : short;
  const gap = full - base;
  // Only the specific bug shape: the viewport is short by about the top inset. Anything else
  // (keyboard, split view, a correct viewport) is left alone.
  if (gap >= 16 && gap <= s.safeTop + 12) return full;
  return base;
}

function readSafeTop(): number {
  const probe = document.createElement("div");
  probe.style.cssText = "position:fixed;top:0;left:0;width:0;visibility:hidden;pointer-events:none;padding-top:env(safe-area-inset-top,0px)";
  document.body.appendChild(probe);
  const v = parseFloat(getComputedStyle(probe).paddingTop) || 0;
  probe.remove();
  return v;
}

/** iPhone / iPad (iPadOS reports itself as a Mac with touch). */
export function isIOS(): boolean {
  return /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

export function sampleViewport(): ViewportSample {
  const nav = navigator as Navigator & { standalone?: boolean };
  const ios = isIOS();
  return {
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    screenWidth: window.screen.width,
    screenHeight: window.screen.height,
    safeTop: readSafeTop(),
    standalone: nav.standalone === true || window.matchMedia?.("(display-mode: standalone)").matches === true,
    ios,
  };
}

/** Starts keeping --app-h in sync. Returns a stop function. */
export function installViewportFix(): () => void {
  const root = document.documentElement;
  let raf = 0;
  const apply = () => {
    raf = 0;
    const s = sampleViewport();
    const h = appHeight(s);
    root.style.setProperty("--app-h", `${h}px`);
    root.dataset.standalone = s.standalone ? "1" : "0";
    root.dataset.vpfix = h !== s.innerHeight ? "1" : "0";
    if (import.meta.env.DEV && (s.standalone || location.search.includes("vpdebug"))) {
      let el = document.getElementById("pf-vpdebug");
      if (!el) { el = document.createElement("div"); el.id = "pf-vpdebug"; el.style.cssText = "position:fixed;left:50%;top:45%;transform:translateX(-50%);z-index:99999;background:#ff0;color:#000;font:12px monospace;padding:6px;pointer-events:none;white-space:pre"; document.body.appendChild(el); }
      el.textContent = `inner ${s.innerWidth}x${s.innerHeight}\nscreen ${s.screenWidth}x${s.screenHeight}\nsafeTop ${s.safeTop} sa=${s.standalone}\napp-h ${h}`;
    }
  };
  const schedule = () => { if (!raf) raf = requestAnimationFrame(apply); };
  apply();
  // iOS Safari (outside the home-screen app) ignores user-scalable=no; its own pinch events can be refused
  const noZoom = (e: Event) => e.preventDefault();
  document.addEventListener("gesturestart", noZoom);
  document.addEventListener("gesturechange", noZoom);
  window.addEventListener("resize", schedule);
  window.addEventListener("orientationchange", schedule);
  window.visualViewport?.addEventListener("resize", schedule);
  // iOS settles the viewport a moment after launch and after rotation.
  const t1 = setTimeout(apply, 300), t2 = setTimeout(apply, 1200);
  return () => {
    document.removeEventListener("gesturestart", noZoom);
    document.removeEventListener("gesturechange", noZoom);
    window.removeEventListener("resize", schedule);
    window.removeEventListener("orientationchange", schedule);
    window.visualViewport?.removeEventListener("resize", schedule);
    clearTimeout(t1); clearTimeout(t2);
    if (raf) cancelAnimationFrame(raf);
  };
}
