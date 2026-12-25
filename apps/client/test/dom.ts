import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'

// jsdom has no modal dialogs, popovers or scrolling. These only cover opening and closing.
// What the browser does with them is tested in e2e-ui/.
HTMLDialogElement.prototype.showModal = function () {
  this.open = true
}
HTMLDialogElement.prototype.close = function () {
  if (!this.open) return
  this.open = false
  queueMicrotask(() => this.dispatchEvent(new Event('close')))
}
HTMLElement.prototype.showPopover = function () {
  this.style.display = 'block' // jsdom hides popovers
}
HTMLElement.prototype.hidePopover = function () {}
Element.prototype.scrollIntoView = function () {}

afterEach(cleanup)
