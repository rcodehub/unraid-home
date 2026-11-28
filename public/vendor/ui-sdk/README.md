# UI SDK (vendored, test branch only)

The browser build of [@ui-sdk/web](https://github.com/vercel-labs/ui) 0.1.0-beta.19 (Apache-2.0, see LICENSE),
copied unchanged from the package's `browser/web` folder. No build step: `public/js/ui-sdk.js` imports
the components the page uses from `web/<component>.js`.

To update: `npm pack @ui-sdk/web@<version>`, then replace `web/` with the package's `browser/web`.
