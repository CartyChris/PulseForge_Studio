/** A window whose code is fetched when it is first opened (or once the studio is idle), so starting up stays quick. */
import { useEffect, useState, type ComponentType } from "react";
import { useStudio } from "../../state/store";

const all: Array<() => Promise<unknown>> = [];
export const loadLaterWindows = (): void => { for (const load of all) void load().catch(() => {}); };

export function later<P extends { onClose?: () => void }>(load: () => Promise<ComponentType<P>>): ComponentType<P> {
  let Window: ComponentType<P> | null = null;
  const get = async () => { Window ??= await load(); };
  all.push(get);
  return function Later(props: P) {
    const [, redraw] = useState(0);
    useEffect(() => {
      if (Window) return;
      let here = true;
      get().then(() => { if (here) redraw(1); }, () => {
        if (!here) return;
        useStudio.getState().toast("That window didn't download. Check your connection, or save and reload the page if the studio was updated while it was open", "error");
        props.onClose?.();
      });
      return () => { here = false; };
    }, []);
    return Window ? <Window {...props} /> : null;
  };
}
