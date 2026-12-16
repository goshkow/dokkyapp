import { useEffect, useState } from 'react';
import { CodeXml, X } from 'lucide-react';
import { api, cloudPath } from '../../lib/api';
import { useData } from '../../state/data';
import { useLimits } from '../../state/limits';
import { useChat } from '../../state/chatCore';
import { Dialog } from '../ui/Dialog';

interface News { revision: string; title: string; body: string; cover?: string }
const dismissed = new Set<string>();

// поддерживаем список из редактора новостей без вставки произвольного HTML
function NewsBody({ body }: { body: string }) {
  const lines = body.trim().split(/\r?\n/).filter(Boolean);
  if (!lines.every((line) => line.startsWith('- '))) return <p>{body}</p>;
  return <ul>{lines.map((line, i) => {
    const text = line.slice(2);
    const item = /^<b>([^<>]+)<\/b> - (.+)$/.exec(text);
    return <li key={i}>{item ? <><strong>{item[1]}</strong> - {item[2]}</> : text}</li>;
  })}</ul>;
}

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
      if (dismissed.has(key)) return;
      try { if (localStorage.getItem(key)) return; } catch { /* остаётся отметка в памяти */ }
      const show = () => {
        if (controller.signal.aborted) return;
        const once = { once: true, signal: controller.signal };
        if (document.hidden) return document.addEventListener('visibilitychange', show, once);
        const dialog = document.querySelector('dialog[open]');
        if (dialog) {
          // React может удалить диалог без события close
          const observer = new MutationObserver(() => {
            if (dialog.isConnected && dialog.hasAttribute('open')) return;
            observer.disconnect();
            show();
          });
          observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['open'] });
          controller.signal.addEventListener('abort', () => observer.disconnect(), { once: true });
          return;
        }
        const draft = document.querySelector('#prompt:focus:not(:placeholder-shown)');
        if (draft) return draft.addEventListener('blur', show, once);
        setNews({ ...item, key });
      };
      show();
    }).catch(() => undefined);
    return () => controller.abort();
  }, [account, supported]);
  if (!news || !account || !news.key.startsWith(`dokky-code-news:${account}:`) || busy) return null;
  const close = () => {
    dismissed.add(news.key);
    try { localStorage.setItem(news.key, '1'); } catch { /* в этой сессии уже закрыли */ }
    setNews(null);
  };
  const expert = news.cover === 'expert';
  return <Dialog open label={news.title} onClose={close} className="code-news">
    <div className="code-news-scroll" tabIndex={0}>
      {expert ? <img src="/ui/expert.webp" className="code-news-banner" alt="" />
        : <header><CodeXml size={17} /> Докки Code</header>}
      <div className="code-news-copy">
        <h2>{news.title}</h2>
        <NewsBody body={news.body} />
      </div>
    </div>
    <button type="button" className="code-news-close" data-cover={expert} onClick={close} aria-label="Закрыть новость"><X size={18} /></button>
    <footer><button className="code-news-accept" type="button" onClick={close}>Понятно</button></footer>
  </Dialog>;
}
