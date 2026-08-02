import { useCallback, useState } from "react";

const KEY = "codemap.drawerWidth";
const MIN = 340;
const MAX_RATIO = 0.75;

const clamp = (w: number) => Math.min(Math.max(w, MIN), Math.round(window.innerWidth * MAX_RATIO));

/** 右侧详情抽屉(边明细/节点详情)的宽度:左缘拖拽调整,localStorage 记忆,多个抽屉共享偏好。 */
export function useDrawerWidth() {
  const [width, setWidth] = useState(() => {
    try {
      const v = Number(localStorage.getItem(KEY));
      return v >= MIN ? clamp(v) : 460;
    } catch {
      return 460;
    }
  });

  const onResizeStart = useCallback((e: React.PointerEvent) => {
    e.preventDefault();
    const move = (ev: PointerEvent) => setWidth(clamp(window.innerWidth - ev.clientX));
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      try {
        localStorage.setItem(KEY, String(clamp(window.innerWidth - ev.clientX)));
      } catch {
        /* 忽略写入失败 */
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }, []);

  return { width, onResizeStart };
}
