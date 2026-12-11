"use strict";

const { app, BrowserWindow, dialog } = require("electron");
const { createGameServer } = require("./server");

let gameServer;
let isShuttingDown = false;

async function openGame() {
  gameServer = createGameServer({ host: "127.0.0.1", port: 0 });
  const address = await gameServer.listen();
  const window = new BrowserWindow({
    width: 1280,
    height: 920,
    minWidth: 360,
    minHeight: 600,
    backgroundColor: "#131711",
    title: "Стальной рубеж",
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  window.removeMenu();
  await window.loadURL(`http://127.0.0.1:${address.port}`);
}

app.whenReady().then(openGame).catch(error => {
  console.error("Не удалось запустить игру:", error);
  dialog.showErrorBox("Стальной рубеж", `Не удалось запустить игру.\n\n${error.message}`);
  app.quit();
});

app.on("window-all-closed", () => app.quit());

app.on("before-quit", event => {
  if (!gameServer || isShuttingDown) return;
  event.preventDefault();
  isShuttingDown = true;
  gameServer.close().then(() => app.quit()).catch(error => {
    console.error("Ошибка завершения игрового сервера:", error);
    app.exit(1);
  });
});
