# Install

`npm install check-if-css-is-disabled`

The package is distributed with the following builds available:

- `dist/check-if-css-is-disabled.cjs`: CommonJS bundle: `const checkIfCssIsDisabled = require('check-if-css-is-disabled')`
- `dist/check-if-css-is-disabled.js`: Standalone bundle that can be included via `<script>` tags. Declares a global variable called: `checkIfCssIsDisabled`
- `dist/check-if-css-is-disabled.min.js`: Minified standalone bundle that can be included via `<script>` tags. Declares a global variable called: `checkIfCssIsDisabled`. Also works as a minified CommonJS bundle: `const checkIfCssIsDisabled = require('check-if-css-is-disabled/min')`
- `dist/check-if-css-is-disabled.mjs`: ES module: `import checkIfCssIsDisabled from 'check-if-css-is-disabled'`
- `dist/check-if-css-is-disabled.min.mjs`: Minified ES module: `import checkIfCssIsDisabled from 'check-if-css-is-disabled/min'`

# Use

Place this `<script>` tag with a small amount of inline JS before any `<link>` tags in your HTML:

```html
<script>window.addEventListener('error', (event) => { if (event.target?.matches?.('link[rel~=stylesheet i]:not([rel~=alternate i])')) { window.linkTagError = true } }, true)</script>
```

That will make it possible for this library to know about any CSS files that fail to load. It only looks at stylesheets, so a failed `<link rel="preload">`, icon, or other non-stylesheet `<link>` tag will not be mistaken for broken CSS. Neither will a failed alternate stylesheet (`<link rel="alternate stylesheet">`), because the page does not use one unless the user picks it.

It's important for that script to be inlined *before* any `<link>` tags so that if any `<link>` tag fails to load, this module will be made aware of that even if this module is initialized after the CSS files are loaded or fail to load.

Then in your JavaScript, include this module before any other JS executes. Here's an example using the CommonJS version:

```javascript
// this will stop the JS from executing if CSS is disabled or a CSS file fails to load; it will also remove any existing CSS from the DOM
require('check-if-css-is-disabled')()
```

By default, this module will take the following actions in response to CSS being disabled or any `<link>` tag failing to load:

- If CSS is disabled at the browser level, this module will emit the `cssDisabled` event and then throw a JS error to prevent any further JS from executing.
- If a CSS file fails to load at any time during your application's execution, this module will remove all stylesheet `<link>` tags and `<style>` tags from the DOM and emit the `cssDisabled` event so that you can undo any DOM manipulations and then stop any further JS from executing yourself. If the CSS file had already failed to load by the time this module was called, it will also throw a JS error to prevent any further JS from executing. This covers stylesheets anywhere in the document, including ones added to the `<body>` or inserted later by your own JS.
  - You can exempt certain `<link>` or `<style>` tags from being removed by supplying a list of IDs to `params`, e.g. `{ exemptedIds: ['someTagToKeep', 'someOtherTagToKeep', 'etc'] }` where an example tag to not remove would be `<style id="someTagToKeep">...</style>`.

The `cssDisabled` event is emitted at most once per call to this module, even if several stylesheets fail. Calling the module again replaces the previous call's listener and settings, so it will not emit duplicate events.

The module should be called once the document has finished parsing, e.g. from a deferred script or a module script. It can also be called from a script in the `<head>` before the `<body>` exists, except with the `snapshot` flag described below, which throws an error in that case because there is no markup to capture yet.

To listen for the `cssDisabled` event, do this:

```javascript
window.addEventListener('cssDisabled', (event) => {
  // undo any DOM manipulations and then stop any further JS from executing
  document.body.classList.replace('js', 'no-js') // example DOM manipulation to undo
  console.error(event.detail.message) // says whether CSS is disabled or a stylesheet failed to load
})
```

You can prevent any of the above actions from being taken by supplying a `justCheck` flag to `params` e.g. `{ justCheck: true }`, after which you can handle responding to CSS being disabled or a `<link>` tag not loading entirely yourself like this:

```javascript
const checkIfCssIsDisabled = require('check-if-css-is-disabled')
const cssIsDisabled = checkIfCssIsDisabled({ justCheck: true }) // returns `true` if CSS is disabled or a stylesheet failed to load and `false` otherwise; all params are optional
if (cssIsDisabled) {
  // do things if CSS is disabled
}
```

*(The `cssDisabled` event will be emitted regardless of whether the `justCheck` flag is set to true or not.)*

## What this module cannot detect

- **Stylesheets inside shadow roots.** The browser does not let their `error` events out of the shadow root, so the module never hears about them failing. They are not removed when another stylesheet fails either.
- **A `<style>` tag whose `@import` fails.** Chrome and Safari fire the same `error` event when a Content-Security-Policy blocks an inline `<style>` tag, so the module cannot tell a failed `@import` from a blocked style. Load the imported file with a `<link>` tag instead if you need its failure to be detected.
- **Stylesheets loaded through a preload.** With the `<link rel="preload" as="style" onload="this.rel='stylesheet'">` pattern, a file that fails to load never becomes a stylesheet, so its failure is ignored like any other failed preload. The `<link rel="stylesheet" media="print" onload="this.media='all'">` pattern is covered, because that `<link>` tag is a stylesheet from the start.

## Restoring the initial markup

If CSS fails, any JS enhancements that already applied can leave the page in a worse state than no JS at all, because the enhanced DOM was designed for styles that aren't there. To help with that, this module can keep a copy of the markup exactly as the server sent it and hand you a function that puts it back.

This is opt-in, and restoring never happens automatically. Set the `snapshot` flag to `params` e.g. `{ snapshot: true }` to capture the markup, then call `restoreInitialMarkup()` yourself from your `cssDisabled` listener:

```javascript
const checkIfCssIsDisabled = require('check-if-css-is-disabled')

window.addEventListener('cssDisabled', (event) => {

  // tear down anything that must not survive the restore first here
  
  event.detail.restoreInitialMarkup() // puts the <body> back to how the server sent it
})

checkIfCssIsDisabled({ snapshot: true }) // call this before your enhancements run
```

`restoreInitialMarkup` is only present on `event.detail` when the `snapshot` flag was set, so its absence tells you that you never opted in.

If this module removed the page's CSS because a stylesheet failed to load, restoring leaves out the stylesheet `<link>` tags and `<style>` tags it removed, so they do not come back with the rest of the `<body>`. Tags on the `exemptedIds` list are restored like everything else.

### Limitations

Restoring replaces the `<body>`, and event listeners bound to the elements inside it die along with the nodes they were attached to. Several things are not covered, and the ones that matter most are the ones you should handle in your `cssDisabled` listener *before* calling `restoreInitialMarkup()`:

- **Custom elements re-run.** Restoring inserts fresh copies of your custom elements, so their constructors and `connectedCallback` run again and they re-enhance themselves. If your page uses web components, deactivate or unregister them in your listener before restoring, otherwise you will get an enhanced DOM back instead of the original markup.
- **`window` and `document` listeners survive.** They are not inside `<body>`, so restoring cannot remove them. Remove any you added yourself.
- **Form state resets.** Values typed by the user, checked boxes, and selected options all go back to how the page was served. Take care not to destroy user input.
- **Timers, observers, and in-flight requests keep running.** `setInterval`, `requestAnimationFrame` loops, `MutationObserver`, `IntersectionObserver`, and pending `fetch` calls are unaffected. Clear them yourself.
- **Frameworks will not notice.** A framework that rendered into the page still holds references to the nodes that were just replaced. Its listeners are gone but its internal state is not, so it may log errors if something later tries to update. Tear the framework down before restoring.
