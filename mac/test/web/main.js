const { app, BrowserWindow, screen } = require('electron')
app.setPath('userData', `/tmp/riff-test-${process.getuid()}/electron`)
app.whenReady().then(() => {
  const area = screen.getPrimaryDisplay().workArea
  const window = new BrowserWindow({
    x: area.x + 20, y: area.y + area.height - 480, width: 700, height: 470, show: false, title: 'Riff Test Web',
    webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false },
  })
  window.loadFile('page.html')
  window.once('ready-to-show', () => { window.showInactive(); process.getuid && window.blur() })
  window.webContents.on('render-process-gone', (_, why) => { require('fs').writeFileSync(`/tmp/riff-test-${process.getuid()}/crashed`, JSON.stringify(why)) })
})
