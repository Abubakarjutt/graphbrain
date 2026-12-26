// The web Notification API, and everything it reports. Scripts call window.alerts; a person uses the buttons.
const seen = []
function note(text) {
  seen.push(text)
  document.getElementById('out').textContent += `${new Date().toLocaleTimeString()} ${text}\n`
}
window.alerts = {
  seen,
  state: () => ({
    supported: 'Notification' in window,
    permission: window.Notification?.permission,
    secure: window.isSecureContext,
    serviceWorker: 'serviceWorker' in navigator,
  }),
  async ask() {
    // A browser may wait forever for the person, so give up after 5 s.
    const answer = await Promise.race([
      Notification.requestPermission(),
      new Promise((done) => setTimeout(() => done('no answer in 5 s'), 5000)),
    ])
    note(`requestPermission: ${answer}`)
    return answer
  },
  show(title = 'Graphbrain proof', body = 'WEB-12 was assigned to you') {
    return new Promise((done) => {
      const events = []
      let alert
      try {
        alert = new Notification(title, { body, tag: 'proof' })
      } catch (error) {
        return done([`threw ${error.name}: ${error.message}`])
      }
      for (const name of ['show', 'error', 'close']) {
        alert[`on${name}`] = () => (events.push(name), note(`event: ${name}`))
      }
      alert.onclick = () => {
        note(`event: click, visibility ${document.visibilityState}, focused ${document.hasFocus()}`)
        window.focus()
      }
      window.alerts.last = alert
      setTimeout(() => done(events), 4000)
    })
  },
}
document.getElementById('ask').onclick = () => window.alerts.ask()
document.getElementById('show').onclick = () => {
  note('alert in 5 s: switch to another app now')
  setTimeout(() => window.alerts.show(), 5000)
}
note(JSON.stringify(window.alerts.state()))
