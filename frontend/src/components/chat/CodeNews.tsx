import { useEffect, useState } from 'react';
import { CodeXml, X } from 'lucide-react';
import { api, cloudPath } from '../../lib/api';
import { useData } from '../../state/data';
import { useLimits } from '../../state/limits';
import { useChat } from '../../state/chatCore';
import { Dialog } from '../ui/Dialog';

interface News { revision: string; title: string; body: string }
const dismissed = new Set<string>();

/** Только режим кода. Обычная лента новостей остаётся в окне сайта. */
export function CodeNews() {
  const account = useData((s) => s.account?.user?.id);
  const supported = useLimits((s) => s.value?.expert);
  const busy = useChat((s) => s.running);
  const [news, setNews] = useState<(News & { key: string }) | null>(null);
  useEffect(() => {
    setNews(null);
    if (!account || !supported) return;
    const controller = new AbortController();
    void api<{ news?: News }>(cloudPath('code/news'), { signal: controller.signal }).then(({ news: item }) => {
      if (controller.signal.aborted || !item || typeof item.revision !== 'string' || typeof item.title !== 'string' || typeof item.body !== 'string') return;
      const key = `dokky-code-news:${account}:${item.revision}`;
      if (dismissed.has(key) || localStorage.getItem(key)) return;
      if (document.querySelector('dialog[open]') || document.querySelector('#prompt:focus:not(:placeholder-shown)')) return;
      setNews({ ...item, key });
    }).catch(() => undefined);
    return () => controller.abort();
  }, [account, supported]);
  if (!news || !account || !news.key.startsWith(`dokky-code-news:${account}:`) || busy) return null;
  const close = () => {
    dismissed.add(news.key);
    try { localStorage.setItem(news.key, '1'); } catch { /* в этой сессии уже закрыли */ }
    setNews(null);
  };
  return <Dialog open label={news.title} onClose={close} className="code-news">
    <header><CodeXml size={17} /> Докки Code
      <button type="button" className="icon-btn" onClick={close} aria-label="Закрыть новость"><X size={16} /></button>
    </header>
    <h2>{news.title}</h2><p>{news.body}</p>
    <button className="code-news-accept" type="button" onClick={close}>Понятно</button>
  </Dialog>;
}
