import { ArrowLeft, BookOpen, ExternalLink, Search, ThumbsDown, ThumbsUp } from 'lucide-react';
import { useEffect, useState } from 'react';
import { APP_NAME, type KbArticleDto, type KbCategoryDto } from '@crm-studio/shared';
import { SafeHtml } from '../../components/SafeHtml.js';
import { apiFetch } from '../../lib/api.js';

export function PublicKbPage({ initialSlug }: { initialSlug?: string }) {
  const [categories, setCategories] = useState<KbCategoryDto[]>([]);
  const [articles, setArticles] = useState<KbArticleDto[]>([]);
  const [selectedSlug, setSelectedSlug] = useState<string | null>(initialSlug ?? null);
  const [activeArticle, setActiveArticle] = useState<KbArticleDto | null>(null);
  const [categorySlug, setCategorySlug] = useState<string>('');
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [voted, setVoted] = useState<boolean | null>(null);

  async function loadList(cat = categorySlug, q = query) {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (cat) qs.set('category', cat);
      if (q.trim()) qs.set('q', q.trim());
      const res = await apiFetch<{ categories: KbCategoryDto[]; articles: KbArticleDto[] }>(`/api/v1/public/kb${qs.toString() ? `?${qs}` : ''}`);
      setCategories(res.categories);
      setArticles(res.articles);
    } finally {
      setLoading(false);
    }
  }

  async function openArticle(slug: string) {
    setSelectedSlug(slug);
    setVoted(null);
    window.history.replaceState(null, '', `/kb/${encodeURIComponent(slug)}`);
    const res = await apiFetch<{ article: KbArticleDto }>(`/api/v1/public/kb/articles/${encodeURIComponent(slug)}`);
    setActiveArticle(res.article);
  }

  async function vote(helpful: boolean) {
    if (!activeArticle || voted !== null) return;
    const res = await apiFetch<{ article: KbArticleDto }>(`/api/v1/public/kb/articles/${encodeURIComponent(activeArticle.slug)}/vote`, {
      method: 'POST',
      body: JSON.stringify({ helpful }),
    });
    setActiveArticle(res.article);
    setVoted(helpful);
  }

  useEffect(() => {
    void loadList();
    if (initialSlug) {
      void openArticle(initialSlug);
    }
  }, []);

  return (
    <div style={{ minHeight: '100vh', background: 'var(--bg)', color: 'var(--text)' }}>
      <header
        style={{
          borderBottom: '1px solid var(--border)',
          background: 'var(--surface)',
          padding: '14px 24px',
        }}
      >
        <div className="row" style={{ maxWidth: 960, margin: '0 auto', gap: 12 }}>
          <img src="/favicon.svg" alt="" width={22} height={22} style={{ borderRadius: 5 }} />
          <strong>{APP_NAME} Knowledge Base</strong>
          <span className="sp" />
          <a href="/portal" className="btn btn-secondary btn-sm">
            <ExternalLink size={13} /> Client Portal
          </a>
        </div>
      </header>

      <main style={{ maxWidth: 960, margin: '0 auto', padding: '28px 24px 64px' }}>
        {activeArticle && selectedSlug ? (
          <div className="col" style={{ gap: 18 }}>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              style={{ alignSelf: 'flex-start' }}
              onClick={() => {
                setActiveArticle(null);
                setSelectedSlug(null);
                window.history.replaceState(null, '', '/kb');
              }}
            >
              <ArrowLeft size={14} /> All articles
            </button>

            <article className="panel" style={{ padding: 28 }}>
              <div className="row" style={{ gap: 8, marginBottom: 8 }}>
                {activeArticle.categoryName && <span className="badge">{activeArticle.categoryName}</span>}
                <span className="faint" style={{ fontSize: 12 }}>
                  {activeArticle.viewCount} views · Updated {new Date(activeArticle.updatedAt).toLocaleDateString()}
                </span>
              </div>
              <h1 style={{ margin: '0 0 10px', fontSize: 24 }}>{activeArticle.title}</h1>
              {activeArticle.summary && (
                <p className="muted" style={{ margin: '0 0 20px', fontSize: 14.5 }}>
                  {activeArticle.summary}
                </p>
              )}
              <SafeHtml style={{ fontSize: 14.5, lineHeight: 1.7, color: 'var(--text)' }} html={activeArticle.bodyHtml} />

              <div
                style={{
                  marginTop: 28,
                  paddingTop: 18,
                  borderTop: '1px solid var(--border)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 12,
                  flexWrap: 'wrap',
                }}
              >
                <span style={{ fontWeight: 500, fontSize: 13.5 }}>Was this article helpful?</span>
                <button
                  type="button"
                  className={`btn btn-sm ${voted === true ? 'btn-primary' : 'btn-secondary'}`}
                  disabled={voted !== null}
                  onClick={() => void vote(true)}
                >
                  <ThumbsUp size={13} /> Yes ({activeArticle.helpfulYes})
                </button>
                <button
                  type="button"
                  className={`btn btn-sm ${voted === false ? 'btn-primary' : 'btn-secondary'}`}
                  disabled={voted !== null}
                  onClick={() => void vote(false)}
                >
                  <ThumbsDown size={13} /> No ({activeArticle.helpfulNo})
                </button>
                {voted !== null && (
                  <span className="muted" style={{ fontSize: 12.5 }}>
                    Thank you for your feedback!
                  </span>
                )}
              </div>
            </article>
          </div>
        ) : (
          <div className="col" style={{ gap: 22 }}>
            <div className="panel" style={{ padding: 24 }}>
              <h1 style={{ margin: '0 0 6px', fontSize: 24 }}>How can we help?</h1>
              <p className="muted" style={{ margin: '0 0 14px' }}>
                Search guides, billing tutorials, and product answers.
              </p>
              <form
                className="row"
                style={{ gap: 8 }}
                onSubmit={e => {
                  e.preventDefault();
                  void loadList(categorySlug, query);
                }}
              >
                <div className="row grow" style={{ position: 'relative' }}>
                  <Search size={15} className="muted" style={{ position: 'absolute', left: 10 }} />
                  <input
                    className="input grow"
                    style={{ paddingLeft: 32 }}
                    placeholder="Search knowledge base articles…"
                    value={query}
                    onChange={e => setQuery(e.target.value)}
                  />
                </div>
                <button type="submit" className="btn btn-primary">
                  Search
                </button>
              </form>
            </div>

            {categories.length > 0 && (
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className={`btn btn-sm ${categorySlug === '' ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => {
                    setCategorySlug('');
                    void loadList('', query);
                  }}
                >
                  All Categories
                </button>
                {categories.map(c => (
                  <button
                    key={c.id}
                    type="button"
                    className={`btn btn-sm ${categorySlug === c.slug ? 'btn-primary' : 'btn-secondary'}`}
                    onClick={() => {
                      setCategorySlug(c.slug);
                      void loadList(c.slug, query);
                    }}
                  >
                    <BookOpen size={13} /> {c.name} ({c.articleCount})
                  </button>
                ))}
              </div>
            )}

            <div className="col" style={{ gap: 10 }}>
              {loading ? (
                <div className="panel" style={{ padding: 24 }}>
                  <span className="muted">Loading articles…</span>
                </div>
              ) : articles.length === 0 ? (
                <div className="panel" style={{ padding: 28, textAlign: 'center' }}>
                  <span className="muted">No matching published articles found.</span>
                </div>
              ) : (
                articles.map(a => (
                  <button
                    key={a.id}
                    type="button"
                    className="panel"
                    style={{
                      padding: 16,
                      textAlign: 'left',
                      cursor: 'pointer',
                      border: '1px solid var(--border)',
                    }}
                    onClick={() => void openArticle(a.slug)}
                  >
                    <div className="row" style={{ gap: 8, marginBottom: 4 }}>
                      <strong style={{ fontSize: 15 }}>{a.title}</strong>
                      {a.categoryName && <span className="badge">{a.categoryName}</span>}
                    </div>
                    {a.summary && (
                      <div className="muted" style={{ fontSize: 13 }}>
                        {a.summary}
                      </div>
                    )}
                    <div className="faint" style={{ fontSize: 11.5, marginTop: 8 }}>
                      {a.viewCount} views · {a.helpfulYes} found helpful
                    </div>
                  </button>
                ))
              )}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
