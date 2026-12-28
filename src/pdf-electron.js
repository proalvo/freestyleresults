// PDF renderer for the printed results, using Electron's printToPDF in a hidden,
// sandboxed window with JavaScript off. One document is made at a time.
//
// document: { html, pageSize ('A4' | 'Letter'), headerTemplate, footerTemplate, marginTopMm, marginBottomMm }
const { SIDE } = require('./print');

const INCH = 25.4;

function createPdfRenderer(BrowserWindow) {
  let queue = Promise.resolve();

  async function render(doc) {
    const win = new BrowserWindow({
      show: false,
      width: 794,
      height: 1123,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, spellcheck: false }
    });
    try {
      // Nothing in the page may leave it: no links, no other loads than data: URLs.
      win.webContents.on('will-navigate', (e) => e.preventDefault());
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      await win.loadURL(`data:text/html;charset=utf-8;base64,${Buffer.from(doc.html, 'utf8').toString('base64')}`);
      return await win.webContents.printToPDF({
        pageSize: doc.pageSize || 'A4',
        landscape: false,
        printBackground: true,
        displayHeaderFooter: true,
        headerTemplate: doc.headerTemplate,
        footerTemplate: doc.footerTemplate,
        margins: {
          top: doc.marginTopMm / INCH,
          bottom: doc.marginBottomMm / INCH,
          left: SIDE / INCH,
          right: SIDE / INCH
        }
      });
    } finally {
      win.destroy();
    }
  }

  return (doc) => {
    const job = queue.then(() => render(doc));
    queue = job.catch(() => {});
    return job;
  };
}

module.exports = { createPdfRenderer };
