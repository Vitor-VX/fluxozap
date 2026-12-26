const RESERVED_PREFIXES = new Set(['api', 'uploads', 'assets', 'static', 'public', 'favicon.ico', 'musica']);

export function getActiveWorkspaceSlug(): string {
  try {
    const pathname = window.location.pathname || '/';
    // Canonical format: /w/:slug
    const matchW = pathname.match(/^\/w\/([a-zA-Z0-9][a-zA-Z0-9_-]{1,39})(?:\/|$)/);
    if (matchW && matchW[1]) {
      return matchW[1].toLowerCase();
    }

    // Fallback query param: ?workspace=slug
    const params = new URLSearchParams(window.location.search);
    const qSlug = params.get('workspace');
    if (qSlug && /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,39}$/.test(qSlug)) {
      return qSlug.toLowerCase();
    }

    // Friendly direct slug check (avoiding reserved prefixes)
    const firstSeg = pathname.split('/').filter(Boolean)[0];
    if (firstSeg && !RESERVED_PREFIXES.has(firstSeg.toLowerCase()) && firstSeg !== 'w') {
      if (/^[a-zA-Z0-9][a-zA-Z0-9_-]{1,39}$/.test(firstSeg)) {
        return firstSeg.toLowerCase();
      }
    }
  } catch {
    // ignore SSR/non-browser environments
  }
  return 'default';
}

export function getWorkspacePath(slug: string): string {
  const clean = (slug || 'default').toLowerCase().trim();
  return clean === 'default' ? '/' : `/w/${clean}`;
}

export function navigateToWorkspace(slug: string) {
  const target = getWorkspacePath(slug);
  if (window.location.pathname !== target) {
    window.location.href = target;
  }
}

let interceptorInstalled = false;

export function installWorkspaceFetchInterceptor() {
  if (interceptorInstalled || typeof window === 'undefined') return;
  interceptorInstalled = true;

  const originalFetch = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.pathname + input.search : input.url;

    const isRelativeApi = urlStr.startsWith('/api/');
    const isSameOriginApi =
      typeof window !== 'undefined' && urlStr.startsWith(`${window.location.origin}/api/`);

    if (isRelativeApi || isSameOriginApi) {
      const slug = getActiveWorkspaceSlug();
      const headers = new Headers(init?.headers || (input instanceof Request ? input.headers : undefined));
      if (!headers.has('X-Workspace-Id')) {
        headers.set('X-Workspace-Id', slug);
      }
      return originalFetch(input, { ...init, headers });
    }

    return originalFetch(input, init);
  };
}
