const unsafeMessage = 'It is unsafe to execute any further JavaScript if the CSS has not loaded properly.'
const cssDisabledMessage = `CSS is disabled. ${unsafeMessage}`
const stylesheetFailedMessage = `At least one stylesheet failed to load. ${unsafeMessage}`

// <link> tags that load CSS, but not preloads, icons, and the like; link types are case-insensitive in HTML, so this matches rel="StyleSheet" too
const stylesheetLinks = 'link[rel~="stylesheet" i]'

// the stylesheets whose failure to load counts as broken CSS; alternate stylesheets are left out because the page does not use them unless the user picks one
const requiredStylesheetLinks = `${stylesheetLinks}:not([rel~="alternate" i])`

// the setup of the call to this module that is currently in effect: a way to tear down its error listener when a later call replaces it, so calling this module more than once does not stack listeners or emit duplicate events, and whether it acts on failures by removing CSS or by holding a snapshot, which a later status check must not undo
let activeSetup = null

// test if the browser has explicitly disabled CSS; this goes through the CSSOM rather than the style attribute because a Content-Security-Policy that forbids inline styles blocks the attribute but not the CSSOM, and such a policy does not stop the page's stylesheets from loading; the declaration is marked important so that no rule in the page's own CSS can override it
function cssIsDisabledByBrowser () {
  const testElement = document.createElement('div')
  testElement.style.setProperty('position', 'absolute', 'important')
  const testContainer = document.body || document.documentElement // the <body> may not exist yet if this module is called from a non-deferred script in the <head>
  testContainer.appendChild(testElement)
  const cssDisabled = window.getComputedStyle(testElement).getPropertyValue('position') === 'static'
  testContainer.removeChild(testElement)
  return cssDisabled
}

module.exports = (params) => {
  const justCheck = !!params?.justCheck
  const snapshot = !!params?.snapshot
  const exemptedIds = params?.exemptedIds || []

  // a call that only checks the status leaves the setup of an earlier call that removes CSS or holds a snapshot in place, so checking on the CSS later does not undo that setup; the earlier call's listener already emits the cssDisabled event when a stylesheet fails, so this does not emit it again
  if (justCheck && !snapshot && activeSetup?.actsOnFailures) return cssIsDisabledByBrowser() || !!window.linkTagError

  // keep a copy of the document exactly as the server sent it so a cssDisabled listener can put the page back to its unenhanced state; this has to happen before anything else mutates the DOM, so call this module before your enhancements run, and late enough that the document has finished parsing
  if (snapshot && !document.body) throw new Error('check-if-css-is-disabled cannot take a snapshot before the <body> element exists. Call it from a deferred script or after the DOMContentLoaded event.')
  const initialMarkup = snapshot ? document.body.cloneNode(true) : null

  // removes the stylesheets inside root that are not on the exemption list
  function removeStylesheets (root) {
    for (const element of root.querySelectorAll(`${stylesheetLinks}, style`)) {
      if (!exemptedIds.includes(element.id)) element.remove()
    }
  }

  // replaces the current <body> with the markup captured at load, leaving out the stylesheets this module has since removed from the page so that restoring does not bring them back
  let removedStylesheets = false
  function restoreInitialMarkup () {
    if (!initialMarkup) return false
    const markup = initialMarkup.cloneNode(true)
    if (removedStylesheets) removeStylesheets(markup)
    document.body.replaceWith(markup)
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
      removeStylesheets(document)
      removedStylesheets = true
    }
    notify(stylesheetFailedMessage)
  }

  // listen for any stylesheet failing to load from now on, anywhere in the document; error events do not bubble, so this listens during the capture phase instead, which also covers <link> tags added to the <body> or nested inside inserted markup
  function onError (event) {
    if (!event.target?.matches?.(requiredStylesheetLinks)) return
    window.linkTagError = true
    handleStylesheetFailure()
  }
  if (activeSetup) activeSetup.teardown()
  document.addEventListener('error', onError, true)
  activeSetup = {
    teardown: () => document.removeEventListener('error', onError, true),
    actsOnFailures: !justCheck || snapshot
  }

  const cssDisabled = cssIsDisabledByBrowser()

  // a stylesheet may also have failed before this module was called, which the inline script described in the usage docs records in window.linkTagError
  if (cssDisabled) notify(cssDisabledMessage)
  else if (window.linkTagError) handleStylesheetFailure()

  const cssIsBroken = cssDisabled || !!window.linkTagError

  // if the justCheck flag is not present, stop execution of the JS
  if (cssIsBroken && !justCheck) throw new Error(cssDisabled ? cssDisabledMessage : stylesheetFailedMessage)
  return cssIsBroken
}
