import { useState, type UIEvent } from 'react';
import { singleWebView } from '../../lib/glass';
import { isMac } from '../../lib/platform';
import { useLimits } from '../../state/limits';
import { openBilling } from '../../state/remote';
import { useSurface } from '../../state/surface';
import { useUi } from '../../state/ui';
import { AccountRow } from './AccountRow';
import { ChatLists } from './ChatLists';
import { ModeSwitch } from './ModeSwitch';
import { Nav } from './Nav';
import { SurfaceChatLists } from './SurfaceChats';

/** Остаток почти закончился: кнопка под плитками, как на сайте, ведёт к сбросу использования. */
function ResetButton() {
  const available = useLimits((state) => state.value?.usageReset?.available === true);
  if (!available) return null;
  return <button type="button" className="side-reset" onClick={() => openBilling()}>Сбросить использование</button>;
}

/** Левое меню по образцу нового меню сайта: название с переключателем режима, плитки разделов, список чатов и нижний блок с аккаунтом. */
export function Sidebar() {
  const fixedNav = isMac() && singleWebView();
  const development = useUi((state) => state.scope === 'development');
  const site = useSurface((state) => state.status !== 'off');
  const [scrolled, setScrolled] = useState(false);
  const onScroll = (event: UIEvent<HTMLDivElement>) => {
    const next = event.currentTarget.scrollTop > 2;
    if (next !== scrolled) setScrolled(next);
  };
  return (
    <>
      <div className={`side-top${scrolled ? ' is-scrolled' : ''}`}>
        <span className="brand">
          <img className="brand-mark" src="/ui/assets/brand-mark.png" alt="" draggable={false} />
          <span className="brand-word">Докки</span>
          <ModeSwitch />
        </span>
      </div>
      {fixedNav && <Nav />}
      <div className="sidebar-scroll" onScroll={onScroll}>
        {!fixedNav && <Nav />}
        <ResetButton />
        {site && !development ? <SurfaceChatLists /> : <ChatLists />}
      </div>
      <AccountRow />
    </>
  );
}
