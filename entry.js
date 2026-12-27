'use strict';
// App entry point (package.json "main"). Always starts the app, in development and in the packaged build.
const { app, dialog } = require('electron');
const fs = require('fs');
const path = require('path');
const { start } = require('./main.js');

start().catch((err) => {
  const message = err && err.stack ? err.stack : String(err);
  try {
    const dir = app.getPath('userData');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'startup-error.log'), `${new Date().toISOString()}\n${message}\n`);
  } catch {
    // Logging is best effort.
  }
  dialog.showErrorBox('OBS Music Overlay', `The app could not start.\n\n${err && err.message ? err.message : message}`);
  app.quit();
});
