# Homepage

The homepage shows a synthetic local rewrite with an explicit replacement.
The assurance page describes limits, failure handling and retention.
The public site is a Zola build of Markdown, HTML templates, and CSS. Python 3.11+
is the only prerequisite for the launcher. It downloads Zola 0.23.6 during first
setup, verifies the pinned archive checksum, and reuses the cache thereafter.
No application build or model download is needed.

Zola keeps content in Markdown and layouts in HTML templates while producing
plain files for GitHub Pages. CSS scroll timelines provide progressive parallax;
unsupported browsers and reduced-motion preferences receive the static layout.
This avoids a browser runtime and keeps the landing page independent of the
native mod's release pipeline.

```sh
python3 scripts/site.py serve
python3 scripts/site.py build
python3 scripts/site.py check
```

Preview listens on `127.0.0.1:1111`. Zola’s development server uses live reload;
the production artifact in `site/public` contains no JavaScript. Use a plain
static server to inspect the production artifact. Both build and check validate
local links, anchors, and the absence of active or external resources.

For browser regression checks, install the repository development dependencies
with `npm ci`, install the test browser with `./node_modules/.bin/playwright install chromium`,
and run `npm run site:test`. This checks JavaScript-disabled reading, reduced
motion, narrow layouts, local resource requests, and scroll-driven transforms.
Screenshots are saved under `.cache/site/`.

The Python launcher copies the bundled preview PNG for local drafts.
Run `npm run site:test` to produce the final Pages directory. The Chromium
step renders `docs/assets/social-preview.svg` into `site/public/social-preview.png`
with scripting and network requests disabled. It checks the text, dimensions
and published bytes before Pages uploads the directory.

## Appearance

`static/style.css` owns the shared theme. Components use semantic color tokens
from its `theme` layer; the screen-only `prefers-color-scheme: dark` palette
changes those tokens for every template. This follows the token-based approach
used by `awill1988/awill1988.github.io`, adapted to Savior's gold and olive palette.
Keep component rules independent of the active theme. Add colors to the palette
rather than placing literal colors in component selectors.

The site follows the browser's light or dark preference without scripts,
cookies, or stored settings. The installation panel retains its dark surface in
both screen themes, with its own foreground and focus colors. Print uses the
light palette and a light installation panel. The gold Savior asset remains
unchanged; only the monochrome GitHub icon adapts to dark backgrounds.

`npm run site:test` checks both palettes at desktop and narrow widths with
JavaScript disabled, text and focus contrast, preference changes without a
reload, and the print palette. Review the homepage, assurance page, and 404
screenshots alongside the checks before publishing.

## Release claims

`zola.toml` owns release status and the command-line example. The launcher blocks a
released state until a separate assurance decision changes that gate. The public
assurance page records the current interception boundary. The existing
installed-release gate exercises both replacement strategies and failure cases;
it does not establish full host egress coverage.
Run the example after building and fetching the model. Compare its output
with both cards before changing the example or detector.

## Publication

The `site` workflow can test a specified revision. The `publish site` workflow
builds eligible changes on `main` and deploys the Pages artifact. Enable GitHub Actions as the Pages source, verify ownership of
`yourmood.ai`, and configure `savior.yourmood.ai` in Pages before creating the DNS
CNAME from `savior` to `yourmoodai.github.io`. Enable HTTPS when its certificate
is ready. Actions publishing does not require a repository `CNAME` file.

Check mobile and desktop layouts, keyboard focus, 200% zoom, reduced motion, and
the static fallback before publication. Confirm the persistent unreleased label
and installation notice remain readable. The page must make no third-party
resource requests. Local inference and whole-host privacy are distinct claims.
