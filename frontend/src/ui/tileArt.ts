/**
 * Where each tile's artwork is, by name: `m1`, `front`, `back`, `white/p1`.
 *
 * The SVGs are bundled rather than served from `public/`, so each one's URL
 * carries a hash of its contents: the server can tell the browser to keep it
 * for good (`immutable`, as for everything under `assets/`), and the small
 * ones are inlined into the script outright. From `public/` they were
 * `no-cache`, so a phone that had dropped them from memory checked all forty
 * with the server before the calculator could draw -- on a table's patchy
 * connection that sometimes left the tiles blank until a reload.
 */
const ART = import.meta.glob<string>('./tiles/**/*.svg', { eager: true, query: '?url', import: 'default' });

export function tileArt(name: string): string {
  const url = ART[`./tiles/${name}.svg`];
  if (url === undefined) throw new Error(`no tile artwork named ${name}`);
  return url;
}

/**
 * Fetches every tile, and the limit names' font, once the app is idle, so the first calculator of a
 * session draws from the browser's cache instead of the network.
 */
export function warmTileArt(): void {
  const load = () => {
    for (const url of Object.values(ART)) new Image().src = url;
    // And the limit names' lettering, so a score's title never waits on it.
    void document.fonts?.load("1em 'Chuncito Limit'").catch(() => {});
  };
  // Safari has no idle callback: a couple of seconds in will do there.
  const idle = (window as { requestIdleCallback?: Window['requestIdleCallback'] }).requestIdleCallback;
  if (idle) idle.call(window, load, { timeout: 5000 });
  else setTimeout(load, 2000);
}
