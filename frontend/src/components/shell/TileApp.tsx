import { ArrowLeft, ArrowRight, PanelLeft } from 'lucide-react';
import { useEffect, useState } from 'react';
import { startMirror, type Role } from '../../lib/mirror';
import { guarded } from '../../state/overlay';
import { goBack, goForward, togglePanel } from '../../state/remote';
import { useUi } from '../../state/ui';
import { canGoBack, canGoForward, useNav } from '../../state/view';
import { DialogHost } from '../ui/DialogHost';
import { TileComposer } from '../chat/ComposerField';
import { TileControl } from '../chat/TileControl';
import { isBarControl, useComposerBar } from '../../state/composerBar';
import { TilePill, TileProduct } from '../chat/SiteSurface';
import { Inspector } from '../inspector/Inspector';
import { Sidebar } from '../sidebar/Sidebar';

/** Содержимое нативной плитки Liquid Glass: левое меню и кнопки навигации, которые в главном виде при открытом меню прячутся под плиткой. */
export function TileApp({ role }: { role: Role }) {
  const [ready, setReady] = useState(false);
  useEffect(() => startMirror(() => setReady(true)), []);
  const wide = useUi((s) => s.leftWide !== null);
  const back = useNav(canGoBack) || wide;
  const forward = useNav(canGoForward);
  const control = useComposerBar((bar) => (isBarControl(role) ? bar[role] : null));
  if (isBarControl(role) && (control || role === 'mode')) return <>{ready && control && <TileControl id={role} control={control} />}</>;
  if (role === 'composer') return <>{ready && <TileComposer />}</>;
  if (role === 'product') return <>{ready && <TileProduct />}</>;
  if (role === 'pill') return <>{ready && <TilePill />}</>;
  if (role === 'inspector') {
    return (
      <div id="tile-inspector" className="tile-inspector">
        <div className="panel-inner inspector-panel">{ready && <Inspector />}</div>
        <DialogHost />
      </div>
    );
  }
  return (
    <div id="tile-sidebar" className="tile-sidebar">
      <div className="shell-controls shell-controls-left" role="toolbar" aria-label="Навигация">
        <button id="toggle-left" className="shell-button" type="button" title="Главное меню" aria-label="Главное меню" aria-expanded="true" onClick={guarded(() => togglePanel('left'))}>
          <PanelLeft aria-hidden="true" />
        </button>
        <button id="nav-back" className="shell-button" type="button" title="Назад" aria-label="Назад" disabled={!back} onClick={guarded(goBack)}>
          <ArrowLeft aria-hidden="true" />
        </button>
        <button id="nav-forward" className="shell-button" type="button" title="Вперёд" aria-label="Вперёд" disabled={!forward} onClick={guarded(goForward)}>
          <ArrowRight aria-hidden="true" />
        </button>
      </div>
      <div className="panel-inner sidebar-panel">{ready && <Sidebar />}</div>
    </div>
  );
}
