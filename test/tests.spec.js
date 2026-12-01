const { test, expect } = require('@playwright/test')
const path = require('path')
const fs = require('fs')
const express = require('express')
let server

const cssDisabledMessage = 'CSS is disabled. It is unsafe to execute any further JavaScript if the CSS has not loaded properly.'
const stylesheetFailedMessage = 'At least one stylesheet failed to load. It is unsafe to execute any further JavaScript if the CSS has not loaded properly.'

// runs in the page: adds a stylesheet that fails to load to the given parent and resolves once the browser has finished dispatching its error event; the capture-phase listeners on document run before the <link> tag's own listener, so anything they do has happened by then
const addFailingStylesheet = (parent = document.head, href = 'nonexistent.css') => {
  return new Promise((resolve) => {
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = href
    link.addEventListener('error', () => resolve(), { once: true })
    parent.appendChild(link)
  })
}

// Firefox's "View > Page Style > No Style" cannot be driven from Playwright: it's
// docShell.authorStyleDisabled, which is chrome-privileged and unreachable from page
// context, and the old layout.css.enabled pref no longer exists. What a CSS-disabled
// browser actually presents to this module is an author style that never applies, so
// this stub reproduces that signal directly by making getComputedStyle report the UA
// default for position. Toggling the real browser feature still needs a manual check:
// open test/linkTagLoads.html, pick View > Page Style > No Style, then run
// checkIfCssIsDisabled() in the console.
const stubCssDisabled = () => {
  const real = window.getComputedStyle.bind(window)
  window.getComputedStyle = (element, pseudoElement) => ({
    getPropertyValue: (property) => property === 'position' ? 'static' : real(element, pseudoElement).getPropertyValue(property)
  })
  return () => { window.getComputedStyle = real }
}

test.describe('check-if-css-is-disabled', () => {
  test.beforeAll(async () => {
    const app = express()
    app.use(express.static(path.resolve(__dirname, '../')))
    server = app.listen(3000)
  })

  test.afterAll(async () => {
    server.close()
  })

  test.beforeEach(async ({ page }) => {
    page.on('console', msg => {
      // suppress specific errors
      const text = msg.text()
      if (text.includes('net::ERR_EMPTY_RESPONSE') ||
          text.includes('404') ||
          text.includes('MIME type') ||
          text.includes('X-Content-Type-Options') ||
          text.includes('preload') ||
          text.includes('downloadable font') ||
          text.includes('Content-Security-Policy') || // firefox spells it with hyphens
          text.includes('Content Security Policy')) { // chromium spells it with spaces
        return
      }
      // print everything else, including the test page's console logs
      console.log(msg.text())
    })
  })

  test.afterEach(async ({ page }) => {
    if (process.env.NYC_PROCESS_ID) {
      // extract coverage data
      const coverage = await page.evaluate(() => window.__coverage__)
      // write coverage data to a file
      if (coverage) fs.writeFileSync(path.join(process.cwd(), '.nyc_output', `coverage-${test.info().testId}.json`), JSON.stringify(coverage))
    }
  })

  test('should detect <link> tag does load css', async ({ page }) => {
    await page.goto('/test/linkTagLoads.html')
    const result = await page.evaluate(() => window.checkIfCssIsDisabled({ justCheck: true }))
    expect(result).toBe(false)
  })

  test('should detect <link> tag didn\'t load css', async ({ page }) => {
    await page.goto('/test/linkTagDoesNotLoad.html')
    const result = await page.evaluate(() => window.checkIfCssIsDisabled({ justCheck: true }))
    expect(result).toBe(true)
  })

  test('should detect <link> tag didn\'t load css and stop execution of the JS', async ({ page }) => {
    await page.goto('/test/linkTagDoesNotLoad.html')
    await expect(page.evaluate(() => window.checkIfCssIsDisabled())).rejects.toThrow(cssDisabledMessage)
  })

  test('should detect <link> tag didn\'t load css and listen for cssDisabled event', async ({ page }) => {
    await page.goto('/test/linkTagDoesNotLoad.html')
    const result = await page.evaluate(() => {
      let eventData
      window.addEventListener('cssDisabled', (event) => {
        eventData = event.detail.message
      })
      const cssIsDisabled = window.checkIfCssIsDisabled({ justCheck: true })
      return { cssIsDisabled, eventData }
    })
    expect(result.cssIsDisabled).toBe(true)
    expect(result.eventData).toBe(stylesheetFailedMessage)
  })

  test('should detect when CSS is disabled', async ({ page }) => {
    await page.goto('/test/linkTagLoads.html')
    const result = await page.evaluate((stub) => {
      const restore = eval(stub)() // eslint-disable-line no-eval
      try {
        let eventData
        window.addEventListener('cssDisabled', (event) => {
          eventData = event.detail.message
        })
        const cssIsDisabled = window.checkIfCssIsDisabled({ justCheck: true })
        return { cssIsDisabled, eventData }
      } finally {
        restore()
      }
    }, stubCssDisabled.toString())
    expect(result.cssIsDisabled).toBe(true)
    expect(result.eventData).toBe(cssDisabledMessage)
  })

  test('should detect when CSS is disabled, emit the cssDisabled event, and stop execution of the JS', async ({ page }) => {
    await page.goto('/test/linkTagLoads.html')
    const result = await page.evaluate((stub) => {
      const restore = eval(stub)() // eslint-disable-line no-eval
      let eventData
      window.addEventListener('cssDisabled', (event) => {
        eventData = event.detail.message
      })
      try {
        window.checkIfCssIsDisabled()
        return { threw: false }
      } catch (e) {
        return { threw: true, error: e.message, eventData }
      } finally {
        restore()
      }
    }, stubCssDisabled.toString())
    expect(result.threw).toBe(true)
    expect(result.error).toBe(cssDisabledMessage)
    expect(result.eventData).toBe(cssDisabledMessage) // the event fires in the default mode too, before the error is thrown
  })

  // unlike the tests above, this one disables CSS for real: a Content-Security-Policy of
  // style-src 'none' makes the browser refuse to load the page's stylesheet, so the
  // detection runs end to end with no stubbing
  test('should detect when CSS is blocked by a Content-Security-Policy', async ({ page }) => {
    await page.goto('/test/cssDisabledViaCsp.html')
    const result = await page.evaluate(() => {
      let eventData
      window.addEventListener('cssDisabled', (event) => {
        eventData = event.detail.message
      })
      const cssIsDisabled = window.checkIfCssIsDisabled({ justCheck: true })
      return { cssIsDisabled, eventData }
    })
    expect(result.cssIsDisabled).toBe(true)
    expect(result.eventData).toBe(stylesheetFailedMessage)
  })

  // a policy that forbids inline styles but allows stylesheets is a common hardening
  // practice, and the page's CSS works fine under it
  test('should not report CSS as disabled when a Content-Security-Policy only forbids inline styles', async ({ page }) => {
    await page.goto('/test/cspAllowsStylesheets.html')
    const result = await page.evaluate(() => {
      let eventFired = false
      window.addEventListener('cssDisabled', () => { eventFired = true })
      const cssIsDisabled = window.checkIfCssIsDisabled()
      return { cssIsDisabled, eventFired, background: window.getComputedStyle(document.body).backgroundColor }
    })
    expect(result.background).toBe('rgb(192, 192, 192)') // proves the stylesheet applied
    expect(result.cssIsDisabled).toBe(false)
    expect(result.eventFired).toBe(false)
  })

  test('should ignore <link> tags that are not stylesheets failing to load', async ({ page }) => {
    await page.goto('/test/preloadFails.html') // the failed preload has fired its error event by the time the page has loaded
    const result = await page.evaluate(async () => {
      let eventFired = false
      window.addEventListener('cssDisabled', () => { eventFired = true })
      const cssIsDisabled = window.checkIfCssIsDisabled()
      const link = document.createElement('link')
      link.rel = 'preload'
      link.as = 'style'
      link.href = 'also-does-not-exist.css'
      await new Promise((resolve) => {
        link.addEventListener('error', resolve, { once: true })
        document.head.appendChild(link)
      })
      return { cssIsDisabled, eventFired, linkTagError: !!window.linkTagError, stylesheetKept: !!document.getElementById('linktag') }
    })
    expect(result.cssIsDisabled).toBe(false)
    expect(result.eventFired).toBe(false)
    expect(result.linkTagError).toBe(false)
    expect(result.stylesheetKept).toBe(true)
  })

  test('should detect <link> tag doesn\'t load after the JS loads', async ({ page }) => {
    await page.goto('/test/linkTagLoads.html')
    const result = await page.evaluate(async (addFailing) => {
      let eventData
      window.addEventListener('cssDisabled', (event) => {
        eventData = event.detail.message
      })
      const cssIsDisabled = window.checkIfCssIsDisabled({ justCheck: true })
      await eval(addFailing)() // eslint-disable-line no-eval
      return { cssIsDisabled, eventData, tagsKept: !!document.querySelector('style') && !!document.getElementById('linktag') }
    }, addFailingStylesheet.toString())
    expect(result.cssIsDisabled).toBe(false) // initially, css is not disabled
    expect(result.eventData).toBe(stylesheetFailedMessage)
    expect(result.tagsKept).toBe(true) // justCheck does not remove the style or link tags
  })

  test('should detect <link> tag doesn\'t load after the JS loads and remove <style> and <link> elements', async ({ page }) => {
    await page.goto('/test/linkTagLoads.html')
    const result = await page.evaluate(async (addFailing) => {
      let eventData
      let tagsRemoved
      window.addEventListener('cssDisabled', (event) => {
        eventData = event.detail.message
        tagsRemoved = !document.querySelector('style') && !document.querySelector('link')
      })
      const cssIsDisabled = window.checkIfCssIsDisabled()
      await eval(addFailing)() // eslint-disable-line no-eval
      return { cssIsDisabled, eventData, tagsRemoved }
    }, addFailingStylesheet.toString())
    expect(result.cssIsDisabled).toBe(false) // initially, css is not disabled
    expect(result.tagsRemoved).toBe(true) // the style and link tags are removed before the event fires
    expect(result.eventData).toBe(stylesheetFailedMessage)
  })

  test('should detect <link> tag doesn\'t load after the JS loads and remove <style> and <link> elements except the one on the exemption list', async ({ page }) => {
    await page.goto('/test/linkTagLoads.html')
    const result = await page.evaluate(async (addFailing) => {
      let eventData
      let tagsCorrect
      window.addEventListener('cssDisabled', (event) => {
        eventData = event.detail.message
        tagsCorrect = !!document.querySelector('style') && !document.querySelector('link')
      })
      const cssIsDisabled = window.checkIfCssIsDisabled({ exemptedIds: ['styletag'] })
      await eval(addFailing)() // eslint-disable-line no-eval
      return { cssIsDisabled, eventData, tagsCorrect }
    }, addFailingStylesheet.toString())
    expect(result.cssIsDisabled).toBe(false) // initially, css is not disabled
    expect(result.tagsCorrect).toBe(true) // only the exempted style tag is kept
    expect(result.eventData).toBe(stylesheetFailedMessage)
  })

  test('should detect stylesheets that fail to load after being added to the <body> or nested inside inserted markup', async ({ page }) => {
    await page.goto('/test/linkTagLoads.html')
    const result = await page.evaluate(async (addFailing) => {
      let events = 0
      window.addEventListener('cssDisabled', () => { events++ })
      const add = eval(addFailing) // eslint-disable-line no-eval
      window.checkIfCssIsDisabled({ justCheck: true })
      await add(document.body, 'body.css')
      const afterBodyLink = events

      window.checkIfCssIsDisabled({ justCheck: true }) // calling again starts a fresh check that can notify once more
      const wrapper = document.createElement('div')
      document.body.appendChild(wrapper)
      await add(wrapper, 'nested.css')
      return { afterBodyLink, afterNestedLink: events - afterBodyLink }
    }, addFailingStylesheet.toString())
    expect(result.afterBodyLink).toBe(1)
    expect(result.afterNestedLink).toBe(1)
  })

  test('should emit the cssDisabled event once even if several stylesheets fail', async ({ page }) => {
    await page.goto('/test/linkTagLoads.html')
    const events = await page.evaluate(async (addFailing) => {
      let events = 0
      window.addEventListener('cssDisabled', () => { events++ })
      const add = eval(addFailing) // eslint-disable-line no-eval
      window.checkIfCssIsDisabled({ justCheck: true })
      await Promise.all([add(document.head, 'one.css'), add(document.head, 'two.css'), add(document.body, 'three.css')])
      return events
    }, addFailingStylesheet.toString())
    expect(events).toBe(1)
  })

  test('should not stack listeners when called more than once', async ({ page }) => {
    await page.goto('/test/linkTagLoads.html')
    const events = await page.evaluate(async (addFailing) => {
      let events = 0
      window.addEventListener('cssDisabled', () => { events++ })
      window.checkIfCssIsDisabled({ justCheck: true })
      window.checkIfCssIsDisabled({ justCheck: true })
      window.checkIfCssIsDisabled({ justCheck: true })
      await eval(addFailing)() // eslint-disable-line no-eval
      return events
    }, addFailingStylesheet.toString())
    expect(events).toBe(1)
  })

  test('should work when called before the <body> exists, but refuse to take a snapshot', async ({ page }) => {
    await page.goto('/test/calledFromHead.html')
    const result = await page.evaluate(() => ({ result: window.result, snapshotError: window.snapshotError }))
    expect(result.result).toBe(false)
    expect(result.snapshotError).toContain('cannot take a snapshot before the <body> element exists')
  })

  test('should restore the initial markup when the snapshot flag is set', async ({ page }) => {
    await page.goto('/test/linkTagLoads.html')
    const result = await page.evaluate(() => {
      return new Promise((resolve) => {
        const out = {}
        let listenerFired = 0
        window.addEventListener('cssDisabled', (event) => {
          out.hasRestore = typeof event.detail.restoreInitialMarkup === 'function'
          out.firstCall = event.detail.restoreInitialMarkup()
          out.text = document.querySelector('p').textContent
          out.injectedGone = !document.getElementById('injected')
          out.classGone = !document.body.classList.contains('js-enhanced')
          document.querySelector('p').click() // the restored node carries no listener
          out.listenerFired = listenerFired
          out.secondCall = event.detail.restoreInitialMarkup() // restoring twice is safe
          out.textAfterSecond = document.querySelector('p').textContent
          resolve(out)
        })

        // the module runs first, capturing the markup as it was served
        window.checkIfCssIsDisabled({ justCheck: true, snapshot: true })

        // then the JS enhancements run
        const paragraph = document.querySelector('p')
        paragraph.addEventListener('click', () => { listenerFired++ })
        paragraph.textContent = 'enhanced by JS'
        document.body.classList.add('js-enhanced')
        document.body.insertAdjacentHTML('beforeend', '<b id="injected">injected by JS</b>')

        // then a stylesheet fails partway through the app's usage
        const link = document.createElement('link')
        link.rel = 'stylesheet'
        link.href = 'nonexistent.css'
        document.head.appendChild(link)
      })
    })
    expect(result.hasRestore).toBe(true)
    expect(result.firstCall).toBe(true)
    expect(result.text).toBe('hello') // the enhanced text is gone
    expect(result.injectedGone).toBe(true)
    expect(result.classGone).toBe(true)
    expect(result.listenerFired).toBe(0) // listeners die with the nodes they were bound to
    expect(result.secondCall).toBe(true)
    expect(result.textAfterSecond).toBe('hello')
  })

  test('should not expose restoreInitialMarkup when the snapshot flag is not set', async ({ page }) => {
    await page.goto('/test/linkTagDoesNotLoad.html')
    const result = await page.evaluate(() => {
      let detail
      window.addEventListener('cssDisabled', (event) => {
        detail = event.detail
      })
      window.checkIfCssIsDisabled({ justCheck: true })
      return { restore: typeof detail.restoreInitialMarkup, message: typeof detail.message }
    })
    expect(result.restore).toBe('undefined') // absent, so opting out is unambiguous
    expect(result.message).toBe('string')
  })

  // the two tests below pin the web component limitation documented in USAGE.md: restoring
  // inserts fresh copies of custom elements, so they upgrade and enhance themselves again
  // unless the developer deactivates them first
  const restoreWithWebComponent = (deactivateBeforeRestoring) => {
    return new Promise((resolve) => {
      const out = {}
      window.addEventListener('cssDisabled', (event) => {
        if (deactivateBeforeRestoring) window.componentsDisabled = true
        event.detail.restoreInitialMarkup()
        out.connectedCountAfter = window.connectedCount
        out.widgetTextAfter = document.getElementById('widget').textContent
        resolve(out)
      })

      // the module runs first, capturing <my-widget> before it has been upgraded
      window.checkIfCssIsDisabled({ justCheck: true, snapshot: true })

      // then the web component is registered, which upgrades and enhances the element
      window.connectedCount = 0
      window.componentsDisabled = false
      window.customElements.define('my-widget', class extends window.HTMLElement {
        connectedCallback () {
          if (window.componentsDisabled) return
          window.connectedCount++
          this.textContent = 'enhanced by web component'
        }
      })
      out.connectedCountBefore = window.connectedCount
      out.widgetTextBefore = document.getElementById('widget').textContent

      // then a stylesheet fails partway through the app's usage
      const link = document.createElement('link')
      link.rel = 'stylesheet'
      link.href = 'nonexistent.css'
      document.head.appendChild(link)
    })
  }

  test('should re-run web components when restoring, unless they are deactivated first', async ({ page }) => {
    await page.goto('/test/webComponent.html')
    const result = await page.evaluate(restoreWithWebComponent, false)
    expect(result.connectedCountBefore).toBe(1) // the component enhanced the element
    expect(result.widgetTextBefore).toBe('enhanced by web component')
    expect(result.connectedCountAfter).toBe(2) // restoring upgraded a fresh copy of it
    expect(result.widgetTextAfter).toBe('enhanced by web component') // so the enhancement came back
  })

  test('should leave web components alone when restoring if they are deactivated first', async ({ page }) => {
    await page.goto('/test/webComponent.html')
    const result = await page.evaluate(restoreWithWebComponent, true)
    expect(result.connectedCountBefore).toBe(1)
    expect(result.widgetTextBefore).toBe('enhanced by web component')
    expect(result.connectedCountAfter).toBe(1) // connectedCallback bailed out
    expect(result.widgetTextAfter).toBe('plain markup') // the served markup survived
  })
})
