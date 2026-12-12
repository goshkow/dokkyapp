import type { CSSProperties, ReactNode } from 'react';
import { surfaceIconMarkup } from '../../lib/surfaceIcon';

/** Иконка с сайта: очищенный SVG, цвет берёт из currentColor. Без годной иконки - запасная. */
export function SurfaceIcon({ icon, fallback, style }: { icon: string; fallback: ReactNode; style?: CSSProperties }) {
  const markup = surfaceIconMarkup(icon);
  if (!markup) return <>{fallback}</>;
  return <span className="surface-icon" style={style} aria-hidden="true" dangerouslySetInnerHTML={{ __html: markup }} />;
}
