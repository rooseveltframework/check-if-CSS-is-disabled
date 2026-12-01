const unsafeMessage = 'It is unsafe to execute any further JavaScript if the CSS has not loaded properly.'
const cssDisabledMessage = `CSS is disabled. ${unsafeMessage}`
const stylesheetFailedMessage = `At least one stylesheet failed to load. ${unsafeMessage}`

// tears down the error listener registered by the previous call so calling this module more than once does not stack listeners or emit duplicate events
let teardownPreviousCall = null

// true for <link> tags that load CSS, including ones like rel="alternate stylesheet", but not for preloads, icons, and the like
function isStylesheetLink (node) {
  return node?.tagName === 'LINK' && !!node.relList?.contains('stylesheet')
}

module.exports = (params) => {
  const justCheck = !!params?.justCheck
  const exemptedIds = params?.exemptedIds || []

  // keep a copy of the document exactly as the server sent it so a cssDisabled listener can put the page back to its unenhanced state; this has to happen before anything else mutates the DOM, so call this module before your enhancements run, and late enough that the document has finished parsing
  if (params?.snapshot && !document.body) throw new Error('check-if-css-is-disabled cannot take a snapshot before the <body> element exists. Call it from a deferred script or after the DOMContentLoaded event.')
  const initialMarkup = params?.snapshot ? document.body.cloneNode(true) : null

  // replaces the current <body> with the markup captured at load
  function restoreInitialMarkup () {
    if (!initialMarkup) return false
    document.body.replaceWith(initialMarkup.cloneNode(true))
    return true
  }

  // emit the cssDisabled event, but only once per call to this module no matter how many stylesheets fail
  let notified = false
  function notify (message) {
    if (notified) return
    notified = true
    const detail = { message }
    if (initialMarkup) detail.restoreInitialMarkup = restoreInitialMarkup
    window.dispatchEvent(new CustomEvent('cssDisabled', { detail }))
  }

  // remove all stylesheets if any fail to load, but only if the justCheck flag is falsey
  function handleStylesheetFailure () {
    if (!justCheck) {
      for (const element of document.querySelectorAll('link[rel~="stylesheet" i], style')) {
        if (!exemptedIds.includes(element.id)) element.remove()
      }
    }
    notify(stylesheetFailedMessage)
  }

  // listen for any stylesheet failing to load from now on, anywhere in the document; error events do not bubble, so this listens during the capture phase instead, which also covers <link> tags added to the <body> or nested inside inserted markup
  function onError (event) {
    if (!isStylesheetLink(event.target)) return
    window.linkTagError = true
    handleStylesheetFailure()
  }
  if (teardownPreviousCall) teardownPreviousCall()
  document.addEventListener('error', onError, true)
  teardownPreviousCall = () => document.removeEventListener('error', onError, true)

  // test if the browser has explicitly disabled CSS; this goes through the CSSOM rather than the style attribute because a Content-Security-Policy that forbids inline styles blocks the attribute but not the CSSOM, and such a policy does not stop the page's stylesheets from loading
  const testElement = document.createElement('div')
  testElement.style.position = 'absolute'
  const testContainer = document.body || document.documentElement // the <body> may not exist yet if this module is called from a non-deferred script in the <head>
  testContainer.appendChild(testElement)
  const cssDisabled = window.getComputedStyle(testElement).getPropertyValue('position') === 'static'
  testContainer.removeChild(testElement)

  // a stylesheet may also have failed before this module was called, which the inline script described in the usage docs records in window.linkTagError
  if (cssDisabled) notify(cssDisabledMessage)
  else if (window.linkTagError) handleStylesheetFailure()

  const cssIsBroken = cssDisabled || !!window.linkTagError

  // if the justCheck flag is not present, stop execution of the JS
  if (cssIsBroken && !justCheck) throw new Error(cssDisabledMessage)
  return cssIsBroken
}
