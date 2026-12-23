// Cloudflare Pages serves index.html for "/" and 404.html, with a real 404 status, for any
// address not listed in public/_redirects. Both are the app itself, so an unknown address
// still shows the in-app "page not found" screen.
import { copyFileSync } from 'node:fs';

for (const name of ['index.html', '404.html']) {
  copyFileSync('dist/browser/index.csr.html', `dist/browser/${name}`);
}
