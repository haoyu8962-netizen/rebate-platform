// The H5 base address (config item h5_base_url) as the start of a page address: agreement texts
// (F1-02n) and activity pages (F1-18a). Pure.

/**
 * `h5BaseUrl` without its one trailing `/`, or null unless it is an absolute https address without
 * query or fragment.
 */
export function h5PageBase(h5BaseUrl: string): string | null {
  if (!h5BaseUrl.startsWith('https://')) return null;
  if (h5BaseUrl.includes('?') || h5BaseUrl.includes('#')) return null;
  let parsed: URL;
  try {
    parsed = new URL(h5BaseUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.hostname === '') return null;
  return h5BaseUrl.endsWith('/') ? h5BaseUrl.slice(0, -1) : h5BaseUrl;
}
