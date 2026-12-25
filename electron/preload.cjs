/**
 * The only bridge between the page and the desktop shell.
 *
 * The app runs as a normal web page (context isolation, no Node in the renderer); all it
 * needs to know is that "Exit" should really quit the application.
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('metroDesktop', {
  isDesktop: true,
  quit: () => ipcRenderer.send('metro:quit'),
  version: () => ipcRenderer.invoke('metro:version'),
});
